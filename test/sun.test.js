import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sunTime } from "../lib/sun.js";

// Expected times come from the U.S. Naval Observatory one-day API.
function near(actual, expected) {
  assert.ok(Math.abs(actual - new Date(expected)) <= 90000, `${actual?.toISOString()} is not near ${expected}`);
}

describe("sunTime", () => {
  it("matches published times at 40N 105W on the June solstice", () => {
    const day = new Date(2026, 5, 21);
    near(sunTime("sunrise", day, { lat: 40, lon: -105 }), "2026-06-21T11:31Z");
    near(sunTime("sunset", day, { lat: 40, lon: -105 }), "2026-06-22T02:32Z");
  });
  it("matches published times at 0N 0E on the March equinox", () => {
    const day = new Date(2026, 2, 20);
    near(sunTime("sunrise", day, { lat: 0, lon: 0 }), "2026-03-20T06:04Z");
    near(sunTime("sunset", day, { lat: 0, lon: 0 }), "2026-03-20T18:11Z");
  });
  it("returns null when the sun does not rise or set that day", () => {
    assert.equal(sunTime("sunset", new Date(2026, 5, 21), { lat: 78, lon: 15 }), null);
    assert.equal(sunTime("sunrise", new Date(2026, 11, 21), { lat: 78, lon: 15 }), null);
  });
});
