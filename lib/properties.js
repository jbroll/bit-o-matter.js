/**
 * Map property writes to Matter commands, and property reads from Matter attributes.
 */

import { resolveTuya, tuyaSet } from "./tuya.js";

// Swappable so tests never dial a device; ESM namespace bindings are read-only.
export const tuyaPropertyDriver = { set: tuyaSet };

/**
 * Send a command to set a property value on a device.
 * @param {object} controller - matter.js controller (unused for tuya)
 * @param {object} entry - registry entry; tuya entries carry { deviceId, dp }
 * @param {string} prop - property name (e.g. "on", "brightness")
 * @param {*} value - the value to set
 * @returns the value written, after driver coercion
 */
export async function setProperty(controller, entry, prop, value) {
  if (entry.driver === "tuya") return setTuyaProperty(entry, prop, value);

  const peer = controller.peers.get(entry.id);
  if (!peer) throw new UnreachableError("Device not found in controller storage");

  const { Invoke } = await import("@matter/main/protocol");

  const handler = WRITERS[prop];
  if (!handler) throw new PropertyError(prop, "read-only or unknown");

  const { cluster, command, fields } = await handler(value);

  const req = { endpoint: entry.endpoint, cluster, command };
  if (fields) req.fields = fields;

  for await (const _ of peer.interaction.invoke(
    Invoke(Invoke.ConcreteCommandRequest(req)),
  )) { /* drain */ }

  return value;
}

async function setTuyaProperty(entry, prop, value) {
  if (prop !== "on") throw new PropertyError(prop, "read-only or unknown");
  if (value === true || value === 1 || value === "true") value = true;
  else if (value === false || value === 0 || value === "false") value = false;
  else throw new PropertyError(prop, "expected a boolean");
  await tuyaPropertyDriver.set({ ...resolveTuya(entry), dp: entry.dp, value });
  return value;
}

export class PropertyError extends Error {
  constructor(prop, reason) {
    super(`Cannot set '${prop}': ${reason}`);
    this.prop = prop;
    this.statusCode = 409;
  }
}

export class UnreachableError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnreachableError";
  }
}

const WRITERS = {
  async on(value) {
    const { OnOff } = await import("@matter/main/clusters/on-off");
    return {
      cluster: OnOff.Cluster,
      command: value ? "on" : "off",
    };
  },

  async brightness(value) {
    const { LevelControl } = await import("@matter/main/clusters/level-control");
    return {
      cluster: LevelControl.Cluster,
      command: "moveToLevel",
      fields: { level: Math.round(value * 2.54), transitionTime: 0, optionsMask: 0, optionsOverride: 0 },
    };
  },
};
