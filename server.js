#!/usr/bin/env node

import os from "os";
import { ensureDirs, loadDevices, loadLocation } from "./lib/store.js";
import { getController } from "./lib/controller.js";
import { createService } from "./lib/service.js";
import { subscribeAll } from "./lib/subscriptions.js";
import { pollTuyaOnce, startTuyaPoll } from "./lib/tuya-poll.js";
import { startTuyaDiscovery } from "./lib/tuya-discovery.js";
import { startScheduler } from "./lib/scheduler.js";
import { parseLinks } from "./lib/ui-page.js";

const port = parseInt(process.env.PORT || "3000", 10);

async function main() {
  const name = process.env.SERVICE_NAME || os.hostname();
  const links = parseLinks(process.env.SERVICE_LINKS);
  ensureDirs();

  const controller = await getController();
  const svc = createService({ port, controller, name, links });

  const nameOf = (peerId) => Object.entries(loadDevices())
    .find(([, entry]) => entry.driver !== "tuya" && entry.id === peerId)?.[0];
  const subscriptions = await subscribeAll(controller, {
    devices: loadDevices(),
    onUpdate: svc.updateCache,
    nameOf,
  });
  svc.events.on("interact", ({ thing }) => {
    const entry = loadDevices()[thing];
    if (entry && entry.driver !== "tuya") subscriptions.retryNow(entry.id);
  });

  const pollOptions = {
    cache: svc.cache,
    updateCache: svc.updateCache,
    lastCommand: svc.lastCommand,
  };
  await pollTuyaOnce(pollOptions);
  const stopPoll = startTuyaPoll(pollOptions);
  const discovery = startTuyaDiscovery();
  const stopScheduler = startScheduler({
    getDevices: loadDevices,
    getLocation: loadLocation,
    apply: async (thing, entry) => {
      await svc.applyProperty(thing, "on", entry.action === "on");
    },
  });

  await svc.listen();
  console.log(`bit-o-matter service listening on http://localhost:${port}`);

  async function shutdown() {
    console.log("Shutting down...");
    stopScheduler();
    stopPoll();
    await discovery.stop();
    subscriptions.stop();
    await svc.close();
    await controller.close();
    process.exit(0);
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Fatal:", err.message || err);
  process.exit(1);
});
