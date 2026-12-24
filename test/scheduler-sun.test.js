import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { validateSchedule, dueEntries, runDueOnce, startScheduler } from "../lib/scheduler.js";
import { sunTime } from "../lib/sun.js";

const location = { lat: 40.7, lon: -74 };
const monday = new Date(2026, 11, 21);
const sunset = sunTime("sunset", monday, location);
const minutesAfter = (date, minutes) => new Date(date.getTime() + minutes * 60000);
const plug = (...schedule) => ({ plug1: { id: "peer1", endpoint: 1, schedule } });
const daily = { repeat: "daily", time: "sunset", action: "on" };

afterEach(() => mock.timers.reset());

describe("sun entry validation", () => {
  it("keeps offset and jitter, and drops a zero offset", () => {
    const entries = [
      { ...daily, offsetMinutes: -20, jitterMinutes: 10 },
      { repeat: "weekly", day: "mon", time: "sunrise", action: "off", offsetMinutes: 180 },
    ];
    assert.deepEqual(validateSchedule(entries), entries);
    assert.deepEqual(validateSchedule([{ ...daily, offsetMinutes: 0 }]), [daily]);
  });
  it("rejects offsets that are out of range, fractional, or on a clock time", () => {
    for (const offsetMinutes of [-181, 181, 1.5, "20"]) {
      assert.throws(() => validateSchedule([{ ...daily, offsetMinutes }]), /offsetMinutes/, String(offsetMinutes));
    }
    assert.throws(() => validateSchedule([{ ...daily, time: "07:30", offsetMinutes: 5 }]), /offsetMinutes/);
  });
  it("treats different offsets as different times and equal ones as duplicates", () => {
    const entry = { ...daily, offsetMinutes: -20 };
    assert.equal(validateSchedule([daily, entry]).length, 2);
    assert.throws(() => validateSchedule([entry, { ...entry, action: "off" }]), /duplicate/i);
  });
});

describe("sun entry firing", () => {
  it("is due for one minute from sunset plus the offset", () => {
    const devices = plug({ ...daily, offsetMinutes: -20 });
    const start = minutesAfter(sunset, -20);
    assert.equal(dueEntries(devices, minutesAfter(start, -0.1), location).length, 0);
    assert.equal(dueEntries(devices, minutesAfter(start, 0.9), location)[0].occurrence, "2026-12-21");
    assert.equal(dueEntries(devices, minutesAfter(start, 1.1), location).length, 0);
  });
  it("matches weekly entries on their weekday only", () => {
    const at = minutesAfter(sunset, 0.5);
    assert.equal(dueEntries(plug({ ...daily, repeat: "weekly", day: "mon" }), at, location).length, 1);
    assert.equal(dueEntries(plug({ ...daily, repeat: "weekly", day: "tue" }), at, location).length, 0);
  });
  it("rolls the jitter around the offset time and fires once", async () => {
    const devices = plug({ ...daily, offsetMinutes: -20, jitterMinutes: 10 });
    const fired = new Set();
    const times = [];
    for (let m = -40; m <= 10; m += 0.25) {
      await runDueOnce({ devices, location, fired, now: minutesAfter(sunset, m), apply: async () => times.push(m) });
    }
    assert.equal(times.length, 1);
    assert.ok(times[0] >= -30 && times[0] <= -9.75, `fired at ${times[0]}`);
  });
  it("skips sun entries without a location and still fires clock entries", () => {
    const at = minutesAfter(sunset, 0.5);
    const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    const due = dueEntries(plug(daily, { repeat: "daily", time: clock, action: "off" }), at, null);
    assert.deepEqual(due.map((e) => e.time), [clock]);
  });
  it("startScheduler reads the location on every tick", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    let current = null;
    const calls = [];
    const stop = startScheduler({
      getDevices: () => plug(daily),
      getLocation: () => current,
      apply: async (thing) => { calls.push(thing); },
      now: () => minutesAfter(sunset, 0.5),
    });
    const tick = async () => {
      mock.timers.tick(15000);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    await tick();
    assert.deepEqual(calls, []);
    current = location;
    await tick();
    assert.deepEqual(calls, ["plug1"]);
    stop();
  });
});
