#!/usr/bin/env node

import { ensureDirs, loadDevices } from "./lib/store.js";
import { getController } from "./lib/controller.js";
import { createService } from "./lib/service.js";
import { subscribeAll } from "./lib/subscriptions.js";
import { pollTuyaOnce, startTuyaPoll } from "./lib/tuya-poll.js";
import { startScheduler } from "./lib/scheduler.js";

const port = parseInt(process.env.PORT || "3000", 10);

async function main() {
  ensureDirs();

  const controller = await getController();
  const svc = createService({ port, controller });

  const devices = loadDevices();
  if (Object.keys(devices).length > 0) {
    // Detached: offline Matter peers retry via sustained subscriptions,
    // and must never block boot or the Tuya poll below.
    console.log("Subscribing to devices in the background...");
    const nameOf = (peerId) => Object.entries(loadDevices())
      .find(([, entry]) => entry.driver !== "tuya" && entry.id === peerId)?.[0];
    subscribeAll(controller, svc.cache, devices, svc.updateCache, nameOf)
      .catch((err) => console.error("subscription loop failed:", err.message));
  }

  const pollOptions = {
    cache: svc.cache,
    updateCache: svc.updateCache,
    lastCommand: svc.lastCommand,
  };
  await pollTuyaOnce(pollOptions);
  const stopPoll = startTuyaPoll(pollOptions);
  const stopScheduler = startScheduler({
    getDevices: loadDevices,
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
