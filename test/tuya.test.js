import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import net from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  loadTuyaSecrets,
  resolveTuya,
  tuyaSet,
  tuyaStatus,
  TuyaNoSecret,
  TuyaUnreachable,
} from "../lib/tuya.js";

const KEY = Buffer.from("k".repeat(16));
const PREFIX_34 = 0x000055aa;
const PREFIX_35 = 0x00006699;

function encryptECB(key, plain) {
  const padding = 16 - (plain.length % 16);
  const data = Buffer.concat([plain, Buffer.alloc(padding, padding)]);
  const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function decryptECB(key, ciphertext) {
  const decipher = crypto.createDecipheriv("aes-128-ecb", key, null);
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.subarray(0, plain.length - plain[plain.length - 1]);
}

function decodeJSON(raw) {
  const body = raw.length >= 15 && /^3\.[45]$/.test(raw.toString("latin1", 0, 3))
    ? raw.subarray(15)
    : raw;
  const text = body.toString("utf8").replace(/\0+$/, "");
  if (!/^[[{]/.test(text)) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readRequest(buffer) {
  if (buffer.length < 4) return null;
  const prefix = buffer.readUInt32BE(0);
  let total;
  if (prefix === PREFIX_34) {
    if (buffer.length < 16) return null;
    total = 16 + buffer.readUInt32BE(12);
  } else if (prefix === PREFIX_35) {
    if (buffer.length < 18) return null;
    total = 22 + buffer.readUInt32BE(14);
  } else {
    throw new Error("unexpected Tuya prefix");
  }
  if (buffer.length < total) return null;
  return { prefix, frame: buffer.subarray(0, total), rest: buffer.subarray(total) };
}

function decodeRequest({ prefix, frame }, key) {
  if (prefix === PREFIX_34) {
    const length = frame.readUInt32BE(12);
    const raw = decryptECB(key, frame.subarray(16, 16 + length - 36));
    return {
      sequence: frame.readUInt32BE(4),
      command: frame.readUInt32BE(8),
      raw,
      payload: decodeJSON(raw),
    };
  }
  const decipher = crypto.createDecipheriv("aes-128-gcm", key, frame.subarray(18, 30));
  decipher.setAAD(frame.subarray(4, 18));
  decipher.setAuthTag(frame.subarray(frame.length - 20, frame.length - 4));
  const raw = Buffer.concat([
    decipher.update(frame.subarray(30, frame.length - 20)),
    decipher.final(),
  ]);
  return {
    sequence: frame.readUInt32BE(6),
    command: frame.readUInt32BE(10),
    raw,
    payload: decodeJSON(raw),
  };
}

function responseFor(prefix, sequence, command, body, key) {
  const plain = Buffer.isBuffer(body) ? body : body === null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  if (prefix === PREFIX_34) {
    const encrypted = encryptECB(key, plain);
    const header = Buffer.alloc(16);
    header.writeUInt32BE(PREFIX_34, 0);
    header.writeUInt32BE(sequence, 4);
    header.writeUInt32BE(command, 8);
    header.writeUInt32BE(encrypted.length + 40, 12);
    const data = Buffer.concat([header, Buffer.alloc(4), encrypted]);
    const signature = crypto.createHmac("sha256", key).update(data).digest();
    return Buffer.concat([data, signature, Buffer.from([0, 0, 0xaa, 0x55])]);
  }
  const raw = Buffer.concat([Buffer.alloc(4), plain]);
  const header = Buffer.alloc(18);
  header.writeUInt32BE(PREFIX_35, 0);
  header.writeUInt32BE(sequence, 6);
  header.writeUInt32BE(command, 10);
  header.writeUInt32BE(raw.length + 28, 14);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-128-gcm", key, iv);
  cipher.setAAD(header.subarray(4, 18));
  const ciphertext = Buffer.concat([cipher.update(raw), cipher.final()]);
  return Buffer.concat([header, iv, ciphertext, cipher.getAuthTag(), Buffer.from([0, 0, 0x99, 0x66])]);
}

function sessionKey(deviceNonce, clientNonce, version35) {
  const nonce = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) nonce[i] = deviceNonce[i] ^ clientNonce[i];
  if (version35) {
    const cipher = crypto.createCipheriv("aes-128-gcm", KEY, clientNonce.subarray(0, 12));
    return Buffer.concat([cipher.update(nonce), cipher.final()]);
  }
  const cipher = crypto.createCipheriv("aes-128-ecb", KEY, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(nonce), cipher.final()]);
}

function fakeDevice(state) {
  return net.createServer((socket) => {
    state.connections++;
    state.open++;
    state.sockets.add(socket);
    socket.on("close", () => {
      state.sockets.delete(socket);
      state.open--;
      if (state.open === 0) for (const resolve of state.closeWaiters.splice(0)) resolve();
    });
    let buffered = Buffer.alloc(0);
    let key = KEY;
    let clientNonce;
    let deviceNonce;
    socket.on("data", (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      for (;;) {
        const parsed = readRequest(buffered);
        if (!parsed) return;
        buffered = parsed.rest;
        const { sequence, command, raw, payload } = decodeRequest(parsed, key);
        if (command === 3) {
          clientNonce = raw.subarray(0, 16);
          deviceNonce = Buffer.from(state.negotiationNonce ?? crypto.randomBytes(16));
          const hmac = crypto.createHmac("sha256", KEY).update(clientNonce).digest();
          socket.write(responseFor(parsed.prefix, sequence, 4, Buffer.concat([deviceNonce, hmac]), key));
        } else if (command === 5) {
          const expected = crypto.createHmac("sha256", KEY).update(deviceNonce).digest();
          if (raw.equals(expected)) {
            key = sessionKey(deviceNonce, clientNonce, parsed.prefix === PREFIX_35);
          }
        } else if (command === 16) {
          socket.write(responseFor(parsed.prefix, sequence, 8, { dps: state.dps }, key));
        } else if (command === 13) {
          for (const [dp, value] of Object.entries(payload?.data?.dps ?? payload?.dps ?? {})) {
            state.dps[dp] = value;
            state.received[dp] = value;
          }
          if (state.endlessNonAck) {
            const interval = setInterval(() => {
              if (socket.destroyed) return;
              socket.write(responseFor(parsed.prefix, sequence, 8, { dps: state.dps }, key));
            }, 20);
            state.intervals.add(interval);
          } else if (state.statusOnlyControlAck) {
            socket.write(responseFor(parsed.prefix, sequence, 8, { dps: state.dps }, key));
            socket.end();
          } else {
            socket.write(responseFor(parsed.prefix, sequence, 13, null, key));
          }
        }
      }
    });
  });
}

async function withDevice(dps, fn, options = {}) {
  const state = {
    dps: { ...dps },
    received: {},
    connections: 0,
    open: 0,
    closeWaiters: [],
    sockets: new Set(),
    intervals: new Set(),
    waitForClose() {
      if (this.open === 0) return Promise.resolve();
      return new Promise((resolve) => this.closeWaiters.push(resolve));
    },
    ...options,
  };
  const server = fakeDevice(state);
  await new Promise((resolve) => server.listen(6668, "127.0.0.1", resolve));
  try {
    await fn(state);
  } finally {
    for (const interval of state.intervals) clearInterval(interval);
    for (const socket of state.sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function withSecrets(lines, fn) {
  const dir = mkdtempSync(join(tmpdir(), "tuya-secrets-"));
  const file = join(dir, "secret.env");
  writeFileSync(file, lines.join("\n"));
  const previous = process.env.TUYA_SECRETS;
  process.env.TUYA_SECRETS = file;
  try {
    await fn();
  } finally {
    if (previous === undefined) delete process.env.TUYA_SECRETS;
    else process.env.TUYA_SECRETS = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

const SECRET_LINES = [
  "TUYA_DEVICE_1_NAME=Seed switch",
  "TUYA_DEVICE_1_ID=devA",
  "TUYA_DEVICE_1_KEY=0123456789abcdef",
  "TUYA_DEVICE_1_IP=192.168.1.245",
  "TUYA_DEVICE_1_VERSION=3.4",
  "",
  "TUYA_DEVICE_2_ID=devB",
  "TUYA_DEVICE_2_KEY=fedcba9876543210",
  "TUYA_DEVICE_2_IP=192.168.1.247",
  "TUYA_DEVICE_2_VERSION=3.5",
  "UNRELATED=ignored",
];

test("status round-trips through a loopback device", async () => {
  await withDevice({ 1: true }, async () => {
    const { dps } = await tuyaStatus({ ip: "127.0.0.1", version: "3.4", key: KEY.toString() });
    assert.deepEqual(dps, { 1: true });
  });
});

test("missing secret names the thing, not the key", async () => {
  await withSecrets(SECRET_LINES, () => {
    assert.throws(
      () => resolveTuya({ driver: "tuya", deviceId: "ghost" }),
      (err) => err instanceof TuyaNoSecret && /ghost/.test(err.message),
    );
  });
});

test("a refused connection is unreachable, not a protocol error", async () => {
  await assert.rejects(
    tuyaStatus({ ip: "127.0.0.2", version: "3.4", key: KEY.toString(), timeoutMs: 2000 }),
    (err) => err instanceof TuyaUnreachable,
  );
});

test("concurrent sets to two gangs of one device both land", async () => {
  await withDevice({}, async (state) => {
    await Promise.all([
      tuyaSet({ ip: "127.0.0.1", version: "3.4", key: KEY.toString(), dp: 1, value: true }),
      tuyaSet({ ip: "127.0.0.1", version: "3.4", key: KEY.toString(), dp: 2, value: false }),
    ]);
    assert.equal(state.connections, 2);
    await state.waitForClose();
    assert.equal(state.open, 0);
    assert.deepEqual(state.received, { 1: true, 2: false });
  });
});

test("set waits for the control ack, not an unsolicited status", async () => {
  await withDevice({ 1: false }, async () => {
    await assert.rejects(
      tuyaSet({ ip: "127.0.0.1", version: "3.4", key: KEY.toString(), dp: 1, value: true, timeoutMs: 2000 }),
    );
  }, { statusOnlyControlAck: true });
});

test("set rejects on an absolute deadline even when non-ack frames keep arriving", async () => {
  await withDevice({ 1: false }, async () => {
    const started = Date.now();
    let guard;
    const guards = new Promise((_, reject) => {
      guard = setTimeout(() => reject(new Error("tuyaSet never settled")), 3000);
    });
    try {
      await assert.rejects(
        Promise.race([
          tuyaSet({ ip: "127.0.0.1", version: "3.4", key: KEY.toString(), dp: 1, value: true, timeoutMs: 300 }),
          guards,
        ]),
        (err) => !/never settled/.test(err.message),
      );
    } finally {
      clearTimeout(guard);
    }
    assert.ok(Date.now() - started < 2000, "set should reject close to timeoutMs");
  }, { endlessNonAck: true });
});

test("negotiation nonce that looks like JSON is not parsed as a payload", async () => {
  await withDevice({ 1: true }, async () => {
    const { dps } = await tuyaStatus({ ip: "127.0.0.1", version: "3.4", key: KEY.toString() });
    assert.deepEqual(dps, { 1: true });
  }, { negotiationNonce: Buffer.alloc(16, 0x7b) });
});

test("status and set round-trip on protocol 3.5", async () => {
  await withDevice({ 3: false }, async (state) => {
    await tuyaSet({ ip: "127.0.0.1", version: "3.5", key: KEY.toString(), dp: 3, value: true });
    assert.equal(state.dps[3], true);
    const { dps } = await tuyaStatus({ ip: "127.0.0.1", version: "3.5", key: KEY.toString() });
    assert.deepEqual(dps, { 3: true });
  });
});

test("loadTuyaSecrets parses device blocks from TUYA_SECRETS", async () => {
  await withSecrets(SECRET_LINES, () => {
    assert.deepEqual(loadTuyaSecrets(), new Map([
      ["devA", { key: "0123456789abcdef", ip: "192.168.1.245", version: "3.4" }],
      ["devB", { key: "fedcba9876543210", ip: "192.168.1.247", version: "3.5" }],
    ]));
  });
});

test("resolveTuya prefers registry ip and version, key from secrets", async () => {
  await withSecrets(SECRET_LINES, () => {
    assert.deepEqual(
      resolveTuya({ id: "seed-switch-1", deviceId: "devA", ip: "192.168.1.99", version: "3.5" }),
      { key: "0123456789abcdef", ip: "192.168.1.99", version: "3.5" },
    );
    assert.deepEqual(
      resolveTuya({ deviceId: "devB" }),
      { key: "fedcba9876543210", ip: "192.168.1.247", version: "3.5" },
    );
  });
});
