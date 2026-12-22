# Schedule Jitter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an optional per-entry `jitterMinutes` to schedules so entries fire at a deterministic-per-occurrence rolled second within ±that many minutes.

**Architecture:** `lib/scheduler.js` owns validation and the roll. `dueEntries` evaluates nominal occurrences for yesterday, today, and tomorrow, applies a seeded offset in seconds, and treats an entry as due for 60 seconds from its rolled instant. The UI in `lib/ui-page.js` collects and displays the field. No new state, files, or dependencies.

**Tech Stack:** Node.js ESM, built-in test runner (`node --test test/*.test.js`), no dependencies.

**Spec:** `docs/superpowers/specs/2026-12-22-schedule-jitter-design.md`

## Global Constraints

- Branch `schedule-jitter`. Commit per task on this branch. Never open a pull request.
- `jitterMinutes`: integer minutes, 0 to 120 inclusive, omitted from stored/normalized entries at 0.
- Roll: whole seconds over −(N×60)..+(N×60) inclusive, deterministic per nominal occurrence. Due window: the 60 seconds starting at the rolled instant.
- Hash, pinned: FNV-1a 32-bit over the seed's char codes, `h = 2166136261`, then per code `h ^= code; h = Math.imul(h, 16777619) >>> 0`. Offset is `(h % (2*N*60 + 1)) - N*60`; modulo bias over 2^32 is negligible and accepted.
- Pinned fixtures under that hash, device `plug1`: daily `07:30` on, jitter 30, offset −1281s on 2026-12-21 and −1083s on 2026-12-22; daily `23:58` on, jitter 10, offset +350s on 2026-12-21 (effective 2026-12-22 00:03:50); weekly `mon` `00:01` off, jitter 10, offset −214s on 2026-12-21 (effective 2026-12-20 23:57:26).
- Existing behavior with no jitter is unchanged: due during the nominal minute, fired once per occurrence, no catch-up.
- The spec and this plan are deleted in the final commit, after folding behavior into `SERVICE.md` and `CLAUDE.md`.

## Review Focus

- Rolled window crossing midnight on a daily entry: due after midnight, still fired once, occurrence dated by the nominal day.
- Weekly entry rolled back across midnight: weekday judged by the nominal day, not the rolled day.
- Service restart mid-window or between ticks: same rolled second on re-evaluation, no re-roll. A restart after firing, still inside the window, may fire again because the fired set is in-memory; accepted and stated in the spec.
- Service down for the whole 60-second window: entry skipped, no catch-up on boot, matching today's missed-time rule.
- Boundary jitter values 0 and 120, and non-integer or over-range values from a hand-edited registry: 0 stored as absent, bad values rejected at the API and ignored by the scheduler.

---

### Task 1: Scheduler validation, rolled due times, and fired-once

**Files:**
- Modify: `lib/scheduler.js`
- Test: `test/scheduler.test.js`, `test/service.test.js`

**Model:** `sonnet` — multi-file coordination with a seeded-roll algorithm and a fired-set cleanup change.

**Interfaces:**
- Consumes: existing `validateSchedule(schedule)`, `dueEntries(devices, now)`, `runDueOnce({devices, now, fired, apply})`, `startScheduler({getDevices, apply, intervalMs, now})`.
- Produces: entries may carry `jitterMinutes` (integer 1-120, absent at 0). `dueEntries` results additionally carry `occurrence` (`YYYY-MM-DD`, nominal local date) on every entry, plus `jitterMinutes` when above 0. `runDueOnce` signatures are `${occurrence}|${thing}|${repeat}|${day ?? ""}|${time}|${action}`.

- [ ] **Step 1: Write failing validation tests**

In `test/scheduler.test.js`, add to `validateSchedule` coverage: a daily entry with `jitterMinutes: 15` round-trips unchanged; a weekly entry with `jitterMinutes: 120` round-trips unchanged; `jitterMinutes: 0` is dropped from the normalized copy; invalid cases `[{repeat:"daily",time:"07:30",action:"on",jitterMinutes:-1}]`, `[..., jitterMinutes:121]`, `[..., jitterMinutes:1.5]`, `[..., jitterMinutes:"15"]` each throw, matched against `/jitterMinutes/`. Also add a `dueEntries` case: a registry entry with `jitterMinutes: 121` and one with `jitterMinutes: "15"` are never due at their nominal minute.

In `test/service.test.js`, add one invalid-settings case with `jitterMinutes: 121` expecting 400, beside the existing invalid-body table.

- [ ] **Step 2: Run to verify failure**

Run: `node --test test/scheduler.test.js test/service.test.js`
Expected: FAIL, jittered entries come back without `jitterMinutes` and invalid values are accepted.

- [ ] **Step 3: Implement validation in `lib/scheduler.js`**

In `entryError`, after the action check, reject when `entry.jitterMinutes !== undefined` and (`!Number.isInteger(entry.jitterMinutes)` or below 0 or above 120), with message `` `Invalid jitterMinutes: ${entry.jitterMinutes}` ``. In `copyEntry`, build the daily/weekly object as today, then add `jitterMinutes` only when `entry.jitterMinutes > 0`. `entryKey` is unchanged.

- [ ] **Step 4: Write failing due-time tests**

In `test/scheduler.test.js`, add a `describe("jittered entries")` block. A `scan(devices, from, to)` helper steps a `Date` by 15 seconds and collects the instants where `dueEntries` returns the entry.

- Daily, time `07:30`, `jitterMinutes: 30`, action `on`: scanning 07:00-08:01 on 2026-12-21 yields hits forming one consecutive run of exactly 4 steps (a 60-second window on a 15-second grid), with the first hit at or after 07:00:00 and at or before 08:00:00, and every hit's `occurrence` equal to `2026-12-21`. Repeated `dueEntries` at one hit instant returns the identical result.
- The same entry is due again on 2026-12-22: scanning that morning finds a 4-step run with `occurrence` `2026-12-22`.
- Midnight crossing, daily `23:58`, `jitterMinutes: 10` (pinned offset +350s, effective 2026-12-22 00:03:50): scanning 2026-12-21 23:48 to 2026-12-22 00:10 finds hits, and every hit has `occurrence` `2026-12-21` with at least one hit on 2026-12-22.
- Weekly rollback, weekly `mon` `00:01`, `jitterMinutes: 10`, action `off` (pinned offset −214s, effective 2026-12-20 23:57:26): scanning Sunday 2026-12-20 23:52 to Monday 2026-12-21 00:12 finds at least one hit before midnight, and every hit has `day: "mon"` and `occurrence` `2026-12-21`.
- `runDueOnce` with the `07:30` jittered entry: loop the scan instants calling `runDueOnce` with one shared `fired` set; `apply` is called exactly once, with `jitterMinutes` and `occurrence` on the applied entry.
- Fired-once across midnight through `startScheduler`, following the existing fake-timer pattern in this file: devices hold only the daily `23:58` jitter-10 entry for `plug1`; a mutable `now` starts at 2026-12-22 00:03:50. Tick twice (two 15-second intervals, flush between); `apply` is called exactly once. This pins the cleanup rewrite, because cleanup runs before each tick and would delete the previous day's signature if it only kept today's.
- Update the existing `dueEntries` and `runDueOnce` expectations for the new `occurrence` field (today's date at those instants) and the unchanged signature strings.

- [ ] **Step 5: Run to verify failure**

Run: `node --test test/scheduler.test.js`
Expected: FAIL, jittered entries are due only at the nominal minute or not at all in the scan windows.

- [ ] **Step 6: Implement the roll and due window in `lib/scheduler.js`**

Add the pinned FNV-1a hash from Global Constraints over a seed string. `rolledOffsetSeconds(seed, jitterMinutes)` returns 0 when jitter is absent or 0, else `(hash % (2*jitterMinutes*60 + 1)) - jitterMinutes*60`.

Rewrite `dueEntries(devices, now)`: for each valid entry, generate nominal candidate dates for the day before, the day of, and the day after `now` (local dates). For each candidate, skip weekly entries whose nominal weekday differs from `entry.day`. Build the nominal `Date` at `entry.time` with zero seconds, seed it with `` `${datePrefix(nominal)}|${thing}|${entry.repeat}|${entry.day ?? ""}|${entry.time}|${entry.action}` ``, add the offset, and treat the entry as due when `effective <= now < effective + 60000`. Push `{thing, repeat, day: entry.day, time, action, occurrence: datePrefix(nominal)}` plus `jitterMinutes` when above 0. Registry order and the existing malformed-schedule skipping are unchanged.

Change `fireSignature` to use `entry.occurrence` in place of `datePrefix(now)`. In `startScheduler` cleanup, delete a signature only when its date prefix (the text before the first `|`) is earlier than yesterday's local date prefix relative to the current tick, so a signature from an occurrence rolled past midnight survives ticks on the next day.

- [ ] **Step 7: Run tests**

Run: `node --test test/scheduler.test.js test/service.test.js`
Expected: PASS, including all pre-existing scheduler tests with updated `occurrence` expectations.

- [ ] **Step 8: Commit**

```bash
git add lib/scheduler.js test/scheduler.test.js test/service.test.js
git commit -m "feat: roll schedule entries by jitterMinutes seconds"
```

---

### Task 2: UI field, entry label, and docs

**Files:**
- Modify: `lib/ui-page.js`, `SERVICE.md`, `CLAUDE.md`
- Test: `test/ui-page.test.js`

**Model:** `haiku` — the edits below are transcription; logic is covered by Task 1 and the HTTP layer.

**Interfaces:**
- Consumes: `jitterMinutes` entry field from Task 1.
- Produces: schedule form input `id="schedule-jitter"`; labels suffixed like `Daily 07:30 ±15m — on`; `SERVICE.md` scheduler and UI sections plus `CLAUDE.md` scheduler lines describe the field.

- [ ] **Step 1: Write the failing UI test**

In `test/ui-page.test.js`, extend the existing page assertions: the HTML contains `id="schedule-jitter"`, and the script matches `/entry\.jitterMinutes \? " ±"/`, pinning the label suffix expression, not just the submit handler.

- [ ] **Step 2: Run to verify failure**

Run: `node --test test/ui-page.test.js`
Expected: FAIL, no `schedule-jitter` input.

- [ ] **Step 3: Edit `lib/ui-page.js`**

Add after the time input:
```html
<input id="schedule-jitter" type="number" min="0" max="120" step="1" placeholder="± min" aria-label="Random ± minutes">
```
Add `schedule-jitter` to the existing `#schedule-time` input styling selector so the box is styled like the time input. Grab it with the other schedule elements. In `entryLabel`, insert the jitter suffix before `" — "`: `(entry.jitterMinutes ? " ±" + entry.jitterMinutes + "m" : "")`. In the form submit handler, parse the box with `Number(value)` (never `parseInt`, which accepts `1.5`): an empty value means no jitter; a non-empty value where `Number.isInteger` fails or the number is outside 0-120 sets the dialog error to `"Random minutes must be 0-120"` and returns without submitting. When the parsed value is above 0, set `entry.jitterMinutes`. Clear the box beside the time reset after a successful add.

- [ ] **Step 4: Update docs**

`SERVICE.md` Scheduler section: state that an entry may carry `jitterMinutes` (integer minutes, 0-120), that the fired second is rolled in whole seconds within ±that range, derived deterministically per occurrence so ticks and restarts agree, that the entry is due for 60 seconds from the rolled second, and that rolls may cross midnight with the nominal day governing weekday and occurrence. Add `jitterMinutes` to the schedule-entry sentence in the web UI description, and one jittered example in the `GET /things/:id` schedule example.

`CLAUDE.md`: add the jitter field to the `lib/scheduler.js` module line and the Scheduler bullet in the same terms, one phrase each.

- [ ] **Step 5: Run the full suite**

Run: `npm test`
Expected: PASS, all test files.

- [ ] **Step 6: Commit**

```bash
git add lib/ui-page.js SERVICE.md CLAUDE.md test/ui-page.test.js
git commit -m "feat: expose schedule jitter in the web UI"
```

---

### Task 3: Remove working documents and land

**Files:**
- Delete: `docs/superpowers/specs/2026-12-22-schedule-jitter-design.md`, `docs/superpowers/plans/2026-12-22-schedule-jitter.md`

**Model:** `haiku` — mechanical deletion and landing commands.

**Interfaces:**
- Consumes: Tasks 1-2 committed on `schedule-jitter`, behavior already folded into `SERVICE.md` and `CLAUDE.md`.
- Produces: `main` fast-forwarded by `land`, with no spec or plan left in the tree.

- [ ] **Step 1: Delete the working documents and verify**

```bash
git rm docs/superpowers/specs/2026-12-22-schedule-jitter-design.md docs/superpowers/plans/2026-12-22-schedule-jitter.md
npm test
```

Expected: PASS, all test files.

- [ ] **Step 2: Commit**

```bash
git commit -m "docs: remove completed schedule jitter spec and plan"
```

- [ ] **Step 3: Land**

After the whole-branch review passes, the coordinator runs `land schedule-jitter`. No pull request is opened.
