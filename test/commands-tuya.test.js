import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import os from "os";
import { setBaseDir, getBaseDir, ensureDirs, saveDevices } from "../lib/store.js";
import { toggle, list, remove, pair, tuyaDriver } from "../lib/commands.js";

const TUYA = { driver: "tuya", deviceId: "dev1", ip: "192.0.2.10", version: "3.5", dp: 1 };

let tmpDir;
let origBaseDir;
let origSet;
let calls;

beforeEach(() => {
  origBaseDir = getBaseDir();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "matter-cli-tuya-"));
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
  calls = [];
  origSet = tuyaDriver.set;
  tuyaDriver.set = async (args) => { calls.push(args); };
});

afterEach(() => {
  tuyaDriver.set = origSet;
  delete process.env.TUYA_SECRETS;
  setBaseDir(origBaseDir);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  mock.restoreAll();
});

function captureLog() {
  const lines = [];
  mock.method(console, "log", (...args) => lines.push(args.join(" ")));
  return lines;
}

function readDevices() {
  return JSON.parse(fs.readFileSync(path.join(tmpDir, "devices.json")));
}

describe("toggle", () => {
  it("sends DP set for a tuya gang", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    await toggle({}, "seed-switch-1", true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].dp, 1);
    assert.equal(calls[0].value, true);
    assert.equal(calls[0].ip, "192.0.2.10");
    assert.equal(calls[0].key, "0123456789abcdef");
  });

  it("sends false for off", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    await toggle({}, "seed-switch-1", false);
    assert.equal(calls[0].value, false);
  });

  it("does not touch the controller for a tuya gang", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    const controller = { peers: { get() { throw new Error("controller used"); } } };
    await toggle(controller, "seed-switch-1", true);
    assert.equal(calls.length, 1);
  });
});

describe("list", () => {
  it("tolerates mixed drivers and shows the driver column", () => {
    saveDevices({
      plug1: { id: "peer1", endpoint: 1 },
      "seed-switch-1": TUYA,
    });
    const lines = captureLog();
    list();
    assert.ok(lines[0].includes("Driver"));
    const tuyaRow = lines.find((l) => l.includes("seed-switch-1"));
    assert.ok(tuyaRow.includes("tuya"));
    assert.ok(tuyaRow.includes("on/off switch"));
    const matterRow = lines.find((l) => l.includes("plug1"));
    assert.ok(matterRow.includes("matter"));
  });
});

describe("remove", () => {
  it("unregisters a tuya gang without device traffic", async () => {
    saveDevices({ "seed-switch-1": TUYA });
    const controller = { peers: { get() { throw new Error("device traffic"); } } };
    const lines = captureLog();
    await remove(controller, "seed-switch-1");
    assert.equal(calls.length, 0);
    assert.equal(readDevices()["seed-switch-1"], undefined);
    assert.ok(lines.some((l) => l.includes("Removed")));
  });
});

describe("pair", () => {
  it("orphan cleanup skips tuya entries", async () => {
    saveDevices({
      existing: { id: "peer1", endpoint: 1 },
      "seed-switch-1": TUYA,
    });
    let orphanDeleted = false;
    const controller = {
      peers: {
        [Symbol.iterator]: () => [{
          id: "orphan_peer",
          delete: async () => { orphanDeleted = true; },
        }][Symbol.iterator](),
        commission: async () => ({ id: "peer99" }),
      },
    };
    captureLog();
    await pair(controller, "newplug", "12345678", "3840");
    assert.ok(orphanDeleted, "should delete peer not in devices.json");
    assert.ok(readDevices()["seed-switch-1"], "tuya entry must survive cleanup");
  });
});
