import { sunTime } from "./sun.js";

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SUN_EVENTS = ["sunrise", "sunset"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

// A broken registry repeats every tick; report it once per process.
let registryErrorLogged = false;

function pad2(n) {
  return String(n).padStart(2, "0");
}

function datePrefix(now) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function fnv1a(seed) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function rolledOffsetSeconds(seed, jitterMinutes) {
  if (!jitterMinutes) return 0;
  return (fnv1a(seed) % (2 * jitterMinutes * 60 + 1)) - jitterMinutes * 60;
}

function entryError(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return "Schedule entry must be an object";
  if (entry.repeat !== "daily" && entry.repeat !== "weekly") return `Invalid repeat: ${entry.repeat}`;
  if (entry.repeat === "weekly") {
    if (!WEEKDAYS.includes(entry.day)) return `Invalid day for weekly entry: ${entry.day}`;
  } else if (entry.day !== undefined) {
    return `Daily entry must not have a day: ${entry.day}`;
  }
  const sun = SUN_EVENTS.includes(entry.time);
  if (!sun && (typeof entry.time !== "string" || !TIME_RE.test(entry.time))) return `Invalid time: ${entry.time}`;
  if (entry.offsetMinutes !== undefined) {
    if (!sun) return "offsetMinutes needs a time of sunrise or sunset";
    if (!Number.isInteger(entry.offsetMinutes) || Math.abs(entry.offsetMinutes) > 180) return `Invalid offsetMinutes: ${entry.offsetMinutes}`;
  }
  if (entry.action !== "on" && entry.action !== "off") return `Invalid action: ${entry.action}`;
  if (entry.jitterMinutes !== undefined && (!Number.isInteger(entry.jitterMinutes) || entry.jitterMinutes < 0 || entry.jitterMinutes > 120)) return `Invalid jitterMinutes: ${entry.jitterMinutes}`;
  return null;
}

function isValidEntry(entry) {
  return entryError(entry) === null;
}

// "07:30", "sunset", "sunset-20", "sunrise+15"
function timeKey({ time, offsetMinutes }) {
  if (!offsetMinutes) return time;
  return `${time}${offsetMinutes > 0 ? "+" : ""}${offsetMinutes}`;
}

function nominalTime(entry, day, location) {
  if (SUN_EVENTS.includes(entry.time)) {
    const event = location && sunTime(entry.time, day, location);
    return event && new Date(event.getTime() + (entry.offsetMinutes ?? 0) * 60000);
  }
  const [hour, minute] = entry.time.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0);
}

function entryKey(entry) {
  return `${entry.repeat}|${entry.repeat === "weekly" ? entry.day : ""}|${timeKey(entry)}`;
}

function copyEntry(entry) {
  const copy = entry.repeat === "weekly"
    ? { repeat: "weekly", day: entry.day, time: entry.time, action: entry.action }
    : { repeat: "daily", time: entry.time, action: entry.action };
  if (entry.offsetMinutes) copy.offsetMinutes = entry.offsetMinutes;
  if (entry.jitterMinutes > 0) copy.jitterMinutes = entry.jitterMinutes;
  return copy;
}

function fireSignature(thing, entry) {
  return `${entry.occurrence}|${thing}|${entry.repeat}|${entry.day ?? ""}|${timeKey(entry)}|${entry.action}`;
}

export function validateSchedule(schedule) {
  if (!Array.isArray(schedule)) throw new Error("Schedule must be an array");
  const seen = new Set();
  return schedule.map((entry) => {
    const error = entryError(entry);
    if (error) throw new Error(error);
    const key = entryKey(entry);
    if (seen.has(key)) throw new Error(`Duplicate schedule entry: ${key}`);
    seen.add(key);
    return copyEntry(entry);
  });
}

export function dueEntries(devices, now, location = null) {
  const due = [];
  if (!devices || typeof devices !== "object") return due;
  for (const [thing, device] of Object.entries(devices)) {
    if (!device || typeof device !== "object" || !Array.isArray(device.schedule)) continue;
    for (const entry of device.schedule) {
      if (!isValidEntry(entry)) continue;
      for (let dayOffset = -1; dayOffset <= 1; dayOffset++) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
        if (entry.repeat === "weekly" && WEEKDAYS[day.getDay()] !== entry.day) continue;
        const nominal = nominalTime(entry, day, location);
        if (!nominal) continue;
        const occurrence = datePrefix(day);
        const seed = fireSignature(thing, { ...entry, occurrence });
        const effective = new Date(nominal.getTime() + rolledOffsetSeconds(seed, entry.jitterMinutes) * 1000);
        if (!(effective <= now && now < new Date(effective.getTime() + 60000))) continue;
        const result = {
          thing,
          repeat: entry.repeat,
          day: entry.day,
          time: entry.time,
          action: entry.action,
          occurrence,
        };
        if (entry.offsetMinutes) result.offsetMinutes = entry.offsetMinutes;
        if (entry.jitterMinutes > 0) result.jitterMinutes = entry.jitterMinutes;
        due.push(result);
      }
    }
  }
  return due;
}

export async function runDueOnce({ devices, location, now, fired, apply }) {
  for (const entry of dueEntries(devices, now, location)) {
    const signature = fireSignature(entry.thing, entry);
    if (fired.has(signature)) continue;
    fired.add(signature);
    try {
      await apply(entry.thing, entry);
    } catch (err) {
      console.error(`Scheduler: ${entry.thing} ${entry.action} at ${timeKey(entry)} failed: ${err.message}`);
    }
  }
}

export function startScheduler({ getDevices, getLocation = () => null, apply, intervalMs = 15000, now = () => new Date() } = {}) {
  const fired = new Set();
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const current = now();
      const yesterday = datePrefix(new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1));
      for (const signature of fired) {
        if (signature.split("|")[0] < yesterday) fired.delete(signature);
      }
      await runDueOnce({ devices: getDevices(), location: getLocation(), now: current, fired, apply });
    } catch (err) {
      if (!registryErrorLogged) {
        registryErrorLogged = true;
        console.error(`Scheduler: cannot read the device registry: ${err.message}`);
      }
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
