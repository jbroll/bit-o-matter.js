import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createService } from "../lib/service.js";
import { setBaseDir, ensureDirs, saveDevices, loadDevices } from "../lib/store.js";
import fs from "fs";
import path from "path";
import os from "os";

let tmpDir, svc;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "svc-test-"));
  setBaseDir(tmpDir);
  ensureDirs();
  svc = createService({ port: 0 });
});

afterEach(async () => {
  await svc.close();
  fs.rmSync(tmpDir, { recursive: true });
});

async function request(server, path, { method = "GET", body } = {}) {
  const addr = server.address();
  const opts = { method };
  if (body !== undefined) {
    opts.headers = { "Content-Type": "application/json" };
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, opts);
  if (res.status === 204) return { status: 204, body: null };
  return { status: res.status, body: await res.json() };
}

describe("GET /info", () => {
  it("returns service info", async () => {
    const server = await svc.listen();
    const { status, body } = await request(server, "/info");
    assert.equal(status, 200);
    assert.equal(body.name, "bit-o-matter");
    assert.equal(body.version, "0.1.0");
    assert.equal(typeof body.things, "number");
    assert.equal(typeof body.uptime, "number");
  });

  it("reports the service name and links, and shows them on the page", async () => {
    const links = [{ name: "Cottage", url: "http://10.0.0.4:3000/" }];
    const named = createService({ port: 0, name: "Home", links });
    const server = await named.listen();
    try {
      const { body } = await request(server, "/info");
      assert.equal(body.service, "Home");
      assert.deepEqual(body.links, links);
      const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
      assert.match(html, /<h1>Home<\/h1>/);
      assert.match(html, />Cottage<\/a>/);
    } finally {
      await named.close();
    }
  });

  it("reports correct thing count", async () => {
    saveDevices({ a: { id: "peer1", endpoint: 1 }, b: { id: "peer2", endpoint: 1 } });
    const server = await svc.listen();
    const { body } = await request(server, "/info");
    assert.equal(body.things, 2);
  });
});

describe("GET /", () => {
  it("returns the web UI page", async () => {
    const server = await svc.listen();
    const addr = server.address();
    const res = await fetch(`http://127.0.0.1:${addr.port}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const html = await res.text();
    assert.ok(html.includes('id="show-hidden"'));
  });
});

describe("GET /things", () => {
  it("returns empty array when no devices", async () => {
    const server = await svc.listen();
    const { status, body } = await request(server, "/things");
    assert.equal(status, 200);
    assert.deepEqual(body, []);
  });

  it("returns device list with types", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things");
    assert.equal(status, 200);
    assert.equal(body.length, 1);
    assert.equal(body[0].id, "plug1");
    assert.equal(typeof body[0].type, "string");
  });

  it("includes cached properties and hidden flag, without schedule", async () => {
    saveDevices({
      hiddenPlug: { id: "peer1", endpoint: 1, hidden: true },
      plain: { id: "peer2", endpoint: 1 },
      live: { id: "peer3", endpoint: 1 },
    });
    svc.updateCache("live", "on", true);
    const server = await svc.listen();
    const { status, body } = await request(server, "/things");
    assert.equal(status, 200);
    const byId = Object.fromEntries(body.map((thing) => [thing.id, thing]));
    assert.deepEqual(byId.hiddenPlug.properties, {});
    assert.equal(byId.hiddenPlug.hidden, true);
    assert.deepEqual(byId.plain.properties, {});
    assert.equal(byId.plain.hidden, false);
    assert.deepEqual(byId.live.properties, { on: true });
    assert.equal(byId.live.hidden, false);
    for (const thing of body) assert.equal("schedule" in thing, false);
  });
});

describe("GET /things/:id", () => {
  it("returns thing detail", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/plug1");
    assert.equal(status, 200);
    assert.equal(body.id, "plug1");
    assert.equal(typeof body.type, "string");
    assert.ok("properties" in body);
    assert.ok(Array.isArray(body.actions));
  });

  it("returns 404 for unknown thing", async () => {
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/nope");
    assert.equal(status, 404);
    assert.equal(body.error, "not_found");
  });

  it("defaults hidden to false and schedule to an empty array", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/plug1");
    assert.equal(status, 200);
    assert.equal(body.hidden, false);
    assert.deepEqual(body.schedule, []);
  });

  it("returns stored hidden and schedule", async () => {
    const schedule = [
      { repeat: "daily", time: "07:30", action: "on" },
      { repeat: "weekly", day: "mon", time: "08:00", action: "off" },
    ];
    saveDevices({ plug1: { id: "peer1", endpoint: 1, hidden: true, schedule } });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/plug1");
    assert.equal(status, 200);
    assert.equal(body.hidden, true);
    assert.deepEqual(body.schedule, schedule);
  });
});

describe("PUT /things/:id/name", () => {
  it("renames the registry entry and carries cache and lastCommand", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1, hidden: true } });
    svc.cache.set("plug1", { on: true });
    svc.lastCommand.set("plug1", 123);
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/name", {
      method: "PUT", body: { value: "kitchen" },
    });
    assert.equal(status, 204);
    assert.deepEqual(loadDevices(), { kitchen: { id: "peer1", endpoint: 1, hidden: true } });
    assert.deepEqual(svc.cache.get("kitchen"), { on: true });
    assert.equal(svc.cache.has("plug1"), false);
    assert.equal(svc.lastCommand.get("kitchen"), 123);
    assert.equal(svc.lastCommand.has("plug1"), false);
  });

  it("trims the new name", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    await request(server, "/things/plug1/name", { method: "PUT", body: { value: "  kitchen " } });
    assert.deepEqual(Object.keys(loadDevices()), ["kitchen"]);
  });

  it("emits a rename event", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const seen = [];
    svc.events.on("rename", (e) => seen.push(e));
    const server = await svc.listen();
    await request(server, "/things/plug1/name", { method: "PUT", body: { value: "kitchen" } });
    assert.deepEqual(seen, [{ thing: "plug1", renamed: "kitchen" }]);
  });

  it("answers 204 and writes nothing when the name is unchanged", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const before = fs.readFileSync(path.join(tmpDir, "devices.json"), "utf8");
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/name", {
      method: "PUT", body: { value: "plug1" },
    });
    assert.equal(status, 204);
    assert.equal(fs.readFileSync(path.join(tmpDir, "devices.json"), "utf8"), before);
  });

  it("returns 404 for an unknown thing", async () => {
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/nope/name", {
      method: "PUT", body: { value: "kitchen" },
    });
    assert.equal(status, 404);
    assert.equal(body.error, "not_found");
  });

  it("returns 409 conflict when the new name is taken", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 }, plug2: { id: "peer2", endpoint: 1 } });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/plug1/name", {
      method: "PUT", body: { value: "plug2" },
    });
    assert.equal(status, 409);
    assert.equal(body.error, "conflict");
    assert.deepEqual(Object.keys(loadDevices()).sort(), ["plug1", "plug2"]);
  });

  for (const value of [undefined, "", "   ", 5, null]) {
    it(`rejects value ${JSON.stringify(value)} with 400`, async () => {
      saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
      const server = await svc.listen();
      const { status, body } = await request(server, "/things/plug1/name", {
        method: "PUT", body: value === undefined ? {} : { value },
      });
      assert.equal(status, 400);
      assert.equal(body.error, "invalid_input");
      assert.deepEqual(Object.keys(loadDevices()), ["plug1"]);
    });
  }
});

describe("PUT /things/:id/settings", () => {
  it("stores hidden", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/settings", {
      method: "PUT", body: { hidden: true },
    });
    assert.equal(status, 204);
    assert.equal(loadDevices().plug1.hidden, true);
    const { body } = await request(server, "/things/plug1");
    assert.equal(body.hidden, true);
    assert.deepEqual(body.schedule, []);
  });

  it("stores schedule", async () => {
    const schedule = [
      { repeat: "daily", time: "07:30", action: "on" },
      { repeat: "weekly", day: "mon", time: "08:00", action: "off" },
    ];
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/settings", {
      method: "PUT", body: { schedule },
    });
    assert.equal(status, 204);
    assert.deepEqual(loadDevices().plug1.schedule, schedule);
    const { body } = await request(server, "/things/plug1");
    assert.deepEqual(body.schedule, schedule);
  });

  it("partial hidden body leaves stored schedule intact", async () => {
    const schedule = [{ repeat: "daily", time: "07:30", action: "on" }];
    saveDevices({ plug1: { id: "peer1", endpoint: 1, schedule } });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/settings", {
      method: "PUT", body: { hidden: true },
    });
    assert.equal(status, 204);
    const stored = loadDevices().plug1;
    assert.equal(stored.hidden, true);
    assert.deepEqual(stored.schedule, schedule);
  });

  it("partial schedule body leaves stored hidden intact", async () => {
    const schedule = [{ repeat: "weekly", day: "sun", time: "09:15", action: "off" }];
    saveDevices({ plug1: { id: "peer1", endpoint: 1, hidden: true } });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/settings", {
      method: "PUT", body: { schedule },
    });
    assert.equal(status, 204);
    const stored = loadDevices().plug1;
    assert.equal(stored.hidden, true);
    assert.deepEqual(stored.schedule, schedule);
  });

  it("empty body answers 204 and writes nothing", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1, hidden: true } });
    const before = fs.readFileSync(path.join(tmpDir, "devices.json"), "utf8");
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/settings", {
      method: "PUT", body: {},
    });
    assert.equal(status, 204);
    assert.equal(fs.readFileSync(path.join(tmpDir, "devices.json"), "utf8"), before);
  });

  it("returns 404 for unknown thing", async () => {
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/nope/settings", {
      method: "PUT", body: { hidden: true },
    });
    assert.equal(status, 404);
    assert.equal(body.error, "not_found");
  });

  const invalid = [
    ["array body", []],
    ["null body", null],
    ["non-boolean hidden", { hidden: "yes", schedule: [] }],
    ["non-array schedule", { hidden: true, schedule: {} }],
    ["unknown repeat", { schedule: [{ repeat: "monthly", time: "07:30", action: "on" }] }],
    ["weekly missing day", { schedule: [{ repeat: "weekly", time: "07:30", action: "on" }] }],
    ["weekly invalid day", { schedule: [{ repeat: "weekly", day: "xyz", time: "07:30", action: "on" }] }],
    ["daily with day", { schedule: [{ repeat: "daily", day: "mon", time: "07:30", action: "on" }] }],
    ["non-padded time", { schedule: [{ repeat: "daily", time: "7:30", action: "on" }] }],
    ["out of range time", { schedule: [{ repeat: "daily", time: "24:00", action: "on" }] }],
    ["invalid minutes", { schedule: [{ repeat: "daily", time: "23:60", action: "on" }] }],
    ["invalid action", { schedule: [{ repeat: "daily", time: "07:30", action: "toggle" }] }],
    ["jitterMinutes 121", { schedule: [{ repeat: "daily", time: "07:30", action: "on", jitterMinutes: 121 }] }],
    ["duplicate daily entries", {
      schedule: [
        { repeat: "daily", time: "07:30", action: "on" },
        { repeat: "daily", time: "07:30", action: "off" },
      ],
    }],
    ["duplicate weekly entries", {
      schedule: [
        { repeat: "weekly", day: "mon", time: "07:30", action: "on" },
        { repeat: "weekly", day: "mon", time: "07:30", action: "off" },
      ],
    }],
  ];
  for (const [label, body] of invalid) {
    it(`rejects ${label} with 400 and writes nothing`, async () => {
      saveDevices({
        plug1: {
          id: "peer1",
          endpoint: 1,
          hidden: false,
          schedule: [{ repeat: "weekly", day: "tue", time: "06:00", action: "on" }],
        },
      });
      const before = fs.readFileSync(path.join(tmpDir, "devices.json"), "utf8");
      const server = await svc.listen();
      const { status, body: resBody } = await request(server, "/things/plug1/settings", {
        method: "PUT", body,
      });
      assert.equal(status, 400);
      assert.equal(resBody.error, "invalid_input");
      assert.equal(fs.readFileSync(path.join(tmpDir, "devices.json"), "utf8"), before);
    });
  }
});

describe("GET /things/:id/properties", () => {
  it("returns cached properties", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    svc.cache.set("plug1", { on: true });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/plug1/properties");
    assert.equal(status, 200);
    assert.deepEqual(body, { on: true });
  });

  it("returns empty object when no cached state", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/plug1/properties");
    assert.equal(status, 200);
    assert.deepEqual(body, {});
  });

  it("returns 404 for unknown thing", async () => {
    const server = await svc.listen();
    const { status } = await request(server, "/things/nope/properties");
    assert.equal(status, 404);
  });
});

describe("GET /things/:id/properties/:prop", () => {
  it("returns single property value", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    svc.cache.set("plug1", { on: true, brightness: 50 });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/plug1/properties/on");
    assert.equal(status, 200);
    assert.deepEqual(body, { value: true });
  });

  it("returns 404 for unknown property", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    svc.cache.set("plug1", { on: true });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/properties/nope");
    assert.equal(status, 404);
  });

  it("returns 404 for unknown thing", async () => {
    const server = await svc.listen();
    const { status } = await request(server, "/things/nope/properties/on");
    assert.equal(status, 404);
  });
});

describe("PUT /things/:id/properties/:prop", () => {
  it("sets a property", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(status, 204);
    // Verify cache was updated
    const { body } = await request(server, "/things/plug1/properties/on");
    assert.deepEqual(body, { value: true });
  });

  it("returns 400 without value field", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/properties/on", {
      method: "PUT", body: { wrong: true },
    });
    assert.equal(status, 400);
  });

  it("returns 404 for unknown thing", async () => {
    const server = await svc.listen();
    const { status } = await request(server, "/things/nope/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(status, 404);
  });
});

describe("PUT /things/:id/properties (batch)", () => {
  it("sets multiple properties", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/properties", {
      method: "PUT", body: { on: true, brightness: 50 },
    });
    assert.equal(status, 204);
    const { body } = await request(server, "/things/plug1/properties");
    assert.deepEqual(body, { on: true, brightness: 50 });
  });

  it("merges with existing properties", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    svc.cache.set("plug1", { on: false });
    const server = await svc.listen();
    await request(server, "/things/plug1/properties", {
      method: "PUT", body: { brightness: 75 },
    });
    const { body } = await request(server, "/things/plug1/properties");
    assert.deepEqual(body, { on: false, brightness: 75 });
  });

  it("returns 404 for unknown thing", async () => {
    const server = await svc.listen();
    const { status } = await request(server, "/things/nope/properties", {
      method: "PUT", body: { on: true },
    });
    assert.equal(status, 404);
  });
});

describe("POST /things (pair)", () => {
  it("returns 400 without required fields", async () => {
    const server = await svc.listen();
    const { status } = await request(server, "/things", { method: "POST", body: {} });
    assert.equal(status, 400);
  });

  it("returns 409 when thing already exists", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things", {
      method: "POST", body: { id: "plug1", pairingCode: "12345678" },
    });
    assert.equal(status, 409);
    assert.equal(body.error, "conflict");
  });

  it("returns 500 when no controller", async () => {
    const server = await svc.listen();
    const { status } = await request(server, "/things", {
      method: "POST", body: { id: "newplug", pairingCode: "12345678" },
    });
    assert.equal(status, 500);
  });
});

describe("POST /things/:id/actions/:action", () => {
  it("returns 404 for unknown thing", async () => {
    const server = await svc.listen();
    const { status } = await request(server, "/things/nope/actions/toggle", { method: "POST" });
    assert.equal(status, 404);
  });

  it("returns 404 for unknown action", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    svc.cache.set("plug1", { on: true });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/actions/explode", { method: "POST" });
    assert.equal(status, 404);
  });

  it("returns 500 when no controller", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    svc.cache.set("plug1", { on: false });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1/actions/toggle", { method: "POST" });
    assert.equal(status, 500);
  });
});

describe("DELETE /things/:id", () => {
  it("returns 404 for unknown thing", async () => {
    const server = await svc.listen();
    const { status } = await request(server, "/things/nope", { method: "DELETE" });
    assert.equal(status, 404);
  });

  it("returns 500 when no controller", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status } = await request(server, "/things/plug1", { method: "DELETE" });
    assert.equal(status, 500);
  });
});

describe("GET /events (SSE)", () => {
  it("streams property changes", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const addr = server.address();

    const res = await fetch(`http://127.0.0.1:${addr.port}/events`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/event-stream");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    // Read the initial SSE comment
    let { value } = await reader.read();
    let text = decoder.decode(value);
    assert.ok(text.includes(":"), "should start with SSE comment");

    // Trigger a cache update
    svc.updateCache("plug1", "on", true);

    // Read the event
    ({ value } = await reader.read());
    text = decoder.decode(value);
    assert.ok(text.startsWith("data: "), "should be SSE data line");
    const event = JSON.parse(text.replace("data: ", "").trim());
    assert.equal(event.thing, "plug1");
    assert.equal(event.property, "on");
    assert.equal(event.value, true);

    reader.cancel();
  });

  it("emits propertyChange event", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    await svc.listen();

    const received = [];
    svc.events.on("propertyChange", (e) => received.push(e));

    svc.updateCache("plug1", "on", false);
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], { thing: "plug1", property: "on", value: false });
  });

  it("sends a heartbeat immediately on connect", async () => {
    const server = await svc.listen();
    const addr = server.address();

    const res = await fetch(`http://127.0.0.1:${addr.port}/events`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 2000;
    let event = null;
    while (Date.now() < deadline && !event) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const lines = text.split("\n");
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try {
          const parsed = JSON.parse(line.slice(6));
          if (parsed && typeof parsed.heartbeat === "number") event = parsed;
        } catch { /* keep reading */ }
      }
    }
    reader.cancel();
    assert.ok(event, "should receive a heartbeat data event on connect");
  });

  it("pushes a periodic heartbeat", async () => {
    const fast = createService({ port: 0, heartbeatMs: 30 });
    const server = await fast.listen();
    try {
      const addr = server.address();
      const res = await fetch(`http://127.0.0.1:${addr.port}/events`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const seen = [];
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && seen.length < 2) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        const lines = text.split("\n");
        text = lines.pop();
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const parsed = JSON.parse(line.slice(6));
            if (parsed && typeof parsed.heartbeat === "number") seen.push(parsed);
          } catch { /* keep reading */ }
        }
      }
      reader.cancel();
      assert.ok(seen.length >= 2, `should push repeated heartbeats, got ${seen.length}`);
    } finally {
      await fast.close();
    }
  });
});

describe("invalid request bodies", () => {
  it("returns 400 invalid_input for invalid JSON", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const addr = server.address();
    const res = await fetch(`http://127.0.0.1:${addr.port}/things/plug1/properties/on`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: "{not valid json",
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "invalid_input");
  });

  it("returns 400 invalid_input for a non-object body", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    const server = await svc.listen();
    const { status, body } = await request(server, "/things/plug1/properties/on", {
      method: "PUT", body: 5,
    });
    assert.equal(status, 400);
    assert.equal(body.error, "invalid_input");
  });
});

describe("service with mock controller", () => {
  let ctrlSvc, ctrlTmpDir;

  beforeEach(() => {
    ctrlTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "svc-ctrl-test-"));
    setBaseDir(ctrlTmpDir);
    ensureDirs();
  });

  afterEach(async () => {
    if (ctrlSvc) await ctrlSvc.close();
    fs.rmSync(ctrlTmpDir, { recursive: true });
  });

  it("toggle action invokes command on controller", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    let invoked = false;
    const mockController = {
      peers: {
        get: (id) => id === "peer1" ? {
          interaction: {
            invoke() {
              invoked = true;
              return { async *[Symbol.asyncIterator]() {} };
            },
          },
        } : null,
      },
    };
    ctrlSvc = createService({ port: 0, controller: mockController });
    ctrlSvc.cache.set("plug1", { on: true });
    const server = await ctrlSvc.listen();
    const { status } = await request(server, "/things/plug1/actions/toggle", { method: "POST" });
    assert.equal(status, 204);
    assert.ok(invoked);
  });

  it("PUT returns 503 when the matter peer is missing", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    ctrlSvc = createService({ port: 0, controller: { peers: { get: () => null } } });
    const server = await ctrlSvc.listen();
    const { status, body } = await request(server, "/things/plug1/properties/on", {
      method: "PUT", body: { value: true },
    });
    assert.equal(status, 503);
    assert.equal(body.error, "unreachable");
  });

  it("emits interact on a property write, even when the peer is unreachable", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    ctrlSvc = createService({ port: 0, controller: { peers: { get: () => null } } });
    const seen = [];
    ctrlSvc.events.on("interact", (e) => seen.push(e));
    const server = await ctrlSvc.listen();
    await request(server, "/things/plug1/properties/on", { method: "PUT", body: { value: true } });
    await request(server, "/things/plug1/properties", { method: "PUT", body: { on: true } });
    await request(server, "/things/plug1/actions/toggle", { method: "POST" });
    assert.deepEqual(seen, [{ thing: "plug1" }, { thing: "plug1" }, { thing: "plug1" }]);
  });

  it("does not emit interact for an unknown thing", async () => {
    ctrlSvc = createService({ port: 0, controller: { peers: { get: () => null } } });
    const seen = [];
    ctrlSvc.events.on("interact", (e) => seen.push(e));
    const server = await ctrlSvc.listen();
    await request(server, "/things/nope/properties/on", { method: "PUT", body: { value: true } });
    assert.deepEqual(seen, []);
  });

  it("toggle returns 503 when the matter peer is missing", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    ctrlSvc = createService({ port: 0, controller: { peers: { get: () => null } } });
    ctrlSvc.cache.set("plug1", { on: false });
    const server = await ctrlSvc.listen();
    const { status, body } = await request(server, "/things/plug1/actions/toggle", { method: "POST" });
    assert.equal(status, 503);
    assert.equal(body.error, "unreachable");
  });

  it("delete removes device via controller", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    let decommissioned = false;
    const mockController = {
      peers: {
        get: (id) => id === "peer1" ? {
          decommission: async () => { decommissioned = true; },
          delete: async () => {},
        } : null,
      },
    };
    ctrlSvc = createService({ port: 0, controller: mockController });
    const server = await ctrlSvc.listen();
    const { status } = await request(server, "/things/plug1", { method: "DELETE" });
    assert.equal(status, 204);
    assert.ok(decommissioned);
    assert.equal(ctrlSvc.cache.has("plug1"), false);
  });

  it("applyProperty invokes the controller and updates cache and lastCommand", async () => {
    saveDevices({ plug1: { id: "peer1", endpoint: 1 } });
    let invokes = 0;
    let drained = 0;
    const mockController = {
      peers: {
        get: (id) => id === "peer1" ? {
          interaction: {
            invoke() {
              invokes++;
              return {
                async *[Symbol.asyncIterator]() {
                  try {
                    yield {};
                  } finally {
                    drained++;
                  }
                },
              };
            },
          },
        } : null,
      },
    };
    ctrlSvc = createService({ port: 0, controller: mockController });
    const written = await ctrlSvc.applyProperty("plug1", "on", true);
    assert.equal(written, true);
    assert.deepEqual(ctrlSvc.cache.get("plug1"), { on: true });
    assert.equal(typeof ctrlSvc.lastCommand.get("plug1"), "number");
    assert.equal(invokes, 1);
    assert.equal(drained, 1);
  });

  it("applyProperty throws on a missing peer and leaves state untouched", async () => {
    saveDevices({ plug1: { id: "missing", endpoint: 1 } });
    ctrlSvc = createService({ port: 0, controller: { peers: { get: () => null } } });
    ctrlSvc.cache.set("plug1", { on: false });
    await assert.rejects(() => ctrlSvc.applyProperty("plug1", "on", true), /Device not found/);
    assert.deepEqual(ctrlSvc.cache.get("plug1"), { on: false });
    assert.equal(ctrlSvc.lastCommand.has("plug1"), false);
  });

  it("applyProperty throws for an unknown thing", async () => {
    ctrlSvc = createService({ port: 0 });
    await assert.rejects(() => ctrlSvc.applyProperty("ghost", "on", true), /Thing not found: ghost/);
    assert.equal(ctrlSvc.lastCommand.has("ghost"), false);
  });
});

describe("unknown routes", () => {
  it("returns 404", async () => {
    const server = await svc.listen();
    const { status, body } = await request(server, "/nope");
    assert.equal(status, 404);
    assert.equal(body.error, "not_found");
  });
});
