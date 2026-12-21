# Web interface, hidden devices, and schedule

## Goal

Give the persistent service (`server.js`, `lib/service.js`) a single-user web interface for the devices already in the registry, plus a schedule per device, daily or weekly per entry. One person opens the page from a laptop or tablet on the LAN, or through a VPN that routes to the listener. The front page lists the visible devices with current state and a simple on/off control. An eyeball button in the top right of the header toggles whether hidden devices are shown. Clicking a device opens a dialogue with its current status, an on/off button, its hidden marking, and its schedule: a list of times with the action (`on` or `off`) to run at that time. The devices in use are switches, so `on`/`off` is the only action set in this design.

## Scope / Non-goals

In scope:

- One HTML page served by the service at `GET /`, built the way `lib/scan-page.js` is built: one self-contained string, inline CSS and JS, no build step, no new dependencies.
- Front page: one row or card per device showing name and current `on` state, with an explicit on/off button per device. A device with no reported state shows `unknown`.
- Eyeball button, top right of the header, toggling visibility of hidden devices on the page. It controls display only.
- Device dialogue opened from a row: current status (including any other cached properties as read-only text), an on/off button, a `hidden` toggle, and the device's schedule list with add/edit/remove.
- Hiding a device is set in its dialogue. Unhiding takes the documented path: show hidden devices with the eyeball, open the device, turn the mark off.
- Schedule entries per device with a daily/weekly choice: daily entries are `{repeat: "daily", time: "HH:MM", action: "on" | "off"}` and fire every day; weekly entries are `{repeat: "weekly", day: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", time: "HH:MM", action: ...}` and fire on that weekday. All times are the listener host's local time.
- A scheduler inside the service process that runs due entries through the same write path as the API, so cache updates, SSE events, and the 2s Tuya-poll suppression apply exactly as for an API write.
- API additions to read and write the new fields, and `GET /info` carrying what `GET /` returns today.

Non-goals:

- Authentication, accounts, or any change to binding. The service keeps no auth and binds all interfaces; LAN/VPN reachability is the trust boundary, as documented after the documentation update.
- One-off (single date) schedules, catch-up of missed times, retries, and notifications. Missed means skipped. Weekly means one weekday per entry; selecting several weekdays means several entries.
- Brightness or colour controls in the UI. Their values may appear as read-only status text in the dialogue because they are already in the cache.
- CLI commands for hidden devices or schedules.
- Scenes, groups, multi-user state, or pagination. The device count is small enough for one page.
- Endpoint discovery. Entries keep using the registry endpoint, which `pair` writes as 1.

## Data model

Registry entries in `~/.matter-cli/devices.json` gain two optional fields. An absent field means the default, so existing entries need no migration.

- `hidden`: boolean, default `false`. Meaningful for Matter and Tuya entries alike.
- `schedule`: array of entries, default `[]`. Every entry has `time` (string, 24-hour `HH:MM`, zero-padded, `00:00` to `23:59`), `action` (`"on"` or `"off"`), and `repeat`:
  - `repeat: "daily"`: no `day` field. Fires every day at `time`.
  - `repeat: "weekly"`: `day` is one of `"mon"`, `"tue"`, `"wed"`, `"thu"`, `"fri"`, `"sat"`, `"sun"`. Fires at `time` on that weekday (host local time).
  - No two entries in one device's schedule share the same `(repeat, day, time)` key, with `day` absent for daily entries. The same time on different weekdays, or daily and weekly, are distinct entries.

Placing both fields in the registry entry (rather than a side file) means `rename` carries them with the device, `remove` deletes them with the entry, and the service's existing re-read-per-request behaviour picks edits up without a restart. Tuya entries keep `{driver, deviceId, ip, version, dp}` and may carry the same two fields.

## Behavior contract

### Page at `GET /`

- `GET /` returns the HTML page (`Content-Type: text/html`), replacing the JSON service info that route returns today. That JSON moves, unchanged in shape, to `GET /info`.
- The page loads device data from `GET /things` and subscribes to `/events`. It renders one row per device: name, state from the cached `on` property (`on`, `off`, or `unknown` when `on` is absent), and an on/off button that sends the explicit opposite state through the existing property write (`PUT /things/:id/properties/on`). For an `unknown` device the button sends `on`, matching today's toggle semantics.
- Hidden devices are omitted from the page unless the eyeball is active. The eyeball is a header button at the top right, `aria-pressed` reflects the filter, and its label/title says whether hidden devices are shown. The filter is page state, not persisted; a reload starts with hidden devices hidden.
- Clicking a row (not its on/off button) opens the device dialogue. Clicking a hidden device's row is possible only while hidden devices are shown.
- SSE property changes update the row state, and the open dialogue's status, live.
- The layout is a single column that works at tablet width, with tap targets sized for touch. No framework, no external assets.

### Device dialogue

- Shows: device name, type, current cached properties as read-only text (at minimum `on`, plus `brightness` or colour values when present), and a live status line driven by SSE while open.
- On/off button: sends the explicit target state through the existing property write, as on the front page.
- Hidden toggle: writes the device's `hidden` field. Turning it on while hidden devices are not shown closes the dialogue and removes the device from the page.
- Schedule list: one row per entry showing its repeat pattern, time, and action (`Daily 07:30 — on`, `Mon 07:30 — on`), each removable. An add form takes the daily/weekly choice, a weekday selector shown only for weekly, a time, and an `on`/`off` choice. Editing an entry is remove-plus-add in this design; there is no separate edit mode.
- Adding an entry writes the device's whole schedule through the settings route below. The dialogue re-renders from the API response or a fresh `GET /things/:id`.

### Settings API

- `PUT /things/:id/settings` with a JSON body holding `hidden` and/or `schedule`. Each field present replaces the stored value; absent fields are unchanged. A body with neither field answers `204` and changes nothing (no write).
- `GET /things` gains `properties` (the cached property map, `{}` when nothing is reported) and `hidden` (boolean, default `false`) per thing. `schedule` is not included in the list.
- `GET /things/:id` gains `hidden` and `schedule`, defaulting to `false` and `[]`. Its `properties` and `actions: ["toggle"]` stay as they are.
- Writes persist through the existing `saveDevices()` path. No service restart is needed for either field: the list routes re-read the registry per request, and the scheduler re-reads it per tick.

### Scheduler

- Lives in a new module, `lib/scheduler.js`, started from `server.js` beside the Tuya poll, with a stop function called during shutdown before the HTTP server and controller close. The timer is unref'd, following `lib/tuya-poll.js`.
- Ticks on a short interval (15 seconds). On each tick it re-reads the registry and fires every daily entry whose `HH:MM` equals the current local time, and every weekly entry whose `HH:MM` and weekday both match, at most once per entry per occurrence: a tick that repeats inside the same minute does not re-fire, and the next occurrence (next day for daily, next week for weekly) fires again.
- Firing goes through the service's property-write path: set `on` to the entry's action through `setProperty`, then update the cache and `lastCommand` exactly as `PUT` does. The route handlers and the scheduler share one helper inside `createService()` for this, so the write path exists once.
- Entries on hidden devices fire normally. Hiding is a display setting only.
- A tick with no due entries does nothing. Entries are evaluated per device in registry order; a failure on one entry does not stop the others due in the same tick.

## Failure contract

- `PUT /things/:id/settings` validation: unknown thing → `404 not_found`. Non-object body, non-boolean `hidden`, non-array `schedule`, an entry with `repeat` other than `"daily"`/`"weekly"`, a weekly entry whose `day` is missing or not a weekday code, a daily entry carrying a `day`, a `time` that is not zero-padded `HH:MM` in `00:00`–`23:59`, an `action` other than `on`/`off`, or two entries sharing a `(repeat, day, time)` key → `400 invalid_input`. Failed validation writes nothing.
- A fired entry whose device is unreachable (missing Matter peer, Tuya LAN timeout, missing Tuya secret) behaves like a failed API write minus the response: the error is logged, the cache is left unchanged, other due entries still fire, and that entry is not retried until its next occurrence.
- A schedule entry that reaches the scheduler in an invalid shape (hand-edited registry) is ignored by the tick. Validation at the API boundary is the only writer of valid shapes.
- If the service is down at an entry's minute, the entry is skipped. Booting later does not catch up.
- If a device is removed from the registry, its schedule goes with the entry (registry placement, Data model). A tick that read the registry just before removal fires against the new registry state and fails as unreachable; no schedule data survives the removal.
- UI fetch failure on load shows an error line on the page instead of an empty list. A dropped SSE connection is handled by the browser's native `EventSource` reconnect; the page re-reads state with `GET /things` on reconnect or next load.

## Binding constraints

- Measured sizes at design time: `lib/service.js` 299 lines, `lib/store.js` 75, `server.js` 52, `lib/properties.js` 82, `lib/subscriptions.js` 87, `lib/tuya-poll.js` 71, `lib/scan-page.js` 206. The repo enforces no line cap: `land-ungated` records no commit hooks and `npm test` as the gate. The UI page goes in its own module, `lib/ui-page.js`, following the `scan-page.js` precedent, so `lib/service.js` grows only by the routes and the shared write helper.
- No new dependencies. `package.json` is unchanged. No build step, bundler, or framework, per the `scan-page.js` convention.
- No new storage files. `hidden` and `schedule` live on registry entries in `devices.json`, written with `saveDevices()`, read with `loadDevices()`, both already re-read per request.
- Scheduler time is the listener host's local time. `HH:MM` comparison is at minute precision; no timezone configuration is added.
- The service keeps its current exposure: no auth, all interfaces, `PORT` default 3000. This design adds no listener and no port.
- Endpoint comes from the registry entry (`entry.endpoint`), as every Matter invoke and subscription does today. This design does not add endpoint discovery.
- Docs change in the same commit as code: `SERVICE.md` (new routes, `GET /` change, settings fields), `README.md` (web interface and scheduler present), `docs/deployment.md` (verify step uses `GET /info` or `/things`), and `docs/backlog.md` loses the three items this design covers. `CLAUDE.md` module list gains `lib/ui-page.js` and `lib/scheduler.js`.

## Testing

- Scheduler due logic: a daily entry fires at its minute every day and not at adjacent minutes; a weekly entry fires only on its weekday at its minute (same entries on other weekdays do not fire), and again the following week; repeated ticks inside one minute fire an entry once; a tick after the minute (service was down) does not catch up; multiple devices and entries due in one tick all fire, in registry order.
- Scheduler error isolation: one due entry failing (missing peer) is logged, leaves the cache unchanged, and does not stop another due entry from firing.
- Scheduler stopped: after the stop function runs, ticks cause no writes.
- Settings route: `hidden` round-trips to `devices.json` and back through `GET /things/:id` and `GET /things`; `schedule` round-trips; absent fields in a partial body keep stored values; validation matrix from Failure contract (bad shapes, `24:00`, non-padded time, action `toggle`, bad or missing weekday for weekly, `day` on a daily entry, duplicate `(repeat, day, time)` keys, non-boolean `hidden`) returns `400` and writes nothing; unknown thing returns `404`.
- Defaults: a registry entry with neither field reads as `hidden: false`, `schedule: []`, and fires nothing.
- `GET /` returns HTML containing the eyeball button, the device dialogue element, and the schedule add form fields; `GET /info` returns the JSON `GET /` used to return (existing test, moved).
- `GET /things` entries carry `properties` and `hidden`; a thing with no cached state reads `properties: {}`.
- Shared write path: existing property-write, batch-write, and toggle tests pass unchanged in behaviour (136 tests today), with the scheduler firing through the mocked controller proving cache and `lastCommand` updates land the same way.
- UI page module, following `test/scan-page.test.js`: returns a complete HTML document, contains the eyeball toggle and dialogue markup, contains no device names or credentials baked in (data loads from `/things`).
