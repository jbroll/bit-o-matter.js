import crypto from "node:crypto";
import dgram from "node:dgram";
import { loadDevices, saveDevices } from "./store.js";

const PORT = 6667;
const PREFIX_35 = 0x00006699;
// Every Tuya device encrypts its announcements with this published key.
const KEY = crypto.createHash("md5").update("yGAdlopoPVldABfn").digest();

function decrypt(frame) {
  if (frame.readUInt32BE(0) === PREFIX_35) {
    const tagEnd = 18 + frame.readUInt32BE(14);
    const decipher = crypto.createDecipheriv("aes-128-gcm", KEY, frame.subarray(18, 30), { authTagLength: 16 });
    decipher.setAAD(frame.subarray(4, 18));
    decipher.setAuthTag(frame.subarray(tagEnd - 16, tagEnd));
    return Buffer.concat([decipher.update(frame.subarray(30, tagEnd - 16)), decipher.final()]);
  }
  const decipher = crypto.createDecipheriv("aes-128-ecb", KEY, null);
  return Buffer.concat([decipher.update(frame.subarray(20, -8)), decipher.final()]);
}

export function decodeAnnouncement(frame) {
  try {
    const text = decrypt(frame).toString("utf8");
    const { gwId, version } = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    return typeof gwId === "string" ? { deviceId: gwId, version } : null;
  } catch {
    return null;
  }
}

export function updateTuyaAddress(deviceId, ip, version) {
  const devices = loadDevices();
  const stale = Object.values(devices).filter((entry) => entry.driver === "tuya"
    && entry.deviceId === deviceId
    && (entry.ip !== ip || (version && entry.version !== version)));
  if (stale.length === 0) return false;
  for (const entry of stale) {
    entry.ip = ip;
    if (version) entry.version = version;
  }
  saveDevices(devices);
  return true;
}

export function startTuyaDiscovery({ port = PORT } = {}) {
  const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
  socket.on("message", (frame, { address }) => {
    const found = decodeAnnouncement(frame);
    if (!found) return;
    try {
      if (updateTuyaAddress(found.deviceId, address, found.version)) {
        console.log(`Tuya ${found.deviceId} is at ${address}`);
      }
    } catch (err) {
      console.error(`Tuya discovery: ${err.message}`);
    }
  });
  socket.on("error", (err) => console.error(`Tuya discovery: ${err.message}`));
  socket.bind(port);
  return { socket, stop: () => new Promise((resolve) => socket.close(resolve)) };
}
