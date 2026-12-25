import http from "http";
import { EventEmitter } from "events";
import { loadDevices, saveDevices, loadLocation, saveLocation, deviceType } from "./store.js";
import { toggle, remove } from "./commands.js";
import { setProperty, PropertyError, UnreachableError } from "./properties.js";
import { TuyaNoSecret, TuyaUnreachable } from "./tuya.js";
import { uiPageHtml } from "./ui-page.js";
import { validateSchedule } from "./scheduler.js";
import { sunTime } from "./sun.js";

function thingNotFound() {
  return { status: 404, body: { error: "not_found", message: "Thing not found" } };
}

function validLocation(loc) {
  return Number.isFinite(loc?.lat) && Math.abs(loc.lat) <= 90
    && Number.isFinite(loc.lon) && Math.abs(loc.lon) <= 180
    && (loc.label === undefined || typeof loc.label === "string");
}

// Host-local "HH:MM", the same clock schedule entries use.
function sunClock(event, location) {
  const time = location && sunTime(event, new Date(), location);
  if (!time) return null;
  return [time.getHours(), time.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
}

function unreachable(err) {
  return err instanceof TuyaNoSecret
    || err instanceof TuyaUnreachable
    || err instanceof UnreachableError;
}

export function createService({ port = 3000, controller = null, name, links = [], heartbeatMs = 60000 } = {}) {
  const startTime = Date.now();
  // State cache: thingId -> { prop: value, ... }
  const cache = new Map();
  // thingId -> last command time; the Tuya poll skips recently commanded things.
  const lastCommand = new Map();
  const events = new EventEmitter();
  const sseClients = new Set();

  function heartbeat() {
    broadcast("heartbeat", { heartbeat: Date.now() });
  }

  const heartbeatTimer = setInterval(heartbeat, heartbeatMs);
  heartbeatTimer.unref?.();

  function broadcast(name, event) {
    events.emit(name, event);
    for (const res of sseClients) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  }

  // Centralized cache update — always emits events
  function updateCache(thingId, prop, value) {
    const props = cache.get(thingId) ?? {};
    props[prop] = value;
    cache.set(thingId, props);
    broadcast("propertyChange", { thing: thingId, property: prop, value });
  }

  function moveKey(map, from, to) {
    if (map.has(from)) {
      map.set(to, map.get(from));
      map.delete(from);
    }
  }

  async function writeProperty(id, prop, value) {
    const entry = loadDevices()[id];
    if (!entry) throw new Error(`Thing not found: ${id}`);
    if (controller || entry.driver === "tuya") {
      return (await setProperty(controller, entry, prop, value)) ?? value;
    }
    return value;
  }

  // Lets server.js retry a Matter subscription now instead of after backoff.
  function interact(id) {
    events.emit("interact", { thing: id });
  }

  async function applyProperty(id, prop, value) {
    interact(id);
    const written = await writeProperty(id, prop, value);
    updateCache(id, prop, written);
    lastCommand.set(id, Date.now());
    return written;
  }

  const routes = [
    ["GET", "/", () => ({ status: 200, html: uiPageHtml({ name, links }) })],

    ["GET", "/info", () => ({
      status: 200,
      body: {
        name: "bit-o-matter",
        service: name,
        links,
        version: "0.1.0",
        things: Object.keys(loadDevices()).length,
        uptime: Math.floor((Date.now() - startTime) / 1000),
      },
    })],

    ["GET", "/settings", () => {
      const location = loadLocation();
      return {
        status: 200,
        body: { location, sun: { sunrise: sunClock("sunrise", location), sunset: sunClock("sunset", location) } },
      };
    }],

    ["PUT", "/settings", (_params, body) => {
      const location = body?.location;
      if (location !== null && !validLocation(location)) {
        return { status: 400, body: { error: "invalid_input", message: "location must be null or {lat, lon, label}, with lat -90 to 90 and lon -180 to 180" } };
      }
      saveLocation(location && { lat: location.lat, lon: location.lon, label: location.label ?? "" });
      return { status: 204 };
    }],

    ["GET", "/things", () => ({
      status: 200,
      body: Object.entries(loadDevices()).map(([name, info]) => ({
        id: name,
        type: deviceType(info),
        properties: cache.get(name) ?? {},
        hidden: info.hidden === true,
      })),
    })],

    ["PUT", "/things", (_params, body) => {
      const devices = loadDevices();
      const order = body?.order;
      if (!Array.isArray(order) || new Set(order).size !== order.length
        || !order.every((id) => typeof id === "string" && Object.hasOwn(devices, id))) {
        return { status: 400, body: { error: "invalid_input", message: "order must be a list of distinct thing names" } };
      }
      const names = new Set([...order, ...Object.keys(devices)]);
      saveDevices(Object.fromEntries([...names].map((id) => [id, devices[id]])));
      return { status: 204 };
    }],

    ["GET", "/things/:id", ({ id }) => {
      const devices = loadDevices();
      const entry = devices[id];
      if (!entry) return thingNotFound();
      return {
        status: 200,
        body: {
          id,
          type: deviceType(entry),
          properties: cache.get(id) ?? {},
          actions: ["toggle"],
          hidden: entry.hidden === true,
          schedule: entry.schedule ?? [],
        },
      };
    }],

    ["GET", "/things/:id/properties", ({ id }) => {
      const devices = loadDevices();
      if (!devices[id]) return thingNotFound();
      return { status: 200, body: cache.get(id) ?? {} };
    }],

    ["GET", "/things/:id/properties/:prop", ({ id, prop }) => {
      const devices = loadDevices();
      if (!devices[id]) return thingNotFound();
      const props = cache.get(id);
      if (!props || !(prop in props)) {
        return { status: 404, body: { error: "not_found", message: "Property not found" } };
      }
      return { status: 200, body: { value: props[prop] } };
    }],

    ["PUT", "/things/:id/properties/:prop", async ({ id, prop }, body) => {
      const devices = loadDevices();
      if (!devices[id]) return thingNotFound();
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { status: 400, body: { error: "invalid_input", message: "Expected JSON object" } };
      }
      if (!("value" in body)) {
        return { status: 400, body: { error: "invalid_input", message: "Missing 'value' field" } };
      }
      try {
        await applyProperty(id, prop, body.value);
      } catch (err) {
        if (err instanceof PropertyError) {
          return { status: err.statusCode, body: { error: "invalid_state", message: err.message } };
        }
        throw err;
      }
      return { status: 204 };
    }],

    ["PUT", "/things/:id/properties", async ({ id }, body) => {
      const devices = loadDevices();
      if (!devices[id]) return thingNotFound();
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { status: 400, body: { error: "invalid_input", message: "Expected JSON object" } };
      }
      const written = {};
      interact(id);
      for (const [prop, value] of Object.entries(body)) {
        try {
          written[prop] = await writeProperty(id, prop, value);
        } catch (err) {
          if (err instanceof PropertyError) {
            return { status: err.statusCode, body: { error: "invalid_state", message: err.message } };
          }
          throw err;
        }
      }
      for (const [prop, value] of Object.entries(body)) {
        updateCache(id, prop, written[prop] ?? value);
      }
      lastCommand.set(id, Date.now());
      return { status: 204 };
    }],

    ["PUT", "/things/:id/name", ({ id }, body) => {
      const devices = loadDevices();
      if (!devices[id]) return thingNotFound();
      const name = typeof body?.value === "string" ? body.value.trim() : "";
      if (!name) {
        return { status: 400, body: { error: "invalid_input", message: "value must be a non-empty string" } };
      }
      if (name === id) return { status: 204 };
      if (devices[name]) {
        return { status: 409, body: { error: "conflict", message: `Thing '${name}' already exists` } };
      }
      const renamed = Object.fromEntries(
        Object.entries(devices).map(([key, entry]) => [key === id ? name : key, entry]),
      );
      saveDevices(renamed);
      moveKey(cache, id, name);
      moveKey(lastCommand, id, name);
      broadcast("rename", { thing: id, renamed: name });
      return { status: 204 };
    }],

    ["PUT", "/things/:id/settings", async ({ id }, body) => {
      const devices = loadDevices();
      const entry = devices[id];
      if (!entry) return thingNotFound();
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { status: 400, body: { error: "invalid_input", message: "Expected JSON object" } };
      }
      const hasHidden = "hidden" in body;
      const hasSchedule = "schedule" in body;
      if (!hasHidden && !hasSchedule) return { status: 204 };
      if (hasHidden && typeof body.hidden !== "boolean") {
        return { status: 400, body: { error: "invalid_input", message: "hidden must be a boolean" } };
      }
      let schedule;
      if (hasSchedule) {
        try {
          schedule = validateSchedule(body.schedule);
        } catch (err) {
          return { status: 400, body: { error: "invalid_input", message: err.message } };
        }
      }
      if (hasHidden) entry.hidden = body.hidden;
      if (hasSchedule) entry.schedule = schedule;
      saveDevices(devices);
      return { status: 204 };
    }],

    ["POST", "/things/:id/actions/:action", async ({ id, action }) => {
      const devices = loadDevices();
      const entry = devices[id];
      if (!entry) return thingNotFound();
      if (action !== "toggle") {
        return { status: 404, body: { error: "not_found", message: "Action not found" } };
      }
      if (!controller && entry.driver !== "tuya") {
        return { status: 500, body: { error: "internal", message: "No controller available" } };
      }
      const on = cache.get(id)?.on;
      interact(id);
      await toggle(controller, id, !on);
      updateCache(id, "on", !on);
      lastCommand.set(id, Date.now());
      return { status: 204 };
    }],

    ["POST", "/things", async (_params, body) => {
      if (!body || !body.id || !body.pairingCode) {
        return { status: 400, body: { error: "invalid_input", message: "Missing 'id' and/or 'pairingCode'" } };
      }
      const devices = loadDevices();
      if (devices[body.id]) {
        return { status: 409, body: { error: "conflict", message: `Thing '${body.id}' already exists` } };
      }
      if (!controller) {
        return { status: 500, body: { error: "internal", message: "No controller available" } };
      }
      const { pair } = await import("./commands.js");
      await pair(controller, body.id, body.pairingCode);
      const updated = loadDevices();
      const entry = updated[body.id];
      return {
        status: 201,
        body: {
          id: body.id,
          type: entry ? deviceType(entry) : "unknown",
        },
      };
    }],

    ["DELETE", "/things/:id", async ({ id }) => {
      const devices = loadDevices();
      const entry = devices[id];
      if (!entry) return thingNotFound();
      if (!controller && entry.driver !== "tuya") {
        return { status: 500, body: { error: "internal", message: "No controller available" } };
      }
      await remove(controller, id);
      cache.delete(id);
      lastCommand.delete(id);
      return { status: 204 };
    }],
  ];

  // Compile route patterns into regexes
  const compiled = routes.map(([method, pattern, handler]) => {
    const paramNames = [];
    const re = new RegExp(
      "^" + pattern.replace(/:(\w+)/g, (_, name) => {
        paramNames.push(name);
        return "([^/]+)";
      }) + "$"
    );
    return { method, re, paramNames, handler };
  });

  function match(method, url) {
    const path = url.split("?")[0].replace(/\/+$/, "") || "/";
    for (const route of compiled) {
      if (route.method !== method) continue;
      const m = path.match(route.re);
      if (!m) continue;
      const params = {};
      route.paramNames.forEach((name, i) => { params[name] = decodeURIComponent(m[i + 1]); });
      return { handler: route.handler, params };
    }
    return null;
  }

  const server = http.createServer(async (req, res) => {
    // SSE endpoint — long-lived connection
    const path = req.url.split("?")[0].replace(/\/+$/, "") || "/";
    if (req.method === "GET" && path === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      });
      res.write(":\n\n"); // SSE comment as keepalive
      sseClients.add(res);
      res.write(`data: ${JSON.stringify({ heartbeat: Date.now() })}\n\n`);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    const route = match(req.method, req.url);
    if (!route) {
      json(res, 404, { error: "not_found", message: "Not found" });
      return;
    }
    try {
      const body = await readBody(req);
      const result = await route.handler(route.params, body);
      if (result.status === 204) {
        res.writeHead(204).end();
      } else if (result.html !== undefined) {
        res.writeHead(result.status, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": Buffer.byteLength(result.html),
        });
        res.end(result.html);
      } else {
        json(res, result.status, result.body);
      }
    } catch (err) {
      if (err instanceof SyntaxError) {
        json(res, 400, { error: "invalid_input", message: err.message });
      } else if (unreachable(err)) {
        json(res, 503, { error: "unreachable", message: err.message });
      } else {
        json(res, 500, { error: "internal", message: err.message });
      }
    }
  });

  return {
    server,
    cache,
    lastCommand,
    events,
    updateCache,
    applyProperty,
    writeProperty,
    listen: (p) => new Promise((resolve) => {
      server.listen(p ?? port, () => resolve(server));
    }),
    close: () => new Promise((resolve) => {
      clearInterval(heartbeatTimer);
      for (const res of sseClients) res.end();
      sseClients.clear();
      server.close(resolve);
    }),
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      if (!raw) return resolve(undefined);
      try { resolve(JSON.parse(raw)); }
      catch { reject(new SyntaxError("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}
