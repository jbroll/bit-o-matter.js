# Bit-o-Matter Service

A persistent REST server for Matter and Tuya device control. Unlike the CLI (which creates an ephemeral controller per invocation), the service maintains a long-lived controller with subscription-based state caching.

## Quick Start

```bash
npm start                         # listen on port 3000
PORT=8080 npm start               # custom port
bit-server                        # if installed globally via npm link
```

`SERVICE_NAME` sets the name shown as the page heading and browser tab title (default: the hostname). `SERVICE_LINKS` puts links to other services in the page header, as comma-separated `name=url` pairs. Use addresses the browser can reach. An invalid entry stops the service at startup.

```bash
SERVICE_NAME=Home SERVICE_LINKS="Cottage=http://10.0.0.4:3000,Shop=http://10.0.0.5:3000" npm start
```

The service shares storage with the CLI (`~/.matter-cli/`). A Matter device paired through either interface reports state only after a restart, because Matter subscriptions are built once at boot. Each report looks up the peer's current name in the registry, so a rename or removal through either interface needs no restart. Tuya registry entries are re-read on every request and poll cycle, so gangs need no restart.

The service has no authentication and binds all interfaces (`server.listen(port)` with no host). Anyone who can reach TCP port 3000 can pair and remove devices and change state. Run it on a trusted LAN only. It serves a single web page at `GET /` plus JSON and SSE. The browser QR scanner belongs to the CLI (`lib/qr-server.js`, `127.0.0.1:8787`, alive only during `bit pair`), not to this service.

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
| `server.js` | Entry point. Creates the persistent controller (BLE off), starts one Matter subscribe loop per peer, takes one Tuya poll, starts the scheduler, then listens. Handles shutdown. |
| `lib/controller.js` | Lazy matter.js loader and controller factory, shared with the CLI. |
| `lib/service.js` | HTTP routing, request handling, state cache, SSE event streaming, shared property-write path. |
| `lib/ui-page.js` | Self-contained web UI page (`uiPageHtml()`): device list, on/off control, hidden-device eyeball, settings dialogue, device dialogue, schedule editor. |
| `lib/scheduler.js` | Schedule validation and the 15-second tick that fires due daily/weekly entries through the service write path. |
| `lib/sun.js` | `sunTime()`: sunrise or sunset for a date and location, from the NOAA solar equations. |
| `lib/subscriptions.js` | Keeps a subscription open to each paired Matter device, retrying with backoff. Maps cluster attributes to friendly property names. |
| `lib/properties.js` | Maps property writes to Matter commands (e.g., `on` → OnOff cluster, `brightness` → LevelControl) and to Tuya DP writes. |
| `lib/tuya.js` | Tuya LAN driver: protocol 3.4/3.5 framing, status query, DP set, `secret.env` parsing. |
| `lib/tuya-poll.js` | Polls Tuya gangs and feeds changes through the same cache and SSE path. |
| `lib/tuya-discovery.js` | Listens on UDP 6667 for Tuya announcements and updates changed addresses in the registry. |
| `lib/commands.js` | Shared with CLI: `pair`, `toggle`, `remove`. Accepts controller as argument. |
| `lib/store.js` | Shared with CLI: device and WiFi persistence. |

### State Cache

On startup, `subscribeAll()` starts one subscribe loop per registered Matter peer and returns at once. The loops are independent, so an unplugged device never delays another device, boot, the first Tuya poll, or `listen()`. Each attempt is abandoned after 60 seconds without an answer. After a failed attempt the loop waits 15 seconds, doubling after each further failure up to 1 hour, with ±25% jitter so peers do not retry in step. A successful subscription resets the delay, and a subscription that later closes (device unplugged, Wi-Fi drop) goes back into the loop. Each failure is logged with the next retry delay, so a registry full of out-of-service devices settles to about one attempt per device per hour. A write to a device through the service (property `PUT`, batch `PUT`, the toggle action, or a scheduled entry) cuts that device's wait short: the service emits an `interact` event, and if the device's loop is waiting out a delay it attempts at once and its delay resets to 15 seconds. A device that is subscribed or mid-attempt is left alone.

matter.js adds data-version filters to each subscribe request, so a device leaves clusters it has not changed since the controller last stored them out of its initial report. After each successful subscribe the service therefore seeds the cache from the controller's stored state for the device's endpoint (`on`, `brightness`, and the color properties), through the same path as a report.

Matter attribute changes then flow into an in-memory cache:

1. Device reports attribute change via Matter subscription
2. `subscriptions.js` maps the cluster/attribute to a friendly property name
3. Cache is updated via `updateCache()`, which also:
   - Emits a `propertyChange` event on the EventEmitter
   - Pushes an SSE event to all connected `/events` clients

Property reads (`GET /things/:id/properties`) return instantly from this cache.

### Tuya Gangs

Tuya entries carry `{driver: "tuya", deviceId, ip, version, dp}` and are polled every 5 seconds instead of subscribed. A poll that sees a different `on` value updates the cache and pushes an SSE event, so a wall or app change appears the same way a Matter report does. The poll skips a gang for 2 seconds after a command so a stale read cannot overwrite a fresh write.

Gangs expose `on` only: any other property name reads as `404` and writes as `409`. Reads come from the cache without dialing out: an unreachable switch keeps answering `200` with the last polled value, which may be stale, and a gang that has never polled has an empty cache (`{}` from the collection read, `404` for a named one). Only writes, the toggle action, and the background poll reach the switch over LAN, and writes answer `503 unreachable` on a LAN timeout or a missing `secret.env` block, leaving the cache unchanged.

### Scheduler

`lib/scheduler.js` runs in the service process, started beside the Tuya poll and stopped first during shutdown. Every 15 seconds it re-reads the registry and fires each due entry: a daily entry fires when its `HH:MM` equals the current local time, and a weekly entry fires when both its `HH:MM` and weekday match. Entries are evaluated in registry order, and each fires at most once per occurrence: repeated ticks within the same minute do not re-fire, while the next day (daily) or next week (weekly) fires again.

An entry whose `time` is `sunrise` or `sunset` fires at that day's event for the stored location (see `PUT /settings`), shifted by its `offsetMinutes`. The time is recalculated for each date, and the location is re-read every tick. The entry does not fire while no location is set, or on a day when the sun does not rise or set there.

An entry may carry `jitterMinutes` (integer minutes, 0-120). For such an entry the fired second is rolled in whole seconds within ±that range of its time, including any sun offset, derived deterministically per occurrence so ticks and restarts agree on the same second. The entry is due for 60 seconds from the rolled second. Rolls may cross midnight, with the nominal day governing the weekday match and the occurrence.

Firing goes through the same `applyProperty` path as `PUT /things/:id/properties/:prop`: it sets `on` through `setProperty`, updates the cache and SSE, and records `lastCommand` so the 2-second Tuya-poll suppression applies as for an API write. Hidden devices fire normally; hiding is a display setting only. A tick with no due entries does nothing. An entry whose device is unreachable logs an error, leaves the cache unchanged, and does not stop other due entries in the same tick. A schedule that arrives in an invalid shape (hand-edited registry) is ignored, and a missed time is skipped: booting later does not catch up. There is no schedule state file.

## API Reference

All responses are JSON except the HTML page at `GET /`. Errors use a uniform shape: `{"error": "code", "message": "description"}`. Codes: `not_found` (404), `invalid_input` (400), `invalid_state` (409, read-only or unknown property), `conflict` (409, duplicate name on pair or rename), `unreachable` (503), `internal` (500).

### System

#### `GET /`

The web UI page (`Content-Type: text/html`), headed by the service name with links to the services in `SERVICE_LINKS`. It lists the registry devices, each with one power button that shows the cached `on` state (`on`, `off`, or `unknown` when nothing has been reported) and sends the opposite value when pressed. It subscribes to `/events` for live updates. An `unknown` device turns on when pressed.

Drag the handle at the left of a row to move it, or focus the handle and press the up or down arrow key. The order is stored on the service, so every browser shows it after a reload. Hidden devices keep their places while they are not shown.

An eyeball button at the top right toggles whether hidden devices are shown. The filter is page state only: a reload starts with hidden devices hidden, and hiding affects display only, not scheduling.

Clicking a device row opens a dialogue with its type, a name field with a Rename button, cached properties as read-only text, the same power button, a hidden toggle, and the device's schedule list with add, edit, and remove controls. Times are listed in the browser's locale format, such as `10:58 PM`. A schedule entry has a daily or weekly repeat, a `HH:MM` time or a sunrise or sunset with an offset in minutes, an `on` or `off` action, and optional `jitterMinutes`. Sun entries show today's time before the random part, such as `Daily sunset −20m (4:12 PM) ±10m — on`. **Edit** loads an entry into the form, where **Save** replaces it in place and **Cancel** leaves it unchanged. Turning on `hidden` while hidden devices are not shown closes the dialogue and removes the row.

The gear button opens Settings. **Theme** is System (follow the device's light or dark setting), Light, or Dark, and is remembered per browser. Settings also holds the location for sunrise and sunset. Search by US zip code or by town and pick a match, or type a latitude and longitude. The browser sends the search text to OpenStreetMap's Nominatim when Search is pressed, and the page contacts no other outside service. Sunrise and Sunset are disabled in the schedule form until a location is set.

#### `GET /settings`

The stored location and today's sun times as host-local `HH:MM`. `location` is `null` when none is set. `sunrise` and `sunset` are `null` without a location or when the sun does not rise or set there today.

```json
{"location": {"lat": 40.75, "lon": -73.99, "label": "New York"}, "sun": {"sunrise": "07:17", "sunset": "16:33"}}
```

#### `PUT /settings`

Set the location with `{"location": {"lat": 40.75, "lon": -73.99, "label": "New York"}}`, or clear it with `{"location": null}`. `label` is optional. Returns `204 No Content`, or `400 invalid_input` for a missing or non-numeric coordinate, `lat` outside ±90, `lon` outside ±180, or a non-string `label`. It takes effect without a restart.

#### `GET /info`

Service info. `service` is `SERVICE_NAME` or the hostname, and `links` is the parsed `SERVICE_LINKS`.

```json
{"name": "bit-o-matter", "service": "Home", "links": [{"name": "Cottage", "url": "http://10.0.0.4:3000/"}], "version": "0.1.0", "things": 3, "uptime": 3600}
```

### Things

#### `GET /things`

List all paired devices and registered gangs. Tuya gangs report type `on/off switch`. Each thing carries its cached `properties` (`{}` when nothing has been reported) and `hidden` (boolean, default `false`). `schedule` is not included. The list is in registry order.

```json
[
  {"id": "plug1", "type": "on/off plug", "properties": {"on": true}, "hidden": false},
  {"id": "lamp1", "type": "dimmable light", "properties": {}, "hidden": true}
]
```

#### `PUT /things`

Reorder the list with `{"order": ["plug2", "plug1"]}`. This rewrites the key order of `devices.json`; devices left out of `order` follow at the end. Returns `204 No Content`, or `400 invalid_input` when `order` is not a list of distinct thing names. JavaScript sorts digits-only names such as `12` ahead of all others, so those cannot be moved.

#### `GET /things/:id`

Get a device with its current properties, available actions, hidden flag, and schedule.

```json
{
  "id": "plug1",
  "type": "on/off plug",
  "properties": {"on": true},
  "actions": ["toggle"],
  "hidden": false,
  "schedule": [{"repeat": "daily", "time": "07:30", "action": "on", "jitterMinutes": 15}]
}
```

An entry with neither registry field reads as `hidden: false` and `schedule: []`.

#### `PUT /things/:id/name`

Rename a device. The body is `{"value": "<new name>"}`; the name is trimmed and must be non-empty.

```bash
curl -X PUT localhost:3000/things/plug1/name -d '{"value": "kitchen"}'
```

Returns `204 No Content`. The registry key changes in place, so the entry keeps its position, `hidden`, and `schedule`. The cached properties and Tuya-poll suppression move to the new name, and an SSE event `{"thing": "<old>", "renamed": "<new>"}` tells open pages to reload. The same name answers `204` without writing, a name already in use answers `409 conflict`, and an empty or non-string value answers `400 invalid_input`.

#### `PUT /things/:id/settings`

Set a device's `hidden` flag and/or schedule. Each field present in the body replaces the stored value; absent fields are unchanged. A body with neither field answers `204` without writing.

```bash
curl -X PUT localhost:3000/things/plug1/settings -d '{"hidden": true}'
curl -X PUT localhost:3000/things/plug1/settings -d '{"schedule": [{"repeat": "weekly", "day": "mon", "time": "07:30", "action": "on"}]}'
```

Returns `204 No Content`. The fields are stored on the registry entry in `devices.json`; `rename` carries them with the device and `remove` deletes them with the entry.

Schedule entries:

- Daily: `{repeat: "daily", time: "HH:MM", action: "on" | "off"}`, no `day` field. Fires every day at `time`.
- Weekly: `{repeat: "weekly", day: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", time: "HH:MM", action: "on" | "off"}`. Fires on that weekday at `time`.
- `time` is 24-hour, zero-padded, `00:00` to `23:59`, in the listener host's local time. It may instead be `"sunrise"` or `"sunset"`, with optional `offsetMinutes` (integer, -180 to 180, negative for before). These are accepted without a location but do not fire until one is set.
- `jitterMinutes` is optional (integer, 0-120).
- No two entries in one device's schedule may share the same `(repeat, day, time, offsetMinutes)` key, with `day` absent for daily entries.

| Status | Meaning |
|--------|---------|
| 204 | Settings stored (or no fields present, nothing written) |
| 400 | Body is not an object, `hidden` is not a boolean, `schedule` is not an array, or an entry fails validation (unknown `repeat`, weekly missing/invalid `day`, daily carrying `day`, non-padded or out-of-range `time`, `offsetMinutes` out of range or on a clock time, `action` other than `on`/`off`, duplicate `(repeat, day, time, offsetMinutes)` keys). Nothing is written. |
| 404 | Unknown thing |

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

data: {"heartbeat": 1735689600000}
```

The service sends a heartbeat event at once on connect and then every 60 seconds, so a page with no device changes still sees traffic. The web UI shows the time of the last heartbeat beside the service name, rounded to the nearest minute: green while it is under five minutes old, red once it is older.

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
| `devices.json` | CLI + service | Name → `{id, endpoint}` mapping (Matter) or `{driver, deviceId, ip, version, dp}` (Tuya), each optionally with `hidden` and `schedule` |
| `settings.json` | service | Location for sunrise and sunset schedules |
| `wifi.json` | CLI | Saved WiFi credentials for pairing |

Tuya local keys never enter this directory. They live in a `secret.env` outside the checkout, pointed at by `TUYA_SECRETS` (`chmod 600`); without the variable the driver falls back to `secret.env` in the repo root.

The service uses the same `devices.json` as the CLI. Restart the service after pairing a Matter device through either interface, so it subscribes to the new peer. A device paired through `POST /things` exists in the registry at once but reports no cached properties until that restart. A rename needs no restart: Matter reports look up the peer's current name in the registry. After a CLI rename the cache under the new name stays empty until the device next reports a change, because only the service's own rename route moves the cache. Tuya gangs need no restart at any point.

## Shutdown

The service handles `SIGINT` and `SIGTERM` gracefully:

1. Stops the scheduler
2. Stops the Tuya poll timer
3. Stops the Matter subscribe loops, aborting attempts in flight
4. Closes all SSE connections and stops the HTTP server
5. Closes the Matter controller (persists state to disk)
