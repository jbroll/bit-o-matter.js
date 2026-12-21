# Web Interface, Hidden Devices, and Schedule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve a single-user web UI at `GET /` (device list with on/off, eyeball show-hidden toggle, device dialogue with status/hidden/schedule), persist `hidden` and `schedule` on registry entries, and run due schedule entries inside the service through the existing property-write path.

**Architecture:** `lib/ui-page.js` exports one self-contained HTML string (scan-page precedent). `lib/scheduler.js` holds pure schedule validation/due logic plus a 15s-tick runner with injected `getDevices`/`apply`. `lib/service.js` gains the `/`, `/info`, and `/things/:id/settings` routes and one shared write helper (`writeProperty` without cache, `applyProperty` with cache + `lastCommand`) that the PUT routes and the scheduler both use. `server.js` wires the scheduler beside the Tuya poll and stops it on shutdown.

**Tech Stack:** Node >= 20.19 ESM, built-in `http`/`node:test` only, no new dependencies, no build step.

**Spec:** `docs/superpowers/specs/2026-12-21-web-ui-scheduler-design.md`

## Global Constraints

- No new dependencies; `package.json` unchanged. No build step, bundler, or framework.
- `hidden` (bool, default `false`) and `schedule` (default `[]`) live on registry entries in `~/.matter-cli/devices.json`, written with `saveDevices()`, read with `loadDevices()`. No new storage files. Entry shapes: daily `{repeat:"daily", time:"HH:MM", action:"on"|"off"}` (no `day`); weekly `{repeat:"weekly", day:"mon"|"tue"|"wed"|"thu"|"fri"|"sat"|"sun", time:"HH:MM", action:...}`. No two entries share a `(repeat, day, time)` key.
- Scheduler time is the listener host's local time, minute precision. No catch-up, no retry: `lib/tuya-poll.js` timer pattern (`timer.unref?.()`, returned stop function) applies.
- Service exposure unchanged: no auth, all interfaces, `PORT` default 3000. No new listener or port.
- Endpoint from the registry entry. No endpoint discovery.
- Docs change in the same commit as code (Task 4): `SERVICE.md`, `README.md`, `docs/deployment.md`, `docs/backlog.md`, `CLAUDE.md`.
- Gate is `npm test` (`node --test test/*.test.js`). No line cap is enforced (`land-ungated`).
- Branch `feat/web-ui-scheduler`. Commit per task. Spec and plan files are deleted in the final task before landing (repo rule for working documents), after their content is folded into the permanent docs.

## Review Focus

- Hand-edited `devices.json` with a malformed schedule entry (bad time, bad action, non-array): the scheduler tick ignores the entry and fires valid ones; the settings route is the only writer of valid shapes. Pinned in Task 2 (`dueEntries` filtering) and Task 3 (round-trip of stored valid data).
- A device removed or unreachable at fire time: logged, cache unchanged, other due entries still fire, no retry that minute. Pinned in Task 2 (apply throws for one entry) and Task 3 helper behaviour.
- Duplicate firing: the 15s tick sees the same minute up to four times; the entry must fire once. Pinned in Task 2 (fired-set across ticks).
- Minute boundary: a tick at `07:30:59` fires `07:30`; a tick at `07:31:00` does not. Pinned in Task 2.
- Weekly weekday: a `mon` 07:30 entry does not fire on Tuesday 07:30, and fires again next Monday. Pinned in Task 2 (`dueEntries`) and Task 3 (validation).
- Batch `PUT /things/:id/properties` partial failure after the write-helper refactor: first property written to the device, second read-only → 409, and (as today) cache is updated only after all writes succeed. Pinned by the existing batch tests, which must pass unchanged in Task 3.

---

### Task 1: UI page module

**Files:**
- Create: `lib/ui-page.js`
- Test: `test/ui-page.test.js`

**Model:** `sonnet`

**Interfaces:**
- Produces: `uiPageHtml()` → string, a complete HTML document. No device data baked in; the page fetches `/things` and subscribes to `/events` at runtime.

- [ ] **Step 1: Write the failing test**

```js
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { uiPageHtml } from "../lib/ui-page.js";

describe("uiPageHtml", () => {
  it("returns a complete HTML document", () => {
    const html = uiPageHtml();
    assert.match(html, /^<!DOCTYPE html>/);
    assert.match(html, /<\/html>\s*$/);
  });
  it("contains the eyeball toggle, device dialogue, and schedule form", () => {
    const html = uiPageHtml();
    assert.match(html, /id="show-hidden"/);
    assert.match(html, /<dialog/);
    assert.match(html, /type="time"/);
    assert.match(html, /weekly/);
    assert.match(html, /id="schedule-day"/);
    assert.match(html, /\/events/);
  });
  it("bakes in no device names or credentials", () => {
    const html = uiPageHtml();
    assert.doesNotMatch(html, /plug1|seed-switch|password/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/ui-page.test.js`
Expected: FAIL, `ui-page.js` not found / export missing.

- [ ] **Step 3: Implement `uiPageHtml()` in `lib/ui-page.js`**

One exported function returning one template string, following `lib/scan-page.js` style (inline CSS/JS, no imports beyond none needed). Page behaviour, all client-side:

- Header with title and a button `id="show-hidden"` at the top right (👁), `aria-pressed="false"` initially, toggling a `showHidden` flag and re-rendering. Label/title states whether hidden devices are shown.
- `loadThings()`: `fetch("/things")`, render one row per device: name, state text from `properties.on` (`on`/`off`/`unknown`), and a button with `data-thing` that sends `PUT /things/:id/properties/on` with `{"value": !current}` (`true` when unknown/off; `false` when on). Row click (excluding the button) opens the dialogue.
- Hidden devices (`hidden === true`) are omitted unless `showHidden`.
- `<dialog id="thing-dialog">`: name and type text, a status `<pre>`/list of cached properties as read-only text, an on/off button (same PUT, using the dialogue's latest known `on`), a hidden checkbox labelled as hiding the device, a schedule `<ul>` (per entry `Daily 07:30 — on` or `Mon 07:30 — on`, each with a Remove button), and an add form with a repeat `<select>` (`daily`/`weekly`), a weekday `<select id="schedule-day">` (`mon`…`sun`, shown/enabled only for weekly), `<input type="time">`, an action `<select>` (`on`/`off`), and an Add button. The submitted entry omits `day` for daily.
- Dialogue data comes from `GET /things/:id` on open. Hidden checkbox and schedule add/remove write the whole settings object with `PUT /things/:id/settings`: hidden writes `{hidden: checked}` (plus current `schedule`); schedule edits write `{schedule: nextEntries}` (plus current `hidden`). After a schedule write, re-open/refresh from the returned state via a fresh GET. Turning hidden on while `showHidden` is false closes the dialog and re-renders.
- `new EventSource("/events")`: on each message, update the row state and, if the dialogue is open for that thing, its status text. On `open` (initial connect and every reconnect) re-run `loadThings()` so state missed during a drop is re-read.
- Layout: single column, `max-width` container, tap targets at least 44px, one `min-width` media query stacking rows full-width at tablet/phone widths. No horizontal scroll at 360px.
- Load failure: show an error line in place of the list.
- Encode device names with `textContent`/escaping helpers, never `innerHTML` with raw names.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/ui-page.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add lib/ui-page.js test/ui-page.test.js
git commit -m "feat: add service web UI page module"
```

### Task 2: Scheduler module (validation, due logic, runner)

**Files:**
- Create: `lib/scheduler.js`
- Test: `test/scheduler.test.js`

**Model:** `sonnet`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `validateSchedule(schedule)` → normalized entry copies (daily entries carry no `day` key), or throws `Error` with a specific message (bad shape, bad `repeat`, weekly without a valid `day`, daily with a `day`, bad `HH:MM`, bad action, duplicate `(repeat, day, time)` key). Non-array throws.
  - `devices` in `dueEntries`/`runDueOnce` is always the registry object map returned by `loadDevices()` (`lib/store.js`): name → entry. `now` is a `Date` in `dueEntries`/`runDueOnce`; only `startScheduler` takes a `now = () => new Date()` factory.
  - `dueEntries(devices, now)` → `[{thing, repeat, day, time, action}]` (`day` undefined for daily) for every valid entry due at `now`: daily entries match on local `HH:MM`; weekly entries match on `HH:MM` and weekday (`now.getDay()` mapped 0→`sun` … 6→`sat`). Registry order, multiple entries per device allowed. Invalid entries/devices without arrays are ignored. `hidden` makes no difference.
  - Fired signature (exact): `` `${yyyy}-${mm}-${dd}|${thing}|${repeat}|${day ?? ""}|${time}|${action}` `` built from `now`'s local date. `runDueOnce` checks/adds full signatures in the injected `fired` Set and marks before `apply` (no same-minute retry on failure). `startScheduler` owns the Set, prunes signatures whose date prefix is not today at each tick start, and wraps the whole tick (including `getDevices()`) in try/catch/finally like `startTuyaPoll`: a throwing `getDevices` logs once per process, the running guard resets in `finally`, and the next tick retries the read.
  - `startScheduler({getDevices, apply, intervalMs = 15000, now = () => new Date()})` → `stop()` function. `getDevices` is a zero-arg function returning the registry map. Per entry: catch, `console.error` with thing id and message, continue with the rest. Timer unref'd. Ticks do not overlap (guard flag).
  - Also export `runDueOnce({devices, now, fired, apply})` implementing one tick against the injected Set.

- [ ] **Step 1: Write the failing test**

Fixtures: `at(h, m, s=0)` = Monday 2026-12-21 local (that date is a Monday). Registry fixture:

```js
const devices = {
  plug1: { id: "peer1", endpoint: 1, schedule: [
    { repeat: "daily", time: "07:30", action: "on" },
    { repeat: "weekly", day: "mon", time: "07:30", action: "off" },
  ]},
  gang1: { driver: "tuya", hidden: true, schedule: "junk" },
  bad1: { id: "peer9", endpoint: 1, schedule: [
    { repeat: "daily", time: "7:30", action: "on" },
    { repeat: "weekly", day: "funday", time: "07:30", action: "on" },
  ]},
};
```

Assertions (write every one as runnable code, no ellipses):

- `validateSchedule` accepts the daily+weekly pair above and returns equal copies that are not the same objects; rejects each of `"24:00"`, `"7:30"`, action `"toggle"`, `repeat: "monthly"`, weekly without `day`, daily with `day`, duplicate daily `07:30` keys, and a non-array — loop over cases, `assert.throws(fn, /…/)` with a message fragment per case. Allows same `07:30` daily + weekly `mon` + weekly `tue`.
- `dueEntries(devices, at(7,30,59))` deep-equals plug1's two entries in order (daily then weekly mon), each `{thing:"plug1", repeat, day, time, action}`; `at(7,31)` → `[]`; `at` next day (Tue 2026-12-22 07:30) → only the daily entry; hidden/malformed fixtures contribute nothing, and a thing with `hidden: true` and a valid due entry (add one inline) still fires.
- `runDueOnce` with a recording `apply` and one `fired` Set: tick at Mon 07:30 fires both plug1 entries; second tick same minute fires nothing; tick Tue 07:30 fires only the daily one. `fired` contents asserted by size and by the exact signature of the daily entry (`2026-12-21|plug1|daily||07:30|on`).
- Failure isolation: `apply` throws for the first due entry; `runDueOnce` resolves, the second entry's `apply` still ran, and a repeat tick does not retry the failed entry (signature was marked).
- `startScheduler` with `node:test` mock timers (`mock.timers.enable({apis:["setInterval"]})`), `intervalMs: 15000`, fixed `now` factory (Mon 07:30), recording `apply`: `mock.timers.tick(15000)` + microtask flush → apply called; call the returned stop, `tick(30000)` + flush → no further calls; `mock.timers.reset()`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/scheduler.test.js`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement `lib/scheduler.js`**

Exports above. Time check: `entry.time === hh:mm` built from `now.getHours()`/`getMinutes()` zero-padded; entry validity reuses one internal `isValidEntry` (regex `^([01]\d|2[0-3]):[0-5]\d$`, action `on|off`, `repeat` daily/weekly, `day` rules per Global Constraints). Weekday name from `now.getDay()` via `["sun","mon","tue","wed","thu","fri","sat"]`. `validateSchedule` throws messages naming the offending value. Runner logic as in Interfaces; mirror `startTuyaPoll` shape (running guard, `timer.unref?.()`, return stop).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/scheduler.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/scheduler.js test/scheduler.test.js
git commit -m "feat: add schedule validation and runner"
```

### Task 3: Service routes, settings, shared write helper

**Files:**
- Modify: `lib/service.js` (routes, response writer, `createService` return)
- Modify: `test/service.test.js` (move the `GET /` JSON test to `GET /info`; add settings/root/things tests)

**Model:** `sonnet`

**Interfaces:**
- Consumes: `uiPageHtml()` (Task 1), `validateSchedule()` (Task 2), existing `loadDevices/saveDevices/deviceType`, `setProperty`.
- Produces for Task 4: `createService` return gains `applyProperty(id, prop, value)` → coerced value, async. Semantics, extracted verbatim from today's PUT handlers: look up entry (throw `Error("Thing not found: <id>")` if absent; reachable only from the scheduler, since handlers pre-check and answer 404 themselves); if `controller || entry.driver === "tuya"`, `value = await setProperty(...) ?? value` (this guard is load-bearing: unconditional `setProperty` dereferences `controller.peers` and breaks the no-controller tests, `lib/properties.js:21`); then `updateCache(id, prop, value)` and `lastCommand.set(id, Date.now())`. Also expose `writeProperty(id, prop, value)`: same lookup + guard + `setProperty`, no cache writes, `PropertyError` propagates to the handler which keeps translating it to 409 exactly as today (`lib/service.js:104-108`). PUT single uses `applyProperty` (keeping its existing 404 pre-check and 409 catch); PUT batch uses `writeProperty` per property then the existing cache loop, preserving today's all-or-nothing cache behaviour.

- [ ] **Step 1: Write the failing tests**

In `test/service.test.js`, following the existing patterns (`createService({port: 0})`, `setBaseDir` temp dir, `saveDevices`, fetch against `server.address().port`):

- Change the existing `GET /` test to `GET /info` (same JSON assertions).
- New: `GET /` returns 200, `Content-Type` containing `text/html`, body containing `id="show-hidden"`. Use raw `fetch`, not the existing `request()` helper (it always calls `res.json()`).
- New: `GET /things` entries include `properties` and `hidden` (seed one entry `hidden: true`, one without the field, one with cached state via `updateCache`); assert an uncached thing reads `properties: {}` and `hidden: false`, a seeded entry reads its cached properties, and no entry has a `schedule` key.
- New real-write-path test with the existing mock controller pattern: `svc.applyProperty("plug1", "on", true)` results in cache `{on: true}`, a `lastCommand` timestamp set, and one drained invoke on the mock peer; `applyProperty` for a thing whose peer is missing from the mock controller throws, leaves the cache unchanged, and sets no `lastCommand`.
- New: `GET /things/:id` includes `hidden`/`schedule` defaults (`false`/`[]`) and stored values.
- New `PUT /things/:id/settings`: hidden round-trip persisted in `devices.json`; schedule round-trip; partial body `{hidden}` leaves stored schedule intact and vice versa; each validation case from the spec Failure contract → 400 `{error: "invalid_input"}` and stored entry unchanged; unknown thing → 404.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/service.test.js`
Expected: FAIL on the new assertions (root HTML, fields, settings route).

- [ ] **Step 3: Implement in `lib/service.js`**

- Import `uiPageHtml` from `./ui-page.js`, `validateSchedule` from `./scheduler.js`.
- Route `GET /info`: the current `GET /` handler body verbatim.
- Route `GET /`: return `{status: 200, html: uiPageHtml()}`; teach the response path (next to the 204 branch) to write raw HTML with `Content-Type: text/html; charset=utf-8` when `result.html` is present.
- `GET /things` mapping: add `properties: cache.get(name) ?? {}` and `hidden: info.hidden === true`.
- `GET /things/:id`: add `hidden: entry.hidden === true`, `schedule: entry.schedule ?? []`.
- New route `PUT /things/:id/settings`: entry missing → `thingNotFound()`. Body not a plain object → 400 `invalid_input`. `hidden` present and not boolean → 400. `schedule` present → `validateSchedule` in try/catch, `Error` → 400 with its message. Neither field present → 204, no write. Otherwise mutate the loaded entry (`hidden`, `schedule` normalized copy), `saveDevices(devices)`, 204.
- Extract `writeProperty`/`applyProperty` per Interfaces; rewire the single and batch PUT handlers onto them with identical external behaviour (statuses, bodies, cache timing, `lastCommand`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/service.test.js test/service-tuya.test.js`
Expected: PASS, including all pre-existing PUT/batch/toggle assertions.

- [ ] **Step 5: Commit**

```bash
git add lib/service.js test/service.test.js
git commit -m "feat: serve web UI, add thing settings, share write path"
```

### Task 4: Wire scheduler into server.js; docs; verification

**Files:**
- Modify: `server.js`
- Modify: `SERVICE.md`, `README.md`, `docs/deployment.md`, `docs/backlog.md`, `CLAUDE.md`
- Delete: `docs/superpowers/specs/2026-12-21-web-ui-scheduler-design.md`, `docs/superpowers/plans/2026-12-21-web-ui-scheduler.md` (in the final commit, per repo working-document rule)

**Model:** `sonnet`

**Interfaces:**
- Consumes: `applyProperty` from Task 3, `startScheduler` from Task 2, `loadDevices` already imported in `server.js`.

- [ ] **Step 1: Boot probe (red before wiring, green after)**

The verification for this task is a boot probe, run once before Step 2 (expect: `/` already serves HTML from Task 3, but confirm the process boots and the probe mechanics work) and once after Step 2. Concrete commands:

```bash
TMPHOME=$(mktemp -d)
mkdir -p "$TMPHOME/.matter-cli"
printf '{}\n' > "$TMPHOME/.matter-cli/devices.json"
HOME="$TMPHOME" PORT=3100 node server.js > "$TMPHOME/boot.log" 2>&1 &
PID=$!
# wait for the listening line (bounded loop in the implementing shell is fine)
for i in $(seq 1 50); do grep -q listening "$TMPHOME/boot.log" && break; sleep 0.2; done
curl -s localhost:3100/info
curl -s localhost:3100/ | head -c 200
kill -TERM $PID; wait $PID; echo "exit=$?"
cat "$TMPHOME/boot.log"
```

Expected after Step 2: `/info` returns the JSON service info, `/` starts with `<!DOCTYPE html>`, the log shows the listening line then `Shutting down...`, exit code 0. Record both runs' output in the task report.

- [ ] **Step 2: Wire the scheduler in `server.js`**

After `startTuyaPoll` and before `listen()`:

```js
import { startScheduler } from "./lib/scheduler.js";
const stopScheduler = startScheduler({
  getDevices: loadDevices,
  apply: async (thing, entry) => {
    await svc.applyProperty(thing, "on", entry.action === "on");
  },
});
```

In `shutdown()`, call `stopScheduler()` first, before `stopPoll()`.

- [ ] **Step 3: Update docs in the same commit**

- `SERVICE.md`: `GET /` now serves the UI; add `GET /info`; document `hidden`/`schedule` fields, `PUT /things/:id/settings` with its validation/status table, `properties`+`hidden` on `GET /things`, scheduler behaviour (daily/weekly entries, local time, no catch-up, hidden devices still fire); modules table gains `lib/ui-page.js` and `lib/scheduler.js`.
- `README.md`: service section states the web UI at `/`, the eyeball, the device dialogue, and the daily/weekly scheduler. Remove the "no control web UI and no scheduler" sentence added in the documentation update.
- `docs/deployment.md`: verify step curls `/` (HTML) and `/things`; no unit change.
- `docs/backlog.md`: delete the "Web interface for the service" section and the "Scheduler for actions" section whole. Keep the "Additional device actions and writable properties" section intact (read-only colour writers and endpoint discovery remain outstanding).
- `CLAUDE.md`: add `lib/ui-page.js` and `lib/scheduler.js` lines to the module layout, and note in API patterns that the scheduler fires through `svc.applyProperty`.

- [ ] **Step 4: Run the full test suite and boot probe**

Run: `npm test` → all suites pass (136 pre-existing plus new). Then re-run the Step 1 boot probe.

- [ ] **Step 5: Final commit**

```bash
git add -A server.js SERVICE.md README.md docs/deployment.md docs/backlog.md CLAUDE.md
git rm -q docs/superpowers/specs/2026-12-21-web-ui-scheduler-design.md docs/superpowers/plans/2026-12-21-web-ui-scheduler.md
git commit -m "feat: web UI, hidden devices, scheduler; document them"
```

(`git rm` without `--cached` deletes the spec/plan files from disk and index in this commit, per the repo working-document rule. First `git add` the spec/plan paths if they are not yet tracked, or `rm` the files and `git add -A` the docs tree; the page, scheduler, service, test, and doc changes must all land in this commit or the earlier per-task commits.)
