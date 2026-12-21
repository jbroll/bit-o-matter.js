# Bit-o-Matter Service

A persistent REST server for Matter and Tuya device control. Unlike the CLI (which creates an ephemeral controller per invocation), the service maintains a long-lived controller with subscription-based state caching.

## Quick Start

```bash
npm start                         # listen on port 3000
PORT=8080 npm start               # custom port
bit-server                        # if installed globally via npm link
```

The service shares storage with the CLI (`~/.matter-cli/`). Matter devices paired, removed, or renamed via the CLI are available to the service after a restart, because Matter subscriptions are built once at boot from the registry snapshot. Tuya registry entries are re-read on every request and poll cycle, so gangs need no restart.

The service has no authentication and binds all interfaces (`server.listen(port)` with no host). Anyone who can reach TCP port 3000 can pair and remove devices and change state. Run it on a trusted LAN only. It serves JSON and SSE only. The browser QR scanner belongs to the CLI (`lib/qr-server.js`, `127.0.0.1:8787`, alive only during `bit pair`), not to this service.

## Architecture

```
┌──────────────────────────────────────────────────────┐
│  server.js                                           │
│  ┌─────────────┐  ┌──────────────┐  ┌────────────┐  │
│  │ controller.js│  │ service.js   │  │subscriptions│  │
│  │ (persistent  │──│ (HTTP routes,│──│.js (Matter  │  │
│  │  controller) │  │  state cache)│  │ attr subs)  │  │
│  └─────────────┘  └──────────────┘  └────────────┘  │
│                          │                           │
│                   ┌──────────────┐                   │
│                   │ properties.js│                   │
│                   │ (prop→Matter │                   │
│                   │  command map)│                   │
│                   └──────────────┘                   │
└──────────────────────────────────────────────────────┘
```

### Modules

| Module | Purpose |
|--------|---------|
| `server.js` | Entry point. Creates the persistent controller (BLE off), starts subscriptions in the background, takes one Tuya poll, then listens. Handles shutdown. |
| `lib/controller.js` | Lazy matter.js loader and controller factory, shared with the CLI. |
| `lib/service.js` | HTTP routing, request handling, state cache, SSE event streaming. |
| `lib/subscriptions.js` | Subscribes to paired devices via Matter protocol. Maps cluster attributes to friendly property names. |
| `lib/properties.js` | Maps property writes to Matter commands (e.g., `on` → OnOff cluster, `brightness` → LevelControl) and to Tuya DP writes. |
| `lib/tuya.js` | Tuya LAN driver: protocol 3.4/3.5 framing, status query, DP set, `secret.env` parsing. |
| `lib/tuya-poll.js` | Polls Tuya gangs and feeds changes through the same cache and SSE path. |
| `lib/commands.js` | Shared with CLI: `pair`, `toggle`, `remove`. Accepts controller as argument. |
| `lib/store.js` | Shared with CLI: device and WiFi persistence. |

### State Cache

On startup, the service subscribes to all paired Matter devices in the background (`subscribeAll(...)` is detached, so an offline peer retrying a sustained subscription never blocks boot, the first Tuya poll, or `listen()`). Matter attribute changes then flow into an in-memory cache:

1. Device reports attribute change via Matter subscription
2. `subscriptions.js` maps the cluster/attribute to a friendly property name
3. Cache is updated via `updateCache()`, which also:
   - Emits a `propertyChange` event on the EventEmitter
   - Pushes an SSE event to all connected `/events` clients

Property reads (`GET /things/:id/properties`) return instantly from this cache.

### Tuya Gangs

Tuya entries carry `{driver: "tuya", deviceId, ip, version, dp}` and are polled every 5 seconds instead of subscribed. A poll that sees a different `on` value updates the cache and pushes an SSE event, so a wall or app change appears the same way a Matter report does. The poll skips a gang for 2 seconds after a command so a stale read cannot overwrite a fresh write.

Gangs expose `on` only: any other property name reads as `404` and writes as `409`. Reads come from the cache without dialing out: an unreachable switch keeps answering `200` with the last polled value, which may be stale, and a gang that has never polled has an empty cache (`{}` from the collection read, `404` for a named one). Only writes, the toggle action, and the background poll reach the switch over LAN, and writes answer `503 unreachable` on a LAN timeout or a missing `secret.env` block, leaving the cache unchanged.

## API Reference

All responses are JSON. Errors use a uniform shape: `{"error": "code", "message": "description"}`. Codes: `not_found` (404), `invalid_input` (400), `invalid_state` (409, read-only or unknown property), `conflict` (409, duplicate name on pair), `unreachable` (503), `internal` (500).

### System

#### `GET /`

Service info.

```json
{"name": "bit-o-matter", "version": "0.1.0", "things": 3, "uptime": 3600}
```

### Things

#### `GET /things`

List all paired devices and registered gangs. Tuya gangs report type `on/off switch`.

```json
[{"id": "plug1", "type": "on/off plug"}, {"id": "lamp1", "type": "dimmable light"}]
```

#### `GET /things/:id`

Get a device with its current properties and available actions.

```json
{
  "id": "plug1",
  "type": "on/off plug",
  "properties": {"on": true},
  "actions": ["toggle"]
}
```

#### `POST /things`

Pair a new Matter device. `pairingCode` is the 11-digit manual pairing code from the device label (dashes optional), decoded with `ManualPairingCodeCodec`. Commissioning is synchronous with a 120-second timeout. The Wi-Fi network comes from `wifi.json` when exactly one network is saved; with several saved networks, and when the CLI alone could pass explicit credentials, this route has no way to say which SSID to use. Passing an explicit passcode plus discriminator is a CLI-only form.

```bash
curl -X POST localhost:3000/things -d '{"id": "plug4", "pairingCode": "0387-951-7925"}'
```

Returns `201 Created`:

```json
{"id": "plug4", "type": "on/off plug"}
```

| Status | Meaning |
|--------|---------|
| 201 | Paired successfully |
| 400 | Missing `id` or `pairingCode` |
| 409 | Device name already exists |
| 500 | Commissioning failed, or no controller available |

#### `DELETE /things/:id`

Decommission and remove a Matter device. A Tuya gang is unregistered only; the switch keeps running.

```bash
curl -X DELETE localhost:3000/things/plug4
```

Returns `204 No Content`. Falls back to force-delete if the device is unreachable.

### Properties

#### `GET /things/:id/properties`

All cached properties.

```json
{"on": true, "brightness": 75}
```

#### `GET /things/:id/properties/:prop`

Single property value.

```json
{"value": true}
```

#### `PUT /things/:id/properties/:prop`

Set a single property. Sends the corresponding Matter command to the device.

```bash
curl -X PUT localhost:3000/things/lamp1/properties/brightness -d '{"value": 50}'
```

Returns `204 No Content`.

| Status | Meaning |
|--------|---------|
| 204 | Set successfully |
| 400 | Missing `value` field |
| 404 | Unknown thing |
| 409 | Read-only or unknown property |
| 503 | Device unreachable: no Matter peer in controller storage, or Tuya LAN timeout / no secret for it |

#### `PUT /things/:id/properties`

Set multiple properties in one request.

```bash
curl -X PUT localhost:3000/things/lamp1/properties -d '{"on": true, "brightness": 80}'
```

Returns `204 No Content`. Fails on first read-only property encountered.

### Actions

#### `POST /things/:id/actions/:action`

Invoke an action. Currently supports `toggle`.

```bash
curl -X POST localhost:3000/things/plug1/actions/toggle
```

Returns `204 No Content`. Toggle reads the current `on` state from cache and sends the opposite command. A thing whose `on` has never been reported reads as off, so toggle turns it on. Any other action name answers `404`.

| Status | Meaning |
|--------|---------|
| 204 | Toggled successfully |
| 404 | Unknown thing, or unknown action |
| 503 | Device unreachable (same cases as property writes) |

### Events (SSE)

#### `GET /events`

Server-Sent Events stream of property changes. Connect with `EventSource` or `curl`:

```bash
curl localhost:3000/events
```

Each event is a JSON object:

```
data: {"thing": "plug1", "property": "on", "value": true}

data: {"thing": "lamp1", "property": "brightness", "value": 80}
```

JavaScript client:

```javascript
const events = new EventSource("http://localhost:3000/events");
events.onmessage = (e) => {
  const { thing, property, value } = JSON.parse(e.data);
  console.log(`${thing}.${property} = ${value}`);
};
```

## Supported Properties

Properties are mapped from Matter cluster attributes:

| Property | Matter Cluster | Attribute | Writable |
|----------|---------------|-----------|----------|
| `on` | OnOff (6) | onOff | Yes |
| `brightness` | LevelControl (8) | currentLevel | Yes (0-100, scaled to 0-254) |
| `hue` | ColorControl (768) | currentHue | Read-only* |
| `saturation` | ColorControl (768) | currentSaturation | Read-only* |
| `colorX` | ColorControl (768) | currentX | Read-only* |
| `colorY` | ColorControl (768) | currentY | Read-only* |
| `colorTemperature` | ColorControl (768) | colorTemperatureMireds | Read-only* |

*ColorControl write support can be added by extending the `WRITERS` map in `lib/properties.js`.

## Adding Property Support

To support a new property:

1. **Reading**: Add the cluster/attribute mapping to `ATTR_MAP` in `lib/subscriptions.js`:

```javascript
[clusterId, new Map([[attributeId, "propertyName"]])]
```

2. **Writing**: Add a handler to `WRITERS` in `lib/properties.js`:

```javascript
async propertyName(value) {
  const { MyCluster } = await import("@matter/main/clusters/my-cluster");
  return {
    cluster: MyCluster.Cluster,
    command: "commandName",
    fields: { /* command fields */ },
  };
}
```

## Shared Storage

The service and CLI share `~/.matter-cli/`:

| Path | Owner | Purpose |
|------|-------|---------|
| `node0/` | matter.js | Fabric credentials, node state, cached attributes |
| `devices.json` | CLI + service | Name → `{id, endpoint}` mapping (Matter) or `{driver, deviceId, ip, version, dp}` (Tuya) |
| `wifi.json` | CLI | Saved WiFi credentials for pairing |

Tuya local keys never enter this directory. They live in a `secret.env` outside the checkout, pointed at by `TUYA_SECRETS` (`chmod 600`); without the variable the driver falls back to `secret.env` in the repo root.

The service uses the same `devices.json` as the CLI. Restart the service after pairing a Matter device through either interface, or after removing or renaming one through the CLI, so its subscriptions are built from the current registry. A device paired through `POST /things` exists in the registry at once but reports no cached properties until that restart. Tuya gangs need no restart at any point.

## Shutdown

The service handles `SIGINT` and `SIGTERM` gracefully:

1. Stops the Tuya poll timer
2. Closes all SSE connections and stops the HTTP server
3. Closes the Matter controller (persists state to disk)
