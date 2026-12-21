const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

// A broken registry repeats every tick; report it once per process.
let registryErrorLogged = false;

function pad2(n) {
  return String(n).padStart(2, "0");
}

function datePrefix(now) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function timeOf(now) {
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

function entryError(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return "Schedule entry must be an object";
  if (entry.repeat !== "daily" && entry.repeat !== "weekly") return `Invalid repeat: ${entry.repeat}`;
  if (entry.repeat === "weekly") {
    if (!WEEKDAYS.includes(entry.day)) return `Invalid day for weekly entry: ${entry.day}`;
  } else if (entry.day !== undefined) {
    return `Daily entry must not have a day: ${entry.day}`;
  }
  if (typeof entry.time !== "string" || !TIME_RE.test(entry.time)) return `Invalid time: ${entry.time}`;
  if (entry.action !== "on" && entry.action !== "off") return `Invalid action: ${entry.action}`;
  return null;
}

function isValidEntry(entry) {
  return entryError(entry) === null;
}

function entryKey(entry) {
  return `${entry.repeat}|${entry.repeat === "weekly" ? entry.day : ""}|${entry.time}`;
}

function copyEntry(entry) {
  return entry.repeat === "weekly"
    ? { repeat: "weekly", day: entry.day, time: entry.time, action: entry.action }
    : { repeat: "daily", time: entry.time, action: entry.action };
}

function fireSignature(now, thing, entry) {
  return `${datePrefix(now)}|${thing}|${entry.repeat}|${entry.day ?? ""}|${entry.time}|${entry.action}`;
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

export function dueEntries(devices, now) {
  const due = [];
  if (!devices || typeof devices !== "object") return due;
  const time = timeOf(now);
  const weekday = WEEKDAYS[now.getDay()];
  for (const [thing, device] of Object.entries(devices)) {
    if (!device || typeof device !== "object" || !Array.isArray(device.schedule)) continue;
    for (const entry of device.schedule) {
      if (!isValidEntry(entry) || entry.time !== time) continue;
      if (entry.repeat === "weekly" && entry.day !== weekday) continue;
      due.push({
        thing,
        repeat: entry.repeat,
        day: entry.day,
        time: entry.time,
        action: entry.action,
      });
    }
  }
  return due;
}

export async function runDueOnce({ devices, now, fired, apply }) {
  for (const entry of dueEntries(devices, now)) {
    const signature = fireSignature(now, entry.thing, entry);
    if (fired.has(signature)) continue;
    fired.add(signature);
    try {
      await apply(entry.thing, entry);
    } catch (err) {
      console.error(`Scheduler: ${entry.thing} ${entry.action} at ${entry.time} failed: ${err.message}`);
    }
  }
}

export function startScheduler({ getDevices, apply, intervalMs = 15000, now = () => new Date() } = {}) {
  const fired = new Set();
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const current = now();
      const today = `${datePrefix(current)}|`;
      for (const signature of fired) {
        if (!signature.startsWith(today)) fired.delete(signature);
      }
      await runDueOnce({ devices: getDevices(), now: current, fired, apply });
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
