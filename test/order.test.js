import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { createService } from "../lib/service.js";
import { setBaseDir, ensureDirs, saveDevices, loadDevices } from "../lib/store.js";

const devices = {
  a: { id: "peer1", endpoint: 1 },
  b: { id: "peer2", endpoint: 1, hidden: true },
  c: { id: "peer3", endpoint: 1, schedule: [{ repeat: "daily", time: "07:30", action: "on" }] },
};
let dir, svc, url;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "order-test-"));
  setBaseDir(dir);
  ensureDirs();
  saveDevices(devices);
  svc = createService({ port: 0 });
  url = `http://127.0.0.1:${(await svc.listen()).address().port}/things`;
});

afterEach(async () => {
  await svc.close();
  fs.rmSync(dir, { recursive: true });
});

const put = (body) => fetch(url, { method: "PUT", body: JSON.stringify(body) });

describe("PUT /things", () => {
  it("reorders the list and keeps every entry intact", async () => {
    assert.equal((await put({ order: ["c", "a", "b"] })).status, 204);
    const listed = await (await fetch(url)).json();
    assert.deepEqual(listed.map((t) => t.id), ["c", "a", "b"]);
    assert.deepEqual(loadDevices(), devices);
  });
  it("keeps devices missing from the order at the end", async () => {
    assert.equal((await put({ order: ["c"] })).status, 204);
    assert.deepEqual(Object.keys(loadDevices()), ["c", "a", "b"]);
  });
  it("rejects anything but a list of distinct known names", async () => {
    for (const body of [undefined, [], {}, { order: "a" }, { order: ["a", "nope"] }, { order: ["a", "a"] }, { order: ["toString"] }, { order: [1] }]) {
      const res = await put(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal((await res.json()).error, "invalid_input");
    }
    assert.deepEqual(Object.keys(loadDevices()), ["a", "b", "c"]);
  });
});
