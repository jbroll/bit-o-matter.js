# Backlog

## Web interface for the service

The service (`server.js`, `lib/service.js`) is JSON and SSE only. The only HTML page is the CLI pairing scanner (`lib/scan-page.js`, served by `lib/qr-server.js` on `127.0.0.1:8787` during `bit pair`).

Open decisions:

- Who uses it, and from where. That answer decides exposure. The service today has no authentication and binds all interfaces, which suits a trusted LAN and nothing wider.
- Which device operations it exposes beyond the current `on`, `brightness`, and `toggle`.
- Plain static HTML/CSS/JS served by `lib/service.js`, following the no-build-step convention in `lib/scan-page.js`, or a separate page structure.

## Additional device actions and writable properties

Today the service writes `on` and `brightness` for Matter and `on` for Tuya gangs. `POST /things/:id/actions/:action` accepts `toggle` only. ColorControl properties (`hue`, `saturation`, `colorX`, `colorY`, `colorTemperature`) are read-only: they arrive through `ATTR_MAP` in `lib/subscriptions.js` and have no writer in `lib/properties.js`.

A new writable property needs entries in both maps, per `SERVICE.md`, "Adding Property Support". Which properties and actions matter depends on the devices actually paired; endpoint 1 is hardcoded at pair time, so multi-endpoint devices need endpoint discovery before their extra endpoints can be addressed.

## Scheduler for actions

No scheduler exists, and no state file records one. The natural home is the service process: it already holds the persistent controller, the state cache, and the Tuya poll, and pays the ~2s matter.js import once at boot. A scheduler must run its actions through the same cache and `lastCommand` path as API writes, so the 2s Tuya-poll suppression applies, and its timer must stop before the controller closes on shutdown. Persistence would follow the `lib/store.js` pattern: a JSON file under `~/.matter-cli/`, re-read on each tick.

Open decisions:

- Schedule shape: one-shot times, daily times, intervals, or a cron-like form.
- What an action is: a property write, the `toggle` action, or a named sequence.
- Behaviour when the service is down at the scheduled moment, and when a device is unreachable.
