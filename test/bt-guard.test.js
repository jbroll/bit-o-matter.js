import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { withBtGuard, _parseInfo } from "../lib/bt-guard.js";

const CONNECTABLE = `hci0:\tPrimary controller
\taddr AA:BB:CC:DD:EE:FF version 9 manufacturer 305 class 0x2c0104
\tcurrent settings: powered connectable bondable ssp br/edr le secure-conn
`;

const NOT_CONNECTABLE = `hci0:\tPrimary controller
\taddr AA:BB:CC:DD:EE:FF version 9 manufacturer 305 class 0x000000
\tcurrent settings: powered bondable ssp br/edr le secure-conn
`;

function fakeRun(responses) {
  let i = 0;
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const r = responses[i++];
    if (r instanceof Error) throw r;
    return r;
  };
  run.calls = calls;
  return run;
}

describe("parseInfo", () => {
  it("detects connectable", () => {
    assert.equal(_parseInfo(CONNECTABLE).connectable, true);
  });

  it("detects missing connectable", () => {
    assert.equal(_parseInfo(NOT_CONNECTABLE).connectable, false);
  });

  it("returns null for unparseable output", () => {
    assert.equal(_parseInfo("garbage").connectable, null);
  });
});

describe("withBtGuard", () => {
  it("restores connectable when lost", async () => {
    const run = fakeRun([CONNECTABLE, NOT_CONNECTABLE, ""]);

    let ran = false;
    await withBtGuard(async () => { ran = true; }, { _run: run });
    assert.ok(ran);
    assert.deepEqual(run.calls[2], ["sudo", "btmgmt", "connectable", "on"]);
  });

  it("does not restore when connectable is preserved", async () => {
    const run = fakeRun([CONNECTABLE, CONNECTABLE]);

    await withBtGuard(async () => {}, { _run: run });
    assert.equal(run.calls.length, 2);
  });

  it("returns the function result", async () => {
    const run = fakeRun([CONNECTABLE, CONNECTABLE]);
    const result = await withBtGuard(async () => 42, { _run: run });
    assert.equal(result, 42);
  });

  it("restores even when function throws", async () => {
    const run = fakeRun([CONNECTABLE, NOT_CONNECTABLE, ""]);

    await assert.rejects(
      () => withBtGuard(async () => { throw new Error("boom"); }, { _run: run }),
      { message: "boom" },
    );
    assert.deepEqual(run.calls[2], ["sudo", "btmgmt", "connectable", "on"]);
  });

  it("runs unguarded when btmgmt is unavailable", async () => {
    const run = fakeRun([new Error("not found")]);

    let ran = false;
    await withBtGuard(async () => { ran = true; }, { _run: run });
    assert.ok(ran);
    assert.equal(run.calls.length, 1);
  });
});
