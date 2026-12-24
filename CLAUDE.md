# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Bit O Matter is a minimal, scriptable controller for Matter devices and Tuya Wi-Fi relay gangs on Linux. It has two entry points sharing one registry and one Matter identity under `~/.matter-cli/`:

- `bit` (`bit-o-matter.js`): CLI. Creates an ephemeral Matter controller per invocation. Tuya gangs need no controller and are driven straight over the LAN.
- `bit-server` (`server.js`, `npm start`): persistent REST service. Holds one long-lived Matter controller (BLE off), subscribes to Matter devices, polls Tuya gangs every 5 seconds, and serves cached state over HTTP with an SSE stream. See `SERVICE.md` for the API.

There is no build step, bundler, framework, or linter. Dependencies install with `npm install`. Tests run with `npm test` (`node --test test/*.test.js`, Node's built-in runner; 17 test files). A postinstall script (`postinstall.cjs`) patches matter.js for BLE scan compatibility and WiFi scan tolerance.

## Running the CLI

```bash
bit wifi <ssid> <password>              # save Wi-Fi credentials
bit wifi                                # list saved networks
bit pair                                # scan QR code via browser
bit pair <name>                         # scan QR, pre-fill device name
bit pair <name> <manual-code>           # 11-digit code from label
bit pair <name> <passcode> <disc>       # explicit pairing, Wi-Fi from wifi.json
bit pair <name> <passcode> <disc> <ssid> <passwd>   # explicit pairing with Wi-Fi
bit on <name>
bit off <name>
bit list
bit rename <old> <new>
bit remove <name>
bit scan                                # BLE diagnostic scan
```

## Running the service

```bash
npm start                               # listen on PORT (default 3000)
PORT=8080 npm start
bit-server                              # npm-linked bin for server.js
```

`curl localhost:3000/things`, `curl localhost:3000/events` (SSE), `curl -X PUT localhost:3000/things/<name>/properties/on -d '{"value":true}'`.

The service has no authentication and binds all interfaces (`server.listen(port)` with no host). Treat it as trusted-LAN only. It serves a web UI at `GET /` plus JSON and SSE at the documented routes. The browser QR scanner used by `bit pair` (`lib/qr-server.js`) is separate and CLI-only.

## Module layout

- `bit-o-matter.js` — CLI entry point (`bit`): arg parsing, usage, controller lifecycle. `controllerFor(name)` returns `null` for Tuya entries.
- `server.js` — Service entry point (`bit-server`): `ensureDirs()` → persistent `getController()` (BLE off) → `createService()` → `subscribeAll()` (returns at once with `{stop, retryNow}`) → one `pollTuyaOnce()` → 5s Tuya poll → Tuya discovery → 15s scheduler → `listen()`. Shutdown on SIGINT/SIGTERM: stop scheduler → stop poll → stop discovery → stop subscriptions → close SSE/HTTP → close controller. The scheduler stops first because its stop function does not await an in-flight tick.
- `lib/service.js` — `createService({port, controller, name, links})`: hand-rolled `http` router, in-memory state cache, `lastCommand` map (2s Tuya-poll suppression after a write), SSE at `/events`, `interact` event on every device write, settings route. Returns `{server, cache, lastCommand, events, updateCache, applyProperty, writeProperty, listen, close}`.
- `lib/ui-page.js` — `uiPageHtml({name, links})`: self-contained web UI page (service name and cross-links from `SERVICE_NAME`/`SERVICE_LINKS`, parsed by `parseLinks()`, device rows with on/off, hidden-device eyeball, device dialogue, schedule editor), inline CSS/JS with no external assets.
- `lib/scheduler.js` — `validateSchedule()` and `startScheduler()`: validates daily/weekly entries (`time` may be `sunrise`/`sunset` with optional `offsetMinutes`, ±180; optional `jitterMinutes`, 0-120, rolled deterministically per occurrence), ticks every 15s against the re-read registry, fires due entries through `svc.applyProperty`, and skips missed times.
- `lib/sun.js` — `sunTime(event, day, {lat, lon})`: sunrise or sunset of `day`'s local date, `null` when there is none.
- `lib/properties.js` — `setProperty(controller, entry, prop, value)`. `WRITERS` map for Matter (`on`, `brightness`); Tuya entries accept `on` only. Throws `PropertyError` (409) and `UnreachableError` (503 at the HTTP layer).
- `lib/subscriptions.js` — `subscribeAll(controller, {devices, cache, onUpdate, nameOf, retry})` resolves to `{stop, retryNow}`. `retryNow(peerId)` wakes a peer in backoff and resets its delay; `server.js` calls it on the service's `interact` event (emitted by `applyProperty`, batch PUT, and toggle). One independent loop per peer: plain (non-sustained) subscribe with a 60s attempt abort, backoff 15s doubling to 1h with ±25% jitter, resubscribe when `request.closed` fires. matter.js's `Subscribe()` builder drops `sustain`, `update`, and `closed`, so `updated`/`closed` are set on the built request. `ATTR_MAP` maps OnOff (6), LevelControl (8), and ColorControl (768) attributes to property names. Color properties are read-only today.
- `lib/tuya.js` — Tuya LAN driver: protocol 3.4/3.5, `secret.env` parsing, `resolveTuya`, status/set. Errors: `TuyaNoSecret`, `TuyaUnreachable` (both 503).
- `lib/tuya-poll.js` — `pollTuyaOnce()` and `startTuyaPoll()` (5s interval, `timer.unref()`). Groups gangs by `deviceId`, skips a gang for 2s after a command, updates cache/SSE only when `on` changes.
- `lib/tuya-discovery.js` — `startTuyaDiscovery()`: listens on UDP 6667 for Tuya broadcasts and writes the sender's address and announced version to every registry entry with that `deviceId`. Unknown devices are ignored.
- `lib/store.js` — Device/WiFi persistence, `deviceType()` lookup (reads matter.js node storage; ~45 device-type codes mapped). `setBaseDir()`/`getBaseDir()` exist for tests.
- `lib/controller.js` — Lazy matter.js loader (`matter()` caches `@matter/main` + `Invoke` + `OnOff`), `getController({ble})` factory. Sets `path.root` to the store base dir, `ble.enable` false by default, BLE guard wrapper when `ble: true`.
- `lib/commands.js` — Shared logic: `pair`, `toggle`, `list`, `rename`, `remove`, `bleScan`. Accepts a controller argument; Tuya paths ignore it.
- `lib/bt-guard.js` — `withBtGuard(fn)`: snapshots `btmgmt info` and restores `connectable` with `sudo btmgmt connectable on` in a `finally`. Used by `getController({ble:true})` and `bleScan()`.
- `lib/qr-server.js` — CLI-only pairing server: binds `127.0.0.1:8787`, serves the scan page, resolves the `scanQrCode()` promise on POST `/pair`, closes after pairing. Not part of the service.
- `lib/scan-page.js` — `scanPageHtml(defaultName)`: self-contained pairing page (camera QR scan via jsqr, Wi-Fi dropdown from `/wifi`, paste-QR fallback).

## Storage layout under `~/.matter-cli/`

- `node0/` — Matter.js-managed fabric and node credentials for the controller node. Losing this requires re-pairing all devices.
- `devices.json` — Friendly name → device entry. Matter: `{id, endpoint}`, where `id` is the local `ClientNode.id` (e.g. `"peer6"`) and `pair` writes `endpoint: 1`. Tuya: `{driver: "tuya", deviceId, ip, version, dp}`, one entry per gang (DP 1-4). An absent `driver` means Matter. Either may carry optional `hidden` (boolean) and `schedule` (array of daily/weekly entries).
- `settings.json` — `{location: {lat, lon, label} | null}` for sunrise/sunset schedules. Written by the service's `PUT /settings`, re-read every scheduler tick. Missing or unreadable means no location.
- `wifi.json` — Saved Wi-Fi credentials (owner-readable only, `0o600`).

Tuya local keys never enter this directory. They live in `secret.env` outside the checkout, pointed at by `TUYA_SECRETS` (`0600`); without the variable the driver falls back to `secret.env` in the repo root. Registry `ip`/`version` win over `secret.env`; the key always comes from `secret.env`.

The CLI and service share this storage. The service re-reads `devices.json` on every request, every Tuya poll, and every scheduler tick, so Tuya registry edits, `hidden`, and `schedule` take effect without a restart. Matter subscriptions are built once at boot from the registry snapshot, so a newly paired Matter device (paired through either interface) reports no cached properties until the service restarts. Each Matter report resolves the peer's current name through `nameOf` (registry lookup in `server.js`), so a rename or remove needs no restart. A CLI rename leaves the new name's cache empty until the next report. Schedules live on registry entries; there is no separate scheduler state file.

## API patterns (matter.js 0.17.x alpha)

The node-based API, not the legacy `CommissioningController` API.

- **Lazy loading**: `@matter/main` imports only when a command needs the controller. CLI `list`/`wifi`/`rename` never import it. The service imports it once at boot.
- **BLE isolation**: `network: { ble: false }` prevents the Bleno peripheral from registering (avoids "Outbound connections not supported on peripheral interfaces"); `controller: { ble: true }` enables Noble central for commissioning. The service always runs with BLE off; only CLI `pair`/`scan` use BLE.
- **Storage path**: `Environment.default.vars.set("path.root", BASE_DIR)` before creating any nodes.
- **Controller**: A `ServerNode` with `ControllerBehavior`. Fresh per CLI invocation; one persistent instance in the service.
- **Pairing**: `controller.peers.commission({passcode, discriminator, timeout: Seconds(120), wifiNetwork, regulatoryCountryCode: "US"})`. The 11-digit manual code is decoded with `ManualPairingCodeCodec`. Orphaned peers (not in `devices.json`) are deleted before commissioning.
- **Controlling**: `peer.interaction.invoke(Invoke(Invoke.ConcreteCommandRequest({endpoint, cluster, command, fields})))`, drained to completion.
- **Service properties**: `PUT /things/:id/properties/:prop` with body `{"value": ...}`. Matter writers: `on` (OnOff) and `brightness` (LevelControl `moveToLevel`, 0-100 scaled by 2.54, no transition). Read-only from subscriptions: `hue`, `saturation`, `colorX`, `colorY`, `colorTemperature`. Tuya: `on` only, boolean coercion from `true/false/1/0/"true"/"false"`.
- **Service rename**: `PUT /things/:id/name` with `{"value": "<new>"}` rewrites the registry key in place, moves `cache` and `lastCommand` entries, and broadcasts SSE `{thing, renamed}`. `409 conflict` on a taken name.
- **Service location**: `GET /settings` returns the location and today's sun times as host-local `HH:MM`; `PUT /settings` sets or clears it. The page looks up zip codes and towns through Nominatim from the browser.
- **Service order**: `PUT /things` with `{"order": [names]}` rewrites the key order of `devices.json`, which is the display order; unlisted devices go last.
- **Service settings**: `PUT /things/:id/settings` writes `hidden` and/or `schedule` on the registry entry through `saveDevices()`; absent fields are unchanged, a body with neither writes nothing, and validation failures answer `400 invalid_input`.
- **Scheduler**: `lib/scheduler.js` ticks every 15s against the re-read registry and fires due daily/weekly entries (host local time, at most once per occurrence, no catch-up, hidden devices included; `jitterMinutes` rolls the fired second in whole seconds deterministically within ±minutes, due for 60 seconds from it, and rolls may cross midnight with the nominal day governing weekday and occurrence) through `svc.applyProperty`, so cache, SSE, and `lastCommand` updates match an API write.
- **Service actions**: `POST /things/:id/actions/:action` accepts `toggle` only. Toggle reads `on` from cache (unknown reads as off) and sends the opposite.
- **Service errors**: uniform `{"error", "message"}` bodies. Codes: `not_found` (404), `invalid_input` (400), `invalid_state` (409, read-only/unknown property), `conflict` (409, duplicate name on pair or rename), `unreachable` (503, missing Matter peer or Tuya LAN/secret failure), `internal` (500, e.g. no controller).
- **Shutdown**: CLI `await controller.close()` then exit. Service stops the scheduler, then the Tuya poll, then the subscribe loops, closes SSE/HTTP, then the controller.

## Postinstall patches (`postinstall.cjs`)

Three patches applied to `node_modules` after install:

1. **BLE scan filter** — Broadens noble scanning to all peripherals (not just Matter UUID filtered).
2. **BLE service data length** — Accepts Matter service data of any length, not just 8 bytes.
3. **WiFi scan tolerance** — Downgrades "device didn't see SSID" from error to warning.
4. **BLE connect retries** — Raises matter's per-candidate BLE connect attempts from 3 to 30. Espressif plugs drop early connection attempts; 3 tries often exhaust before one connects.

Each patch logs a warning if its regex doesn't match (upstream API change).

## Key Constraints

- **Hardcoded endpoint 1**: `pair` writes `endpoint: 1` and every Matter invoke/subscribe uses the registry endpoint. Multi-endpoint devices or devices with non-standard endpoints require auto-discovery (not implemented).
- **BLE adapter choice**: noble uses `hci0` unless `NOBLE_HCI_DEVICE_ID` is set. On `listener` the Pi 5 onboard controller drops every LE connection with `0x3E`, so pairing there uses the USB adapter on `hci1` (see `docs/deployment.md`).
- **Commissioning nodeId is a bigint**: `pair` passes `nodeId` as a bigint. matter.js CASE compares it with `!==` against the node id in the device's certificate, so a Number fails operational reconnection after Wi-Fi join.
- **BLE capabilities required**: Node binary needs `cap_net_raw+eip,cap_net_admin+eip` for BLE scanning (`sudo setcap 'cap_net_raw+eip cap_net_admin+eip' $(readlink -f $(which node))`).
- **~2s latency for CLI controller commands** on Pi: dominated by matter.js import time. `list`/`wifi`/`rename` are ~170ms, and Tuya `on`/`off` skip the controller entirely. The service pays the import once at boot.
- **Orphan cleanup**: `pair` automatically deletes orphaned peers (not in devices.json) before commissioning, and removes an existing entry for the same physical device. `remove` decommissions (Matter) then force-deletes on failure; for Tuya it unregisters only.
- **Read-only color**: ColorControl attributes flow into the cache via `ATTR_MAP` but have no `WRITERS` entry. Writes answer 409. Adding one means extending both maps (see `SERVICE.md`, "Adding Property Support").
- **Tuya reads are cache-only**: `GET` never dials the switch. An unreachable gang keeps answering 200 with the last polled value; a gang that has never polled answers `{}` for the collection and 404 for a named property. The service corrects a changed `ip`/`version` from the switch's own broadcast; the CLI only reads the registry.
- **No service auth**: the HTTP service binds all interfaces with no credentials. Keep it on a trusted LAN.
- **Deployment**: Host-specific layout for `listener` (checkout, service unit, device registry, update procedure) lives in `docs/deployment.md`.
- **BLE adapter side effects**: Route BLE work through `lib/bt-guard.js` (`withBtGuard` in `getController({ ble: true })` and in `bleScan()`). Noble's raw HCI access drops existing Bluetooth links and can clear `connectable` (page scan) without telling BlueZ; the guard snapshots `btmgmt info` beforehand and restores `connectable` with `sudo btmgmt connectable on` in a `finally`. It restores only `connectable`, and runs unguarded if `btmgmt` cannot be read. If a BR/EDR HID device stays wedged afterward, re-enable `connectable` and disconnect/reconnect it with `bluetoothctl`.
