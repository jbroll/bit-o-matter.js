# Schedule Jitter Design

## Goal

Make scheduled on/off entries fire at an irregular time near the nominal time, so a building looks occupied rather than switched on a schedule. Jitter only in this version. Sequenced occupancy routines (entries dependent on other entries) are a follow-up, not part of this change.

## Scope / Non-goals

In scope: an optional per-entry jitter range, settable from the web UI and the settings API, rolled in seconds per occurrence. Out of scope: linking entries into sequences, cross-device routines, a live event engine, persisted scheduler state, and any change to missed-time behavior (still no catch-up).

## Data model

A schedule entry gains one optional field, `jitterMinutes`: an integer count of minutes, 0 to 120 inclusive. The stored entry omits the field when it is 0 or absent, so existing schedules are unchanged. `on` and `off` entries are separate entries and roll independently.

## Behavior contract

- For each occurrence, the scheduler derives one offset in whole seconds from −(jitterMinutes×60) to +(jitterMinutes×60) inclusive, so `15` means ±900 seconds.
- The roll is deterministic per occurrence, derived from the nominal local date, device name, and entry fields. The same occurrence lands on the same second on every 15-second tick and after a restart. Nothing new is persisted, so a restart after an entry fired, still inside its 60-second window, can fire it again. That residual double-fire risk is accepted to keep jitter stateless.
- An entry is due from its rolled second for the following 60 seconds. With no jitter that window is exactly the nominal minute, as today. Each occurrence fires at most once within one service-process lifetime.
- A roll may cross midnight. The nominal date governs the occurrence identity and, for weekly entries, the weekday. The rolled minute may fall on the previous or next calendar day.
- The web UI schedule form gains a ± minutes box defaulting to empty (no jitter). The schedule list shows the range, for example `Daily 07:30 ±15m — on`.

## Failure contract

- `jitterMinutes` that is not an integer, or is below 0 or above 120, fails validation: the settings API answers `400 invalid_input` through the existing path, and a hand-edited registry entry with a bad value is ignored by the scheduler like other malformed entries.
- A missed rolled window is skipped, as missed nominal times are today.

## Binding constraints

- Branch `schedule-jitter`; land with `land schedule-jitter` after review. Never open a pull request.
- Tests run with `npm test` (Node's built-in runner). No new dependencies.
- This spec and its plan are working documents on the branch and are deleted in the final commit for this work.

## Testing

- Validation: jitter preserved when above zero, omitted at zero, rejected when negative, above 120, fractional, or a string (`test/scheduler.test.js`, plus one invalid case through the settings API in `test/service.test.js`).
- Due calculation: a jittered entry is due in exactly one 60-second window inside its ±range, at the same second on repeated evaluation, and again the next occurrence (`test/scheduler.test.js`).
- Midnight and weekday: a late-night daily entry whose roll crosses midnight is due after midnight with the previous nominal date as its occurrence; a weekly entry rolled back across midnight keeps its nominal weekday (`test/scheduler.test.js`).
- Fired once: repeated ticks inside the window, including ticks after midnight in the same window and the scheduler's fired-set cleanup running on the next day, apply the entry exactly once per process (`test/scheduler.test.js`).
- UI and docs: the form carries the ± minutes input, labels show the range, and `SERVICE.md` plus `CLAUDE.md` describe the field (`test/ui-page.test.js`).
