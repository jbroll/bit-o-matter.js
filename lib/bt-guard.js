/**
 * Snapshot and restore Bluetooth adapter state around BLE operations.
 *
 * Noble's raw HCI socket resets the adapter without going through BlueZ,
 * which drops existing HID links and clears page-scan (connectable).
 * This module reads btmgmt before the BLE operation and restores
 * connectable afterward so BR/EDR devices (keyboards) can reconnect.
 */

import { execFile } from "child_process";

function execRun(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.join(" ")}: ${stderr || err.message}`));
      else resolve(stdout);
    });
  });
}

/**
 * Parse `btmgmt info` output for current settings.
 */
function parseInfo(out) {
  const settingsMatch = out.match(/current settings:\s*(.+)/);
  return {
    connectable: settingsMatch ? settingsMatch[1].includes("connectable") : null,
  };
}

async function snapshot(run) {
  return parseInfo(await run("btmgmt", ["info"]));
}

async function restore(before, run) {
  if (before.connectable === null) return;

  let after;
  try {
    after = await snapshot(run);
  } catch {
    return;
  }

  if (before.connectable && !after.connectable) {
    await run("sudo", ["btmgmt", "connectable", "on"]);
  }
}

/**
 * Run an async function with BT adapter state protection.
 * Snapshots adapter settings before, restores connectable afterward.
 */
export async function withBtGuard(fn, { _run = execRun } = {}) {
  let before;
  try {
    before = await snapshot(_run);
  } catch {
    return await fn();
  }

  try {
    return await fn();
  } finally {
    await restore(before, _run).catch(() => {});
  }
}

// Exported for tests
export { parseInfo as _parseInfo };
