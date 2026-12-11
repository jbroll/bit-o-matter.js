import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import os from "os";
import { createService } from "../lib/service.js";
import { setBaseDir, ensureDirs, saveDevices, loadDevices } from "../lib/store.js";
import { tuyaPropertyDriver } from "../lib/properties.js";
import { tuyaDriver } from "../lib/commands.js";
import { pollTuyaOnce, tuyaPollDriver } from "../lib/tuya-poll.js";
import { TuyaUnreachable, tuyaSet } from "../lib/tuya.js";

const TUYA = { driver: "tuya", deviceId: "dev1", ip: "192.0.2.10", version: "3.5", dp: 1 };
const GHOST = { driver: "tuya", deviceId: "ghost", dp: 1 };

let tmpDir, svc, setCalls, statusResult, origSet, origStatus;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "svc-tuya-"));
  setBaseDir(tmpDir);
  ensureDirs();
  fs.writeFileSync(
    path.join(tmpDir, "secret.env"),
    "TUYA_DEVICE_1_ID=dev1\n" +
    "TUYA_DEVICE_1_KEY=0123456789abcdef\n" +
    "TUYA_DEVICE_1_IP=192.0.2.10\n" +
    "TUYA_DEVICE_1_VERSION=3.5\n",
  );
  process.env.TUYA_SECRETS = path.join(tmpDir, "secret.env");
  setCalls = [];
  const fakeSet = async (args) => { setCalls.push(args); };
  origSet = [tuyaPropertyDriver.set, tuyaDriver.set];
  tuyaPropertyDriver.set = fakeSet;
  tuyaDriver.set = fakeSet;
  statusResult = { dps: { 1: false } };
  origStatus = tuyaPollDriver.status;
  tuyaPollDriver.status = async () => {
    if (statusResult instanceof Error) throw statusResult;
    return statusResult;
  };
  svc = createService({ port: 0, controller: null });
});

afterEach(async () => {
  await svc.close();
  [tuyaPropertyDriver.set, tuyaDriver.set] = origSet;
  tuyaPollDriver.status = origStatus;
  delete process.env.TUYA_SECRETS;
  mock.restoreAll();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function request(server, url, { method = "GET", body } = {}) {
  const addr = server.address();
  const opts = { method };
  if (body !== undefined) {
    opts.headers = { "Content-Type": "application/json" };
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`http://127.0.0.1:${addr.port}${url}`, opts);
  if (res.status === 204) return { status: 204, body: null };
  return { status: res.status, body: await res.json() };
}

function poll() {
  return pollTuyaOnce({
    cache: svc.cache,
    updateCache: svc.updateCache,
    lastCommand: svc.lastCommand,
  });
}

describe("PUT on for a tuya gang", () => {
  it("sends the gang DP and updates cache", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    const server = await svc.listen();
    const res = await request(server, "/things/seed-switch-1/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(res.status, 204);
    assert.equal(svc.cache.get("seed-switch-1").on, true);
    assert.deepEqual(setCalls, [
      { key: "0123456789abcdef", ip: "192.0.2.10", version: "3.5", dp: 1, value: true },
    ]);
  });

  it("coerces 0/1 and true/false strings to strict booleans", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    const server = await svc.listen();
    for (const [value, expected] of [[1, true], [0, false], ["true", true], ["false", false]]) {
      setCalls.length = 0;
      const { status } = await request(server, "/things/seed-switch-1/properties/on", {
        method: "PUT", body: { value },
      });
      assert.equal(status, 204);
      assert.equal(setCalls[0].value, expected);
      assert.equal(svc.cache.get("seed-switch-1").on, expected);
    }
  });

  it("rejects a non-boolean value with 409", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    const server = await svc.listen();
    const res = await request(server, "/things/seed-switch-1/properties/on", {
      method: "PUT", body: { value: 2 },
    });
    assert.equal(res.status, 409);
    assert.equal(setCalls.length, 0);
  });

  it("read-only tuya DP name is 404 on read, 409 on write", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    svc.cache.set("seed-switch-1", { on: true });
    const server = await svc.listen();
    assert.equal((await request(server, "/things/seed-switch-1/properties/9")).status, 404);
    assert.equal(
      (await request(server, "/things/seed-switch-1/properties/9", { method: "PUT", body: { value: 1 } })).status,
      409,
    );
  });

  it("missing secret degrades to 503 without secret material", async () => {
    saveDevices({ "ghost-gang": GHOST });
    const server = await svc.listen();
    const res = await request(server, "/things/ghost-gang/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "unreachable");
    assert.ok(!JSON.stringify(res.body).includes("key"));
  });

  it("LAN timeout on a write maps to 503", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    tuyaPropertyDriver.set = async () => { throw new TuyaUnreachable("192.0.2.10"); };
    const server = await svc.listen();
    const res = await request(server, "/things/seed-switch-1/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "unreachable");
  });

  it("other device errors stay 500", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    tuyaPropertyDriver.set = async () => { throw new Error("Tuya device returned error code 1"); };
    const server = await svc.listen();
    const res = await request(server, "/things/seed-switch-1/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(res.status, 500);
  });

  it("a refused LAN connection maps to 503 unreachable", async () => {
    saveDevices({ "seed-switch-1": { ...TUYA, ip: "127.0.0.2" } });
    tuyaPropertyDriver.set = tuyaSet;
    const server = await svc.listen();
    const res = await request(server, "/things/seed-switch-1/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "unreachable");
  });
});

describe("tuya polling", () => {
  it("skips a thing with a command in flight", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    const server = await svc.listen();
    await request(server, "/things/seed-switch-1/properties/on", {
      method: "PUT", body: { value: true },
    });
    statusResult = { dps: { 1: false } };
    await poll();
    assert.equal(svc.cache.get("seed-switch-1").on, true);
  });

  it("normalizes int DP values to strict booleans and toggles from them", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    statusResult = { dps: { 1: 1 } };
    await poll();
    assert.equal(svc.cache.get("seed-switch-1").on, true);
    const server = await svc.listen();
    const { status } = await request(server, "/things/seed-switch-1/actions/toggle", { method: "POST" });
    assert.equal(status, 204);
    assert.equal(setCalls[0].value, false);
    assert.equal(svc.cache.get("seed-switch-1").on, false);
  });

  it("emits propertyChange when the DP changes", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    svc.cache.set("seed-switch-1", { on: false });
    const seen = [];
    svc.events.on("propertyChange", (event) => seen.push(event));
    statusResult = { dps: { 1: true } };
    await poll();
    assert.deepEqual(seen, [{ thing: "seed-switch-1", property: "on", value: true }]);
  });

  it("leaves the cache alone when the device is unreachable", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    svc.cache.set("seed-switch-1", { on: true });
    statusResult = new Error("Tuya 192.0.2.10 timed out");
    await poll();
    assert.equal(svc.cache.get("seed-switch-1").on, true);
  });

  it("an intervening PUT wins over a stale poll response", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    let resolveStatus;
    tuyaPollDriver.status = () => new Promise((resolve) => { resolveStatus = resolve; });
    const seen = [];
    svc.events.on("propertyChange", (event) => seen.push(event));

    const polling = poll();
    const server = await svc.listen();
    const res = await request(server, "/things/seed-switch-1/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(res.status, 204);

    resolveStatus({ dps: { 1: false } });
    await polling;

    assert.equal(svc.cache.get("seed-switch-1").on, true);
    assert.deepEqual(seen, [{ thing: "seed-switch-1", property: "on", value: true }]);
  });

  it("logs a missing secret once per thing without leaking the key", async () => {
    saveDevices({ "ghost-gang": GHOST });
    const lines = [];
    mock.method(console, "error", (...args) => lines.push(args.join(" ")));
    await poll();
    await poll();
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes("ghost-gang"));
    assert.ok(!lines[0].includes("0123456789abcdef"));
  });
});

describe("DELETE /things/:id for a tuya thing", () => {
  it("works without a controller", async () => {
    mock.method(console, "log", () => {});
    saveDevices({ "seed-switch-1": TUYA });
    svc.cache.set("seed-switch-1", { on: true });
    const server = await svc.listen();
    const { status } = await request(server, "/things/seed-switch-1", { method: "DELETE" });
    assert.equal(status, 204);
    assert.equal(loadDevices()["seed-switch-1"], undefined);
    assert.equal(svc.cache.has("seed-switch-1"), false);
  });
});
