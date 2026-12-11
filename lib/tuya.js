import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import net from "node:net";

const PORT = 6668;
const DEFAULT_TIMEOUT_MS = 5000;

const PREFIX_34 = 0x000055aa;
const PREFIX_35 = 0x00006699;
const SUFFIX_34 = Buffer.from([0x00, 0x00, 0xaa, 0x55]);
const SUFFIX_35 = Buffer.from([0x00, 0x00, 0x99, 0x66]);

const SESS_KEY_NEG_START = 3;
const SESS_KEY_NEG_RES = 4;
const SESS_KEY_NEG_FINISH = 5;
const CONTROL_NEW = 13;
const DP_QUERY_NEW = 16;

const DEFAULT_SECRETS = new URL("../secret.env", import.meta.url);
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"]);

// Devices reject sequence 0 and out-of-order frames; each connection takes a
// three-frame block (start, finish, request) from one increasing counter.
let sequenceBase = 1;

function takeSequence() {
  const start = sequenceBase;
  sequenceBase = (sequenceBase + 3) >>> 0;
  if (sequenceBase === 0) sequenceBase = 1;
  return start;
}

export class TuyaNoSecret extends Error {
  constructor(thing) {
    super(`No Tuya secret for ${thing}`);
    this.name = "TuyaNoSecret";
  }
}

export class TuyaUnreachable extends Error {
  constructor(ip) {
    super(`Tuya ${ip} timed out`);
    this.name = "TuyaUnreachable";
  }
}

export function loadTuyaSecrets(file = process.env.TUYA_SECRETS || DEFAULT_SECRETS) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return new Map();
    throw err;
  }

  const blocks = {};
  for (const line of text.split("\n")) {
    const match = /^TUYA_DEVICE_(\d+)_(NAME|ID|KEY|IP|VERSION)=(.*)$/.exec(line.trim());
    if (match) (blocks[match[1]] ??= {})[match[2].toLowerCase()] = match[3];
  }

  return new Map(
    Object.values(blocks)
      .filter((block) => block.id && block.key)
      .map((block) => [block.id, { key: block.key, ip: block.ip, version: block.version }]),
  );
}

export function resolveTuya(entry) {
  const thing = entry.id ?? entry.deviceId;
  const secret = loadTuyaSecrets().get(entry.deviceId);
  if (!secret) throw new TuyaNoSecret(thing);
  return {
    key: secret.key,
    ip: entry.ip ?? secret.ip,
    version: String(entry.version ?? secret.version),
  };
}

export async function tuyaStatus({ ip, version, key, timeoutMs }) {
  const body = await exchange({
    ip,
    version,
    key,
    timeoutMs,
    command: DP_QUERY_NEW,
    plain: Buffer.from("{}"),
    accept(frame) {
      const payload = frame.payload?.data?.dps ? frame.payload.data : frame.payload;
      return payload?.dps ? payload : undefined;
    },
  });
  return { dps: body.dps };
}

export async function tuyaSet({ ip, version, key, dp, value, timeoutMs }) {
  const plain = Buffer.concat([
    versionHeader(version),
    Buffer.from(JSON.stringify({
      protocol: 5,
      t: Math.floor(Date.now() / 1000),
      data: { dps: { [dp]: value } },
    })),
  ]);
  await exchange({
    ip,
    version,
    key,
    timeoutMs,
    command: CONTROL_NEW,
    plain,
    accept: (frame) => (frame.command === CONTROL_NEW ? true : undefined),
  });
}

function versionHeader(version) {
  return Buffer.from(version + "\0".repeat(12));
}

function keyBuffer(key) {
  const buffer = Buffer.from(key ?? "", "utf8");
  if (buffer.length !== 16) throw new Error("Tuya local key must be 16 bytes");
  return buffer;
}

function pad(plain) {
  const padding = 16 - (plain.length % 16);
  return Buffer.concat([plain, Buffer.alloc(padding, padding)]);
}

function encryptECB(key, data) {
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

function encryptGCM(key, plain, iv, aad) {
  const cipher = crypto.createCipheriv("aes-128-gcm", key, iv);
  if (aad) cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { ciphertext, tag: cipher.getAuthTag() };
}

function buildFrame(version, key, command, plain, sequence) {
  if (version === "3.5") {
    const header = Buffer.alloc(18);
    header.writeUInt32BE(PREFIX_35, 0);
    header.writeUInt32BE(sequence, 6);
    header.writeUInt32BE(command, 10);
    header.writeUInt32BE(plain.length + 28, 14);
    const iv = crypto.randomBytes(12);
    const { ciphertext, tag } = encryptGCM(key, plain, iv, header.subarray(4, 18));
    return Buffer.concat([header, iv, ciphertext, tag, SUFFIX_35]);
  }

  const encrypted = encryptECB(key, pad(plain));
  const header = Buffer.alloc(16);
  header.writeUInt32BE(PREFIX_34, 0);
  header.writeUInt32BE(sequence, 4);
  header.writeUInt32BE(command, 8);
  header.writeUInt32BE(encrypted.length + 36, 12);
  const signature = crypto.createHmac("sha256", key)
    .update(Buffer.concat([header, encrypted]))
    .digest();
  return Buffer.concat([header, encrypted, signature, SUFFIX_34]);
}

function readFrame(buffer, key) {
  if (buffer.length < 4) return null;
  const prefix = buffer.readUInt32BE(0);
  let size;
  if (prefix === PREFIX_34) {
    if (buffer.length < 16) return null;
    size = 16 + buffer.readUInt32BE(12);
  } else if (prefix === PREFIX_35) {
    if (buffer.length < 18) return null;
    size = 22 + buffer.readUInt32BE(14);
  } else {
    throw new Error("Tuya frame prefix mismatch");
  }
  if (buffer.length < size) return null;
  const frame = buffer.subarray(0, size);
  return { ...decodeFrame(prefix, frame, key), rest: buffer.subarray(size) };
}

function decodeFrame(prefix, frame, key) {
  if (prefix === PREFIX_34) {
    const length = frame.readUInt32BE(12);
    if (length < 40) throw new Error("Tuya frame length mismatch");
    const retcode = frame.readUInt32BE(16);
    const encrypted = frame.subarray(20, 16 + length - 36);
    const signature = frame.subarray(16 + length - 36, 16 + length - 4);
    const expected = crypto.createHmac("sha256", key)
      .update(frame.subarray(0, 16 + length - 36))
      .digest();
    if (!crypto.timingSafeEqual(signature, expected)) {
      throw new Error("Tuya frame signature mismatch");
    }
    if (retcode !== 0) throw new Error(`Tuya device returned error code ${retcode}`);
    const raw = decryptECB(key, encrypted);
    return {
      command: frame.readUInt32BE(8),
      raw,
      payload: decodePayload(raw, "3.4"),
    };
  }

  const decipher = crypto.createDecipheriv("aes-128-gcm", key, frame.subarray(18, 30));
  decipher.setAAD(frame.subarray(4, 18));
  decipher.setAuthTag(frame.subarray(frame.length - 20, frame.length - 4));
  const plain = Buffer.concat([
    decipher.update(frame.subarray(30, frame.length - 20)),
    decipher.final(),
  ]);
  const retcode = plain.readUInt32BE(0);
  if (retcode !== 0) throw new Error(`Tuya device returned error code ${retcode}`);
  const raw = plain.subarray(4);
  return {
    command: frame.readUInt32BE(10),
    raw,
    payload: decodePayload(raw, "3.5"),
  };
}

function decodePayload(raw, version) {
  const body = raw.length >= 15 && raw.toString("latin1", 0, 3) === version
    ? raw.subarray(15)
    : raw;
  const text = body.toString("utf8").replace(/\0+$/, "");
  if (!/^[[{]/.test(text)) return null;
  // Session-key negotiation frames carry raw nonces, which can begin with a
  // brace and are not JSON.
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function frameReader(socket, ip, key) {
  let currentKey = key;
  let buffered = Buffer.alloc(0);
  const queue = [];
  const waiters = [];
  let failure = null;

  const fail = (err) => {
    failure = err;
    for (const waiter of waiters.splice(0)) waiter.reject(err);
  };
  const pump = () => {
    try {
      for (;;) {
        const parsed = readFrame(buffered, currentKey);
        if (!parsed) return;
        buffered = parsed.rest;
        const waiter = waiters.shift();
        if (waiter) waiter.resolve(parsed);
        else queue.push(parsed);
      }
    } catch (err) {
      fail(err);
    }
  };

  socket.on("data", (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    pump();
  });
  socket.on("error", (err) => {
    fail(UNREACHABLE_CODES.has(err.code)
      ? new TuyaUnreachable(ip)
      : new Error(`Tuya ${ip}: ${err.code || err.message}`));
  });
  socket.on("close", () => fail(new Error(`Tuya ${ip} closed the connection`)));
  socket.on("timeout", () => {
    fail(new TuyaUnreachable(ip));
    socket.destroy();
  });

  return {
    setKey(nextKey) {
      currentKey = nextKey;
    },
    next() {
      if (queue.length) return Promise.resolve(queue.shift());
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
  };
}

async function negotiate(socket, reader, version, key, frameFor) {
  const localNonce = crypto.randomBytes(16);
  socket.write(frameFor(key, SESS_KEY_NEG_START, localNonce));

  const response = await reader.next();
  if (response.command !== SESS_KEY_NEG_RES || response.raw.length < 48) {
    throw new Error("Tuya session key negotiation failed");
  }
  const remoteNonce = response.raw.subarray(0, 16);
  const signature = crypto.createHmac("sha256", key).update(localNonce).digest();
  if (!crypto.timingSafeEqual(signature, response.raw.subarray(16, 48))) {
    throw new Error("Tuya session key signature mismatch");
  }

  socket.write(frameFor(
    key,
    SESS_KEY_NEG_FINISH,
    crypto.createHmac("sha256", key).update(remoteNonce).digest(),
  ));

  const sessionNonce = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) sessionNonce[i] = localNonce[i] ^ remoteNonce[i];
  return version === "3.4"
    ? encryptECB(key, sessionNonce)
    : encryptGCM(key, sessionNonce, localNonce.subarray(0, 12)).ciphertext;
}

async function exchange({ ip, version, key, timeoutMs = DEFAULT_TIMEOUT_MS, command, plain, accept }) {
  if (version !== "3.4" && version !== "3.5") {
    throw new Error(`Unsupported Tuya protocol version: ${version}`);
  }
  const localKey = keyBuffer(key);
  const socket = net.connect(PORT, ip);
  socket.setTimeout(timeoutMs);
  let sequence = takeSequence();
  const frameFor = (frameKey, command, plain) =>
    buildFrame(version, frameKey, command, plain, sequence++);

  let deadline;
  const expired = new Promise((_, reject) => {
    deadline = setTimeout(() => {
      reject(new TuyaUnreachable(ip));
      socket.destroy();
    }, timeoutMs);
  });

  const run = async () => {
    const reader = frameReader(socket, ip, localKey);
    const sessionKey = await negotiate(socket, reader, version, localKey, frameFor);
    reader.setKey(sessionKey);

    socket.write(frameFor(sessionKey, command, plain));
    for (;;) {
      const value = accept(await reader.next());
      if (value !== undefined) return value;
    }
  };

  try {
    return await Promise.race([run(), expired]);
  } finally {
    clearTimeout(deadline);
    socket.destroy();
  }
}
