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

const plugDaily = { thing: "plug1", repeat: "daily", day: undefined, time: "07:30", action: "on", occurrence: "2026-12-21" };
const plugWeeklyMon = { thing: "plug1", repeat: "weekly", day: "mon", time: "07:30", action: "off", occurrence: "2026-12-21" };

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

  it("round-trips jitterMinutes on daily and weekly entries", () => {
    const schedule = [
      { repeat: "daily", time: "07:30", action: "on", jitterMinutes: 15 },
      { repeat: "weekly", day: "mon", time: "08:00", action: "off", jitterMinutes: 120 },
    ];
    assert.deepEqual(validateSchedule(schedule), schedule);
  });

  it("drops jitterMinutes 0 from the normalized copy", () => {
    const result = validateSchedule([{ repeat: "daily", time: "07:30", action: "on", jitterMinutes: 0 }]);
    assert.deepEqual(result, [{ repeat: "daily", time: "07:30", action: "on" }]);
    assert.ok(!("jitterMinutes" in result[0]));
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
      ["jitterMinutes -1", [{ repeat: "daily", time: "07:30", action: "on", jitterMinutes: -1 }], /jitterMinutes/],
      ["jitterMinutes 121", [{ repeat: "daily", time: "07:30", action: "on", jitterMinutes: 121 }], /jitterMinutes/],
      ["jitterMinutes 1.5", [{ repeat: "daily", time: "07:30", action: "on", jitterMinutes: 1.5 }], /jitterMinutes/],
      ["jitterMinutes string", [{ repeat: "daily", time: "07:30", action: "on", jitterMinutes: "15" }], /jitterMinutes/],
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
    assert.deepEqual(dueEntries(devices, new Date(2026, 11, 22, 7, 30)), [{ ...plugDaily, occurrence: "2026-12-22" }]);
    assert.deepEqual(dueEntries(devices, new Date(2026, 11, 28, 7, 30)), [
      { ...plugDaily, occurrence: "2026-12-28" },
      { ...plugWeeklyMon, occurrence: "2026-12-28" },
    ]);
  });

  it("never fires entries with invalid jitterMinutes at the nominal minute", () => {
    const bad = {
      badjitter1: { id: "peer1", endpoint: 1, schedule: [
        { repeat: "daily", time: "07:30", action: "on", jitterMinutes: 121 },
      ]},
      badjitter2: { id: "peer2", endpoint: 1, schedule: [
        { repeat: "daily", time: "07:30", action: "on", jitterMinutes: "15" },
      ]},
    };
    assert.deepEqual(dueEntries(bad, at(7, 30)), []);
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
      { thing: "secret1", repeat: "weekly", day: "mon", time: "07:30", action: "on", occurrence: "2026-12-21" },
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

describe("jittered entries", () => {
  function scan(scanDevices, from, to, thing) {
    const hits = [];
    for (let t = new Date(from); t <= to; t = new Date(t.getTime() + 15000)) {
      for (const entry of dueEntries(scanDevices, t)) {
        if (!thing || entry.thing === thing) hits.push({ at: new Date(t), entry });
      }
    }
    return hits;
  }

  function assertConsecutiveRun(hits) {
    for (let i = 1; i < hits.length; i++) {
      assert.equal(hits[i].at - hits[i - 1].at, 15000);
    }
  }

  const jitterDaily = {
    plug1: { id: "peer1", endpoint: 1, schedule: [
      { repeat: "daily", time: "07:30", action: "on", jitterMinutes: 30 },
    ]},
  };

  it("is due for one 60-second window rolled within ±30 minutes", () => {
    const hits = scan(jitterDaily, new Date(2026, 11, 21, 7, 0, 0), new Date(2026, 11, 21, 8, 1, 0), "plug1");
    assert.equal(hits.length, 4);
    assertConsecutiveRun(hits);
    assert.ok(hits[0].at >= new Date(2026, 11, 21, 7, 0, 0));
    assert.ok(hits[0].at <= new Date(2026, 11, 21, 8, 0, 0));
    for (const hit of hits) assert.equal(hit.entry.occurrence, "2026-12-21");
    assert.deepEqual(dueEntries(jitterDaily, hits[0].at), dueEntries(jitterDaily, hits[0].at));
    assert.deepEqual(dueEntries(jitterDaily, hits[0].at), [hits[0].entry]);
  });

  it("is due again the next day with that day's occurrence", () => {
    const hits = scan(jitterDaily, new Date(2026, 11, 22, 7, 0, 0), new Date(2026, 11, 22, 8, 1, 0), "plug1");
    assert.equal(hits.length, 4);
    assertConsecutiveRun(hits);
    for (const hit of hits) assert.equal(hit.entry.occurrence, "2026-12-22");
  });

  it("rolls past midnight keeping the nominal occurrence", () => {
    const midnightDevices = {
      plug1: { id: "peer1", endpoint: 1, schedule: [
        { repeat: "daily", time: "23:58", action: "on", jitterMinutes: 10 },
      ]},
    };
    const hits = scan(midnightDevices, new Date(2026, 11, 21, 23, 48, 0), new Date(2026, 11, 22, 0, 10, 0), "plug1");
    assert.ok(hits.length > 0);
    for (const hit of hits) assert.equal(hit.entry.occurrence, "2026-12-21");
    assert.ok(hits.some((hit) => hit.at.getDate() === 22));
  });

  it("rolls a weekly entry back before midnight keeping nominal day and occurrence", () => {
    const weeklyDevices = {
      plug1: { id: "peer1", endpoint: 1, schedule: [
        { repeat: "weekly", day: "mon", time: "00:01", action: "off", jitterMinutes: 10 },
      ]},
    };
    const hits = scan(weeklyDevices, new Date(2026, 11, 20, 23, 52, 0), new Date(2026, 11, 21, 0, 12, 0), "plug1");
    assert.ok(hits.some((hit) => hit.at < new Date(2026, 11, 21, 0, 0, 0)));
    for (const hit of hits) {
      assert.equal(hit.entry.day, "mon");
      assert.equal(hit.entry.occurrence, "2026-12-21");
    }
  });

  it("runDueOnce fires a jittered entry exactly once across its window", async () => {
    const hits = scan(jitterDaily, new Date(2026, 11, 21, 7, 0, 0), new Date(2026, 11, 21, 8, 1, 0), "plug1");
    const fired = new Set();
    const calls = [];
    const apply = async (thing, entry) => { calls.push({ thing, entry }); };
    for (const hit of hits) {
      await runDueOnce({ devices: jitterDaily, now: hit.at, fired, apply });
    }
    assert.equal(calls.length, 1);
    assert.equal(calls[0].entry.jitterMinutes, 30);
    assert.equal(calls[0].entry.occurrence, "2026-12-21");
  });

  it("startScheduler fires an entry rolled past midnight exactly once", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const midnightDevices = {
      plug1: { id: "peer1", endpoint: 1, schedule: [
        { repeat: "daily", time: "23:58", action: "on", jitterMinutes: 10 },
      ]},
    };
    let current = new Date(2026, 11, 22, 0, 3, 50);
    const calls = [];
    const stop = startScheduler({
      getDevices: () => midnightDevices,
      apply: async (thing, entry) => { calls.push({ thing, entry }); },
      intervalMs: 15000,
      now: () => current,
    });

    mock.timers.tick(15000);
    await flush();
    mock.timers.tick(15000);
    await flush();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].entry.occurrence, "2026-12-21");
    stop();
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
