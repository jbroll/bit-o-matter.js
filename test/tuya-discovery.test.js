import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import dgram from "node:dgram";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeAnnouncement, startTuyaDiscovery, updateTuyaAddress } from "../lib/tuya-discovery.js";
import { ensureDirs, loadDevices, saveDevices, setBaseDir } from "../lib/store.js";

const KEY = crypto.createHash("md5").update("yGAdlopoPVldABfn").digest();

function frame34(payload) {
  const cipher = crypto.createCipheriv("aes-128-ecb", KEY, null);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  const header = Buffer.alloc(20);
  header.writeUInt32BE(0x55aa, 0);
  header.writeUInt32BE(body.length + 12, 12);
  return Buffer.concat([header, body, Buffer.alloc(8)]);
}

function frame35(payload) {
  const plain = Buffer.concat([Buffer.alloc(4), Buffer.from(JSON.stringify(payload))]);
  const header = Buffer.alloc(18);
  header.writeUInt32BE(0x6699, 0);
  header.writeUInt32BE(plain.length + 28, 14);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-128-gcm", KEY, iv);
  cipher.setAAD(header.subarray(4));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([header, iv, body, cipher.getAuthTag(), Buffer.from([0, 0, 0x99, 0x66])]);
}

const gang = (deviceId, dp, ip) => ({ driver: "tuya", deviceId, ip, version: "3.4", dp });
let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tuya-discovery-"));
  setBaseDir(tmpDir);
  ensureDirs();
  saveDevices({
    a1: { ...gang("devA", 1, "10.0.0.1"), hidden: true },
    a2: gang("devA", 2, "10.0.0.1"),
    b1: gang("devB", 1, "10.0.0.2"),
    plug: { id: "peer1", endpoint: 1 },
  });
});

afterEach(() => fs.rmSync(tmpDir, { recursive: true }));

describe("decodeAnnouncement", () => {
  it("decodes 3.4 and 3.5 frames", () => {
    assert.deepEqual(decodeAnnouncement(frame34({ gwId: "devA", version: "3.4" })), { deviceId: "devA", version: "3.4" });
    assert.deepEqual(decodeAnnouncement(frame35({ gwId: "devA", version: "3.5" })), { deviceId: "devA", version: "3.5" });
  });
  it("returns null for empty, truncated, and foreign packets", () => {
    const frame = frame35({ gwId: "devA" });
    for (const bad of [Buffer.alloc(0), frame.subarray(0, 40), Buffer.from("not a tuya frame at all"), frame34({ ip: "10.0.0.1" })]) {
      assert.equal(decodeAnnouncement(bad), null);
    }
  });
});

describe("updateTuyaAddress", () => {
  it("updates every gang of the device and nothing else", () => {
    const before = loadDevices();
    assert.equal(updateTuyaAddress("devA", "10.0.0.9", "3.5"), true);
    const after = loadDevices();
    assert.deepEqual(after.a1, { ...before.a1, ip: "10.0.0.9", version: "3.5" });
    assert.deepEqual(after.a2, { ...before.a2, ip: "10.0.0.9", version: "3.5" });
    assert.deepEqual(after.b1, before.b1);
    assert.deepEqual(after.plug, before.plug);
  });
  it("does not write for an unchanged address or an unknown device", () => {
    const file = path.join(tmpDir, "devices.json");
    const before = fs.statSync(file, { bigint: true }).mtimeNs;
    assert.equal(updateTuyaAddress("devA", "10.0.0.1", "3.4"), false);
    assert.equal(updateTuyaAddress("stranger", "10.0.0.9", "3.4"), false);
    assert.equal(fs.statSync(file, { bigint: true }).mtimeNs, before);
  });
});

describe("startTuyaDiscovery", () => {
  it("takes the address from the packet's sender, not its payload", async () => {
    const discovery = startTuyaDiscovery({ port: 0 });
    await once(discovery.socket, "listening");
    const sender = dgram.createSocket("udp4");
    try {
      const received = once(discovery.socket, "message");
      sender.send(frame35({ gwId: "devA", ip: "10.9.9.9", version: "3.5" }), discovery.socket.address().port, "127.0.0.1");
      await received;
      assert.equal(loadDevices().a1.ip, "127.0.0.1");
    } finally {
      sender.close();
      await discovery.stop();
    }
  });
});
