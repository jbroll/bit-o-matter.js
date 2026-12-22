import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { subscribeAll, nextDelay } from "../lib/subscriptions.js";

const FAST = { initialDelay: 5, maxDelay: 40, attemptTimeout: 30, jitter: 0 };
const ON = { kind: "attr-value", path: { clusterId: 6, attributeId: 0 }, value: true };

function mockController(peers) {
  return { peers: { [Symbol.iterator]() { return peers[Symbol.iterator](); } } };
}

async function* chunks(reports) {
  yield reports;
}

// behaviors: "ok" delivers reports and succeeds, "fail" throws, "hang" waits for abort
function mockPeer(id, reports = [ON], behaviors = ["ok"]) {
  const peer = {
    id,
    attempts: 0,
    requests: [],
    contexts: [],
    interaction: {
      async subscribe(request, context) {
        const behavior = behaviors[Math.min(peer.attempts, behaviors.length - 1)];
        peer.attempts++;
        peer.requests.push(request);
        peer.contexts.push(context);
        if (behavior === "fail") throw new Error("Connection refused");
        if (behavior === "hang") {
          return new Promise((_, reject) => {
            context.abort.addEventListener("abort", () => reject(new Error("Operation aborted")));
          });
        }
        await request.updated(chunks(reports));
        return {};
      },
    },
    lose() { peer.requests.at(-1).closed(); },
  };
  return peer;
}

async function until(check, ms = 1000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 2));
  }
}

let stop;
afterEach(() => stop?.());

async function start(peers, devices, options = {}) {
  const subs = await subscribeAll(mockController(peers), { devices, retry: FAST, ...options });
  stop = subs.stop;
  return subs;
}

describe("subscribeAll", () => {
  it("populates the cache from the initial report", async () => {
    const cache = new Map();
    const peer = mockPeer("peer1");
    await start([peer], { plug1: { id: "peer1", endpoint: 1 } }, { cache });
    await until(() => cache.get("plug1")?.on === true);
  });

  it("maps OnOff, LevelControl, and ColorControl attributes", async () => {
    const cache = new Map();
    const reports = [
      ON,
      { kind: "attr-value", path: { clusterId: 8, attributeId: 0 }, value: 128 },
      { kind: "attr-value", path: { clusterId: 768, attributeId: 0 }, value: 120 },
      { kind: "attr-value", path: { clusterId: 768, attributeId: 7 }, value: 350 },
      { kind: "attr-value", path: { clusterId: 999, attributeId: 0 }, value: "ignored" },
      { kind: "attr-value", path: { clusterId: 6, attributeId: 99 }, value: "ignored" },
      { kind: "attr-status", path: { clusterId: 6, attributeId: 0 }, status: 0 },
    ];
    await start([mockPeer("peer1", reports)], { light1: { id: "peer1", endpoint: 1 } }, { cache });
    await until(() => cache.get("light1")?.colorTemperature === 350);
    assert.deepEqual(cache.get("light1"), { on: true, brightness: 128, hue: 120, colorTemperature: 350 });
  });

  it("delivers reports through onUpdate instead of writing the cache", async () => {
    const cache = new Map();
    const updates = [];
    await start([mockPeer("peer1")], { plug1: { id: "peer1", endpoint: 1 } }, {
      cache, onUpdate: (thing, prop, value) => updates.push([thing, prop, value]),
    });
    await until(() => updates.length === 1);
    assert.deepEqual(updates, [["plug1", "on", true]]);
    assert.equal(cache.has("plug1"), false);
  });

  it("seeds from the controller's stored state when the initial report is empty", async () => {
    const peer = mockPeer("peer1", []);
    const stored = {
      onOff: { onOff: false },
      levelControl: { currentLevel: 200 },
      colorControl: { currentHue: 10, colorTemperatureMireds: 370 },
    };
    peer.endpoints = {
      has: (n) => n === 1,
      for: () => ({ maybeStateOf: (behavior) => stored[behavior] }),
    };
    const cache = new Map();
    await start([peer], { plug1: { id: "peer1", endpoint: 1 } }, { cache });
    await until(() => cache.get("plug1")?.on === false);
    assert.deepEqual(cache.get("plug1"), { on: false, brightness: 200, hue: 10, colorTemperature: 370 });
  });

  it("passes updated and closed callbacks on the request itself", async () => {
    const peer = mockPeer("peer1");
    await start([peer], { plug1: { id: "peer1", endpoint: 1 } });
    await until(() => peer.attempts === 1);
    assert.equal(typeof peer.requests[0].updated, "function");
    assert.equal(typeof peer.requests[0].closed, "function");
  });

  it("skips peers not in devices", async () => {
    const orphan = mockPeer("orphan");
    const peer = mockPeer("peer1");
    await start([orphan, peer], { plug1: { id: "peer1", endpoint: 1 } });
    await until(() => peer.attempts === 1);
    assert.equal(orphan.attempts, 0);
  });

  it("does not let a hanging peer hold back the peers after it", async () => {
    const updates = [];
    const dead = mockPeer("peer1", [ON], ["hang"]);
    const live = mockPeer("peer2");
    await start([dead, live], {
      gone: { id: "peer1", endpoint: 1 },
      plug0: { id: "peer2", endpoint: 1 },
    }, { onUpdate: (thing) => updates.push(thing) });
    await until(() => updates.includes("plug0"), 20);
  });

  it("abandons an attempt after attemptTimeout and retries", async () => {
    const peer = mockPeer("peer1", [ON], ["hang", "ok"]);
    const cache = new Map();
    await start([peer], { plug1: { id: "peer1", endpoint: 1 } }, { cache });
    await until(() => cache.get("plug1")?.on === true);
    assert.equal(peer.attempts, 2);
  });

  it("retries a failing peer with growing delays", async () => {
    const peer = mockPeer("peer1", [ON], ["fail", "fail", "fail", "ok"]);
    const cache = new Map();
    const began = Date.now();
    await start([peer], { plug1: { id: "peer1", endpoint: 1 } }, { cache });
    await until(() => cache.get("plug1")?.on === true);
    assert.equal(peer.attempts, 4);
    assert.ok(Date.now() - began >= 5 + 10 + 20, "waited 5, 10, then 20 ms");
  });

  it("resubscribes after a subscription closes", async () => {
    const peer = mockPeer("peer1");
    await start([peer], { plug1: { id: "peer1", endpoint: 1 } });
    await until(() => peer.attempts === 1);
    peer.lose();
    await until(() => peer.attempts === 2);
  });

  it("stop aborts in-flight attempts and ends retries", async () => {
    const peer = mockPeer("peer1", [ON], ["hang"]);
    const subs = await start([peer], { plug1: { id: "peer1", endpoint: 1 } }, {
      retry: { ...FAST, attemptTimeout: 10_000 },
    });
    await until(() => peer.attempts === 1);
    subs.stop();
    assert.equal(peer.contexts[0].abort.aborted, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(peer.attempts, 1);
  });

  it("retryNow cuts a backoff wait short", async () => {
    const peer = mockPeer("peer1", [ON], ["fail", "ok"]);
    const cache = new Map();
    const subs = await start([peer], { plug1: { id: "peer1", endpoint: 1 } }, {
      cache, retry: { ...FAST, initialDelay: 10_000 },
    });
    await until(() => peer.attempts === 1);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(subs.retryNow("peer1"), true);
    await until(() => cache.get("plug1")?.on === true, 100);
    assert.equal(peer.attempts, 2);
  });

  it("retryNow leaves a subscribed or unknown peer alone", async () => {
    const peer = mockPeer("peer1");
    const subs = await start([peer], { plug1: { id: "peer1", endpoint: 1 } });
    await until(() => peer.attempts === 1);
    assert.equal(subs.retryNow("peer1"), false);
    assert.equal(subs.retryNow("nobody"), false);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(peer.attempts, 1);
  });

  it("reports under the name nameOf resolves at report time", async () => {
    const updates = [];
    await start([mockPeer("peer1")], { plug1: { id: "peer1", endpoint: 1 } }, {
      onUpdate: (thing) => updates.push(thing),
      nameOf: (peerId) => (peerId === "peer1" ? "kitchen" : undefined),
    });
    await until(() => updates.length === 1);
    assert.deepEqual(updates, ["kitchen"]);
  });

  it("drops reports for a peer nameOf no longer knows", async () => {
    const peer = mockPeer("peer1");
    const updates = [];
    await start([peer], { plug1: { id: "peer1", endpoint: 1 } }, {
      onUpdate: (thing) => updates.push(thing), nameOf: () => undefined,
    });
    await until(() => peer.attempts === 1);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(updates, []);
  });

  it("falls back to the boot name when nameOf throws", async () => {
    const updates = [];
    await start([mockPeer("peer1")], { plug1: { id: "peer1", endpoint: 1 } }, {
      onUpdate: (thing) => updates.push(thing),
      nameOf: () => { throw new Error("corrupt registry"); },
    });
    await until(() => updates.length === 1);
    assert.deepEqual(updates, ["plug1"]);
  });
});

describe("nextDelay", () => {
  it("doubles up to the cap", () => {
    const retry = { initialDelay: 15, maxDelay: 50, jitter: 0 };
    assert.equal(nextDelay(15, retry), 30);
    assert.equal(nextDelay(30, retry), 50);
    assert.equal(nextDelay(50, retry), 50);
  });
});
