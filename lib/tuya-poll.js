import { loadDevices } from "./store.js";
import { resolveTuya, tuyaStatus, TuyaNoSecret } from "./tuya.js";

// Swappable so tests never dial a device.
export const tuyaPollDriver = { status: tuyaStatus };

const COMMAND_GRACE_MS = 2000;

// A missing secret repeats every cycle; report each thing once per process.
const noSecretLogged = new Set();
let registryErrorLogged = false;

// Tuya reports DP values as 0/1 ints on some firmware and booleans on others.
function toBool(value) {
  return value === true || value === 1 || value === "true";
}

export async function pollTuyaOnce({ cache, updateCache, lastCommand = new Map(), now = Date.now() } = {}) {
  const devices = loadDevices();
  const groups = new Map();
  for (const [thing, entry] of Object.entries(devices)) {
    if (entry.driver !== "tuya") continue;
    if (now - (lastCommand.get(thing) ?? 0) < COMMAND_GRACE_MS) continue;
    const group = groups.get(entry.deviceId) ?? { entry, things: [] };
    group.things.push(thing);
    groups.set(entry.deviceId, group);
  }

  for (const { entry, things } of groups.values()) {
    let dps;
    try {
      ({ dps } = await tuyaPollDriver.status({ ...resolveTuya(entry), timeoutMs: 3000 }));
    } catch (err) {
      if (err instanceof TuyaNoSecret) {
        for (const thing of things) {
          if (noSecretLogged.has(thing)) continue;
          noSecretLogged.add(thing);
          console.error(`Tuya poll: no secret for '${thing}'`);
        }
      }
      continue;
    }
    for (const thing of things) {
      const dp = devices[thing].dp;
      if (!dps || !(dp in dps)) continue;
      if (Date.now() - (lastCommand.get(thing) ?? 0) < COMMAND_GRACE_MS) continue;
      const on = toBool(dps[dp]);
      if (cache.get(thing)?.on !== on) updateCache(thing, "on", on);
    }
  }
}

export function startTuyaPoll({ cache, updateCache, lastCommand, intervalMs = 5000 } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await pollTuyaOnce({ cache, updateCache, lastCommand });
    } catch (err) {
      if (!registryErrorLogged) {
        registryErrorLogged = true;
        console.error(`Tuya poll: cannot read the device registry: ${err.message}`);
      }
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
