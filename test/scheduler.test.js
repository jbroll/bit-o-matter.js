import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { validateSchedule, dueEntries, runDueOnce, startScheduler } from "../lib/scheduler.js";

// Monday 2026-12-21, local time.
function at(h, m, s = 0) {
  return new Date(2026, 11, 21, h, m, s);
}

const devices = {
  plug1: { id: "peer1", endpoint: 1, schedule: [
    { repeat: "daily", time: "07:30", action: "on" },
    { repeat: "weekly", day: "mon", time: "07:30", action: "off" },
  ]},
  gang1: { driver: "tuya", hidden: true, schedule: "junk" },
  bad1: { id: "peer9", endpoint: 1, schedule: [
    { repeat: "daily", time: "7:30", action: "on" },
    { repeat: "weekly", day: "funday", time: "07:30", action: "on" },
  ]},
};

const plugDaily = { thing: "plug1", repeat: "daily", day: undefined, time: "07:30", action: "on" };
const plugWeeklyMon = { thing: "plug1", repeat: "weekly", day: "mon", time: "07:30", action: "off" };

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
});

describe("validateSchedule", () => {
  it("returns normalized copies of a valid daily and weekly schedule", () => {
    const schedule = devices.plug1.schedule;
    const result = validateSchedule(schedule);
    assert.deepEqual(result, schedule);
    assert.notEqual(result, schedule);
    assert.notEqual(result[0], schedule[0]);
    assert.notEqual(result[1], schedule[1]);
    assert.ok(!("day" in result[0]));
  });

  it("allows the same time on daily and different weekdays", () => {
    const schedule = [
      { repeat: "daily", time: "07:30", action: "on" },
      { repeat: "weekly", day: "mon", time: "07:30", action: "off" },
      { repeat: "weekly", day: "tue", time: "07:30", action: "on" },
    ];
    assert.deepEqual(validateSchedule(schedule), schedule);
  });

  it("rejects invalid schedules with a specific message", () => {
    const cases = [
      ["a non-array", "junk", /array/i],
      ["a non-object entry", [null], /object/i],
      ["an hour of 24", [{ repeat: "daily", time: "24:00", action: "on" }], /24:00/],
      ["a non-padded time", [{ repeat: "daily", time: "7:30", action: "on" }], /7:30/],
      ["action toggle", [{ repeat: "daily", time: "07:30", action: "toggle" }], /toggle/],
      ["repeat monthly", [{ repeat: "monthly", time: "07:30", action: "on" }], /monthly/],
      ["weekly without day", [{ repeat: "weekly", time: "07:30", action: "on" }], /day/i],
      ["weekly with an unknown day", [{ repeat: "weekly", day: "funday", time: "07:30", action: "on" }], /funday/],
      ["daily with a day", [{ repeat: "daily", day: "mon", time: "07:30", action: "on" }], /day/i],
      ["duplicate daily keys", [
        { repeat: "daily", time: "07:30", action: "on" },
        { repeat: "daily", time: "07:30", action: "off" },
      ], /duplicate/i],
      ["duplicate weekly keys", [
        { repeat: "weekly", day: "mon", time: "07:30", action: "on" },
        { repeat: "weekly", day: "mon", time: "07:30", action: "off" },
      ], /duplicate/i],
    ];
    for (const [name, input, message] of cases) {
      assert.throws(() => validateSchedule(input), message, name);
    }
  });
});

describe("dueEntries", () => {
  it("returns due daily and weekly entries in registry order", () => {
    assert.deepEqual(dueEntries(devices, at(7, 30, 59)), [plugDaily, plugWeeklyMon]);
  });

  it("returns nothing outside the matching minute", () => {
    assert.deepEqual(dueEntries(devices, at(7, 31)), []);
  });

  it("fires daily entries on the next day and weekly entries again the following week", () => {
    assert.deepEqual(dueEntries(devices, new Date(2026, 11, 22, 7, 30)), [plugDaily]);
    assert.deepEqual(dueEntries(devices, new Date(2026, 11, 28, 7, 30)), [plugDaily, plugWeeklyMon]);
  });

  it("ignores malformed schedules but still fires hidden devices", () => {
    const withHidden = {
      ...devices,
      secret1: { driver: "tuya", hidden: true, schedule: [
        { repeat: "weekly", day: "mon", time: "07:30", action: "on" },
      ]},
    };
    assert.deepEqual(dueEntries(withHidden, at(7, 30)), [
      plugDaily,
      plugWeeklyMon,
      { thing: "secret1", repeat: "weekly", day: "mon", time: "07:30", action: "on" },
    ]);
  });
});

describe("runDueOnce", () => {
  it("fires each due entry once per minute and fires daily entries again the next day", async () => {
    const fired = new Set();
    const calls = [];
    const apply = async (thing, entry) => { calls.push({ thing, entry }); };

    await runDueOnce({ devices, now: at(7, 30), fired, apply });
    assert.deepEqual(calls, [
      { thing: "plug1", entry: plugDaily },
      { thing: "plug1", entry: plugWeeklyMon },
    ]);
    assert.equal(fired.size, 2);
    assert.ok(fired.has("2026-12-21|plug1|daily||07:30|on"));
    assert.ok(fired.has("2026-12-21|plug1|weekly|mon|07:30|off"));

    await runDueOnce({ devices, now: at(7, 30, 59), fired, apply });
    assert.equal(calls.length, 2);
    assert.equal(fired.size, 2);

    await runDueOnce({ devices, now: new Date(2026, 11, 22, 7, 30), fired, apply });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].entry.repeat, "daily");
    assert.equal(fired.size, 3);
    assert.ok(fired.has("2026-12-22|plug1|daily||07:30|on"));
  });

  it("logs a failing entry, keeps going, and does not retry it in the same minute", async () => {
    const errors = [];
    mock.method(console, "error", (...args) => errors.push(args.join(" ")));
    const fired = new Set();
    const applied = [];
    const apply = (thing, entry) => {
      applied.push(`${thing}:${entry.action}`);
      if (entry.repeat === "daily") throw new Error("relay offline");
    };

    await runDueOnce({ devices, now: at(7, 30), fired, apply });
    assert.deepEqual(applied, ["plug1:on", "plug1:off"]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /plug1/);
    assert.match(errors[0], /relay offline/);
    assert.equal(fired.size, 2);

    await runDueOnce({ devices, now: at(7, 30), fired, apply });
    assert.deepEqual(applied, ["plug1:on", "plug1:off"]);
  });
});

describe("startScheduler", () => {
  it("ticks on the interval and stops when told to", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const applied = [];
    let reads = 0;
    const stop = startScheduler({
      getDevices: () => { reads += 1; return devices; },
      apply: async (thing, entry) => { applied.push(`${thing}:${entry.action}`); },
      intervalMs: 15000,
      now: () => at(7, 30),
    });

    mock.timers.tick(15000);
    await flush();
    assert.equal(reads, 1);
    assert.deepEqual(applied, ["plug1:on", "plug1:off"]);

    stop();
    mock.timers.tick(30000);
    await flush();
    assert.equal(reads, 1);
    assert.deepEqual(applied, ["plug1:on", "plug1:off"]);
  });

  it("logs a registry read failure once and retries on the next tick", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const errors = [];
    mock.method(console, "error", (...args) => errors.push(args.join(" ")));
    let fail = true;
    const applied = [];
    const stop = startScheduler({
      getDevices: () => {
        if (fail) throw new Error("registry corrupt");
        return devices;
      },
      apply: async (thing, entry) => { applied.push(`${thing}:${entry.action}`); },
      intervalMs: 15000,
      now: () => at(7, 30),
    });

    mock.timers.tick(15000);
    await flush();
    mock.timers.tick(15000);
    await flush();
    assert.equal(errors.length, 1);
    assert.match(errors[0], /registry corrupt/);
    assert.deepEqual(applied, []);

    fail = false;
    mock.timers.tick(15000);
    await flush();
    assert.deepEqual(applied, ["plug1:on", "plug1:off"]);
    stop();
  });
});
