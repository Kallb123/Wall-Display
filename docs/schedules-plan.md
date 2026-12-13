# Schedules: playlists of views, edited on the settings page, run by the wall even offline

Today a display's schedules live in `config.yaml` (architecture [§7.8](architecture.md#78-built-in-schedules)). Each rule puts one view on the wall between two times, the server acts only at the window's start and end, and the wall does whatever the server last told it. That leaves three gaps:

1. **No playlists.** A window shows one view. There is no "month for 5 minutes, then the agenda for 2 minutes, round again".
2. **Not editable in the UI.** Changing a schedule means editing YAML and restarting the app.
3. **Nothing happens offline.** The wall only follows the server. With the Pi's flaky Wi-Fi, a dropped connection at 07:00 means the morning schedule never starts, and the screen never goes off at night.

This plan replaces the YAML schedules with a **schedule library in SQLite**, edited on a new **Schedules** settings tab. A schedule is a week of **entries**; an entry is a time window that runs a **playlist** of views, each step with its own duration, or turns the **screen off**. On top of the week, **date overrides** with a priority order change particular days (Christmas Day: only photos, or the Christmas scene), and the remote can put the wall on another schedule **until** a time or date. The rotation is worked out from the clock by one pure function in `shared/`, so the server and the wall reach the same answer without talking to each other. The server runs it while it is connected. The wall keeps a copy and runs it itself while the server is out of reach, and the Pi agent keeps the screen on/off times so it can switch the monitor over CEC on its own.

**Tracking:** [#179](https://github.com/Kallb123/Wall-Display/issues/179). Tick the PRs there as they merge.

It adds the **Schedules track** (PRs P.1 to P.10) to the [implementation plan](implementation-plan.md#schedules-track).

---

## 1. How it is used

**On the settings page**, a **Schedules** tab lists the schedules in the library, with a **New schedule** button. The editor shows the week as seven rows with the entries drawn as coloured bars, and below it the list of entries. An entry has:

- **When:** days (every day, weekdays, weekends, or any set of days) and a time window, `from` and `to`, which may run past midnight (22:30 to 06:30).
- **What:** either a **playlist** or **Screen off**.
- A playlist is an ordered list of **steps**. A step is a view (month, week, week by part of day, week and photo, agenda, photo frame, night, or a custom layout), an optional photo feed, and how long it stays up (in minutes and seconds, 30 seconds to 24 hours). One step is the same as today's single-view rule.
- A Screen off entry can let presence wake the wall ("Wake the screen if someone's there", off by default), which is today's quiet hours turned inside out.

For example, the kitchen wall:

| Days | Window | Entry |
|---|---|---|
| Weekdays | 06:30–08:30 | Agenda 2 min → Month 3 min (round again) |
| Weekdays | 08:30–16:00 | Photo frame 10 min → Month 5 min → Agenda 2 min |
| Weekends | 07:30–16:00 | Photo frame 15 min → Month 5 min |
| Every day | 16:00–22:30 | Month 5 min → Agenda 2 min → Week by part of day 3 min |
| Every day | 22:30–06:30 (weekends 07:30) | Screen off |

The editor checks as you go: entries on the same day may not overlap (a clash is drawn red and named, "Weekdays 08:00–09:00 overlaps Weekdays 06:30–08:30"), a photo step needs a photo source, and a custom layout step needs a layout that exists. **Save** is refused until it is clean. A **Now** line on the week strip, and a short "Right now this shows Month, then Agenda at 17:42" under it, make it easy to check. A schedule can be duplicated, renamed and deleted (deleting the one a display is running asks first, and leaves that display with no schedule).

**Date overrides.** Below the week, a schedule has a list of **overrides**, for the days the week shouldn't apply. An override has:

- **Which days:** one date (25 Dec 2026), a range (20 Jul to 3 Aug), a date every year (25 Dec), or **the days of a special day** (pick "Isla's birthday", or a scene such as "Birthday" to mean every special day that uses it), so it follows the special days without being kept up by hand.
- **How it applies:** **Replace the day** (the week's entries that start on that day are ignored and only the override's own run) or **On top** (the override's entries win where they cover the time, and the week carries on around them).
- **Its own entries**, the same as the week's: a window with a playlist or Screen off. **All day** is a shortcut for 00:00 to 00:00.

A playlist step can also be a **scene**: a special day scene's takeover, shown full screen as on its day (the same drawing as Preview on wall), for example the Christmas scene for 10 minutes, then the photo frame for 20.

Overrides can overlap. The list is the **priority order**, top first: where two cover the same time, the higher one wins, and buttons move an override up or down. The editor shows the next few days any override changes ("Fri 25 Dec: Christmas Day replaces the day: Christmas scene 10 min, Photo frame 20 min, all day"), and marks an override that a higher one hides completely.

For example:

| Override | Days | Applies | Entries |
|---|---|---|---|
| Christmas Day | 25 Dec every year | Replace the day | All day: Christmas scene 10 min → Photo frame 20 min; 23:00–07:30 Screen off |
| Birthdays | days of the Birthday scene | On top | 07:00–09:00: Birthday scene 5 min → Agenda 2 min |
| Summer holiday | 20 Jul to 3 Aug 2027 | Replace the day | 08:00–22:00: Photo frame 15 min → Month 5 min |

**On the Displays tab**, each display gets a **Schedule** select: none, or one schedule from the library. Several displays can run the same schedule.

**On the remote**, a Schedule section says what is happening ("Month, 3 min left, then Agenda"), with:

- **Pause schedule** (for 30 minutes by default, or until the next entry), and **Resume** while it is paused;
- **Next step**, which moves the playlist on now;
- the schedule picker, the same as the Displays tab's, with **until** ("Holiday schedule until Sunday"), after which the display goes back to its own schedule. That is the quick override for a day nobody planned for.

**On the wall**, nothing new is drawn. The views change at their times, with the usual crossfade. While the wall runs the schedule itself (offline), the offline badge stays as it is today.

**In Home Assistant**, a **Schedule** select (the library's names, plus "None"), a **Schedule paused** switch, a **Schedule step** sensor ("Month", "Screen off", or empty) and a **Schedule override** sensor (today's override's name, or empty), so an automation can react to Christmas Day too.

---

## 2. The model

### 2.1 Data

```ts
// shared/schedules.ts
interface Schedule {
  id: string          // a slug of the name, shaped like a layout's id
  name: string        // 1 to 60 characters, unique without regard to case
  entries: Entry[]
  overrides: Override[]  // priority order, first wins; at most 50
}

interface Entry {
  days: Weekday[]     // mon..sun, stored in week order, at least one
  from: string        // "HH:MM" in the config's time zone
  to: string          // "HH:MM"; earlier than `from` means past midnight
  action:
    | { type: 'playlist', steps: Step[] }                // 1 to 20 steps
    | { type: 'screen_off', wake_on_presence: boolean }
}

interface Override {
  id: string
  name: string
  dates:
    | { type: 'date', date: string }                      // YYYY-MM-DD
    | { type: 'range', from: string, to: string }         // both included
    | { type: 'yearly', month: number, day: number }      // 29 Feb falls on 28 Feb
    | { type: 'special_day', special_day?: string, scene?: string }  // exactly one
  mode: 'replace_day' | 'on_top'
  entries: Entry[]            // 1 to 20, no overlaps among themselves
}

interface Step {
  view: View | 'scene'        // VIEWS from shared/display.ts, or a scene's takeover
  scene?: string              // only with 'scene': a scene id
  layout?: string             // only with view 'custom'
  photo_feed?: string         // a source or an id from photos.feeds
  seconds: number             // 30 to 86400
}
```

It is stored in a new `schedules` table (`id`, `name`, `entries` and `overrides` as JSON, `updated_at`), migration `0020`. The display's choice is a stored preference on top of the config, as the Displays tab's other preferences are (architecture §7.6): `schedule: <id> | null`. The remote's "until" is in the state, not the preference (§2.4).

### 2.2 The evaluator: one pure function, worked out from the clock

```ts
scheduleAt(schedule, timeZone, instant, run): {
  entry: number | null,          // index, or null in a gap
  kind: 'playlist' | 'screen_off' | null,
  step: number | null,           // index into the playlist
  step_started_at: Date | null,
  next_change_at: Date | null,   // the next step change or entry boundary, within 8 days
}
```

The step on show is worked out from where the entry's window opened, not from when anything last happened: with steps of 300 s and 120 s, the step at 07:13 in a window that opened at 06:30 is `(43 min mod 7 min) = 1 min` into the cycle, so step 0. That is the point of the design. The server and the wall, given the same schedule, time zone and clock, always agree, with nothing kept in step between them, and a wall that reconnects after an hour offline is already on the step the server would have shown.

`run` carries the state that changes the answer: `anchor` (an instant the cycle is counted from instead of the window's start, set by **Next step**, so that skip is just as deterministic), and `paused_until`. The window logic (days, past midnight, DST gaps and repeats, the 8-day look-ahead) is the code in `server/control/schedule.ts` today, moved to `shared/` so the page can use it. `zonedWallTimeToUtc` and `wallTimeOf` move with it (Luxon is not needed: they use `Intl`).

**Which entries count on a day.** The evaluator never works out special days itself (only the server does, architecture §6.5). The server resolves every override's dates into a plain list of `YYYY-MM-DD` for the next 400 days (`override_days: { [override_id]: string[] }`) and sends it with the schedule, so the page and the agent only compare dates. For each local day, the entries in force are: the weekly entries that start that day, unless a `replace_day` override covers it (the highest one that does decides), plus the entries of every `on_top` override covering it. Where windows clash, the higher priority wins: overrides in list order, then the week. As with `days`, an entry belongs to the day it starts, so a weekly 22:30–06:30 screen-off on Christmas Eve still runs to 06:30 on Christmas morning, and the override's own entries take over from there. The answer gains `override: string | null`, the override in charge.

A second helper, `screenTimetable(schedule, timeZone, from, days)`, lists the screen-off windows over the next `days` days as UTC instants, for the Pi agent (§4).

### 2.3 Rules

- **Level-triggered.** Unlike today's edge-triggered windows, the running schedule owns the view while an entry is in force: the view is always the step `scheduleAt` names. In a **gap** between entries, the schedule does nothing and the wall shows whatever it was on (the view someone chose, or the last step), as today between windows.
- **Someone changes the view** (the remote, HA, the button, a trigger): the schedule **pauses** for `resume_after_minutes` (a per-display preference, default 30), then picks up at whatever step the clock says. A pause also ends at the next entry boundary, so a view chosen at 16:55 doesn't hold the screen-off at 22:30 back. The remote's Resume ends it at once.
- **Screen off entry.** At its start the screen goes off; at its end it comes on, unless someone turned it off by hand in between. While it lasts, auto presence leaves the screen alone (as quiet hours do), unless the entry allows waking; then presence turns it on and the usual `off_after_minutes` turns it off again. Turning the screen on by hand during a screen-off entry pauses the schedule like any other manual change.
- **Things that take over the wall for a while** (a shared photo, a camera, a special day preview, the overlay) sit on top: the playlist keeps counting underneath, and when they end the wall goes to the step that is due then. A share's `restore_view` is replaced by the current step.
- **Auto brightness.** Its night view counts as a manual change (it pauses the schedule until the room is light again, rather than for a fixed time). Its `screen_off` night action and a screen-off entry agree, so nothing special.
- **Priority, highest first.** Something that takes over the wall for a while (a share, a camera, a preview) › a manual change (the pause) › the remote's "schedule until" › date overrides, in list order › the week's entries › a gap, where the wall is left as it is. A special day's own takeover is unchanged: it still shows on calendar views on its day, whatever the schedule. A scene step is how to force a scene onto the wall.
- **A scene step** puts the scene's takeover on the wall as Preview on wall does, but without the Preview badge and for the step's length. On a portrait wall it uses the portrait art. A scene that has been deleted is skipped with a warning, like a missing layout.
- **No schedule, or None.** The display behaves exactly as now without schedules.
- **Changing the schedule.** Saving a schedule that a display runs takes effect at once (the step is worked out again; a pause stays). Choosing another schedule ends any pause.

### 2.4 State

The display state's `schedule` (today the window in charge) becomes the run:

```json
"schedule": {
  "id": "kitchen-week",
  "entry": 1,
  "step": 0,
  "override": null,
  "anchor": null,
  "paused_until": null,
  "paused_by": null
}
```

`override` is the id of the override in charge, or null. `paused_by` is `manual`, `night` (auto brightness) or null. The remote's "until" is a separate field, `schedule_until: { "schedule": "holiday", "until": "2026-12-20T00:00:00Z" } | null`, which the server clears when it passes, as it does the overlay. `schedules_off` goes, replaced by choosing None or pausing. A state stored before this gets `null`, as it does for every new field.

---

## 3. Server

- **Store and API.** `server/schedules/` holds the store, the checks (no overlaps within the week or within an override, steps in range, photo steps need photos, layout steps a layout, scene steps a scene, special-day dates a special day or scene that exists) and the routes: `GET /api/schedules`, `POST`, `PUT /api/schedules/:id`, `DELETE`, `POST …/duplicate`, all but GET behind the PIN, each write sending `schedules.updated` over the socket to every display and remote. Deleting a layout or a scene that a schedule step shows, or a special day or scene an override follows, is a 409 naming the schedule (this replaces today's check against `config.yaml`). Nothing here holds a secret, but the new GET is added to the secret checks in `test/e2e/settings.test.ts` all the same.
- **Importing the YAML.** On the first start with the new code, each display's `schedules:` in `config.yaml` become one library schedule per display ("Hallway (from config)"), each rule an entry with one step whose duration is the whole window, and the display is set to run it. The config keeps loading with the old key, with a warning to remove it once imported. A later release drops the key from the schema.
- **The runner** replaces `createSchedulePolicy`. For each display with a schedule it calls `scheduleAt`, applies the step through the command handler (`schedule_step`, an internal command, like today's `schedule_start`), and sets one timer for `next_change_at`, capped as today. A late or early timer, a clock jump and a restart all just call `scheduleAt` again, so there is nothing to catch up. Every step change is logged at debug and every entry change at info (`[schedule] kitchen: Evening (16:00–22:30) starts: Month`).
- **Commands.** `set_schedule` changes meaning to `{ "schedule": "<id>" | null }` (choose one), and `pause_schedule` (`{ "minutes": 1..1440 | null }`, null for until the next entry), `resume_schedule` and `next_step` are added, over HTTP, MQTT and trigger actions.
- **MQTT and HA.** `…/schedule/set` and `…/schedule/state` (the name, or empty for None), `…/schedule/paused/set|state`, `…/schedule/step/state`; the per-schedule switches are removed from discovery (their retained configs are cleared, so HA drops them). All in `contracts/mqtt.json`.
- **To the wall.** The socket sends the display's schedule (the whole document, a few KB) with its `override_days` and the resolved look of every scene its steps show, as `schedule.updated` on connect, whenever it, the choice, a special day or a scene changes, and at midnight. The time zone is already in the display's settings.

---

## 4. Offline

Three parts of the wall have to keep going when the Pi's Wi-Fi drops, or the server is down.

### 4.1 The page runs the schedule itself

`app/utils/displayCache.ts` keeps the schedule alongside the layouts, and `display.vue` gets a small runner (`app/composables/useScheduleRunner.ts`). While the socket is open the page shows the state the server sends, as now: the server is the only one making changes. The moment the socket closes, the runner starts from the last state it had (the entry, the anchor, the pause) and calls the same `scheduleAt` at each `next_change_at`, setting the view and the screen locally. It changes nothing on the server and sends nothing. When the socket opens again, the server's state arrives and replaces the local one. Because both sides work from the clock, the two agree and the wall doesn't jump, except where someone changed something on the server meanwhile, and then the server's choice is what should show.

Screen off, offline, is the page going black (the `black` back end, which the page already does for `screen: off`). The monitor itself is the agent's job (§4.3).

The Pi 5's clock keeps time without the network over short outages; over a reboot without the network it needs the RTC battery. An outage that includes a reboot is out of scope: the kiosk's Chromium profile, and with it `localStorage` and the service worker's cache, is on the read-only overlay and is lost, so the page can't load at all until the server is back. See §7.

### 4.2 Photos keep turning

A photo step offline today shows the last photo and nothing more, because `GET /api/photos/next` is not cached. The display's service worker (`public/display-sw.js`) gets a second cache, `wall-photos`, that keeps the last 40 photos the wall was given (the `/photos/<sha256>.webp` files are named by their content, so they never go stale) and the list of them with their credits. When `/api/photos/next` fails, `PhotoView` moves through the kept list on its own interval instead of retrying the same request. Videos are left out of the offline list: they are large and the Pi has 2 GB. At about 0.5 MB a photo that is about 20 MB. The full-screen art of the scenes the schedule's steps show is kept the same way (P.10), so a scene step works offline too.

### 4.3 The Pi agent switches the monitor

The server publishes the display's screen timetable on `wallcal/<id>/pi/screen/schedule`, retained: the screen-off windows over the next 8 days as UTC instants, worked out on the server with `screenTimetable`, so the agent needs no time zone or DST rules. It is published on connect, whenever the schedule or the choice changes, and again each day at 03:00. An empty list means there is no schedule.

The agent keeps the last timetable in memory (and in a file under its state directory where that is writable). While its offline fallback is in charge (§10 of the architecture: the app has been away for `fallback.timeout_minutes`, or the broker can't be reached), a screen-off window wins over presence: the agent sends CEC standby at its start and `on` at its end, and presence only wakes the screen in a window marked `wake_on_presence`. Outside the windows the fallback works as now. While the app is up the agent ignores the timetable, because the app sends `pi/screen/set` itself. With no presence input set up, as on the kitchen wall today, this is the only thing that turns the monitor off at night while the Wi-Fi is down.

---

## 5. Pull requests

| PR | Title | Size | Contents |
|---|---|---|---|
| P.1 | The schedule model and evaluator | M | `shared/schedules.ts`: the types and zod schemas (§2.1), `scheduleAt`, `screenTimetable`, the overlap check, and the window code and time zone helpers moved from `server/control/schedule.ts` and `server/sources/time.ts` (the server imports them from there; no behaviour change). Vitest: step arithmetic, anchors and pauses, gaps, past midnight, both DST changes, the look-ahead, overlaps across midnight, and a property test that `scheduleAt` at `next_change_at` names a different step or entry. |
| P.2 | Schedules in the database, with an API | M | Migration `0020` and the store; the routes under `/api/schedules` with the PIN and the checks; `schedules.updated` on the socket; the per-display `schedule` and `resume_after_minutes` preferences; the one-time import of `config.yaml` schedules and the deprecation warning; the layout delete check moved to the database. Tests: Vitest for the store, checks and import; e2e for the routes, the PIN and the secrets list. |
| P.3 | The server runs playlists | L | The runner replacing `createSchedulePolicy`; the new `schedule` state; `schedule_step`, `set_schedule` (new meaning), `pause_schedule`, `resume_schedule`, `next_step`; pausing on a manual change and ending a pause at an entry boundary; screen-off entries with presence, auto brightness, shares, cameras and previews (§2.3); MQTT topics, HA select, switch and sensor, the old switches cleared; `pi/screen/schedule` published (§4.3); `contracts/mqtt.json`; architecture §7.1, §7.3, §7.4 and §7.8 and the README rewritten. Tests: Vitest with fake timers for every rule in §2.3, the restart and the clock jump; the contract test. |
| P.4 | The Schedules settings tab | L | `app/pages/settings/schedules.vue` and `components/schedules/`: the list, the week strip with the Now line, the entry and step editor (buttons to move steps, not drag and drop, as the layout editor), the live checks and "Right now this shows…"; the Schedule select on the Displays tab. The tab list in `settings.vue` and `test/nuxt/settings.test.ts`. Tests: component tests for the editor, an e2e for a round trip, and visual baselines for the new tab on a desktop and a phone, plus every settings baseline the extra tab moves (see AGENTS.md: the tab bar may wrap on a phone). |
| P.5 | Schedule on the remote | M | The remote's Schedule section: now and next, Pause (30 min, until the next entry), Resume, Next step, and the picker. Tests: component tests, and the remote visual baselines it changes. |
| P.6 | The wall runs its schedule offline | M | The schedule in `displayCache` (an entry from before has none); `useScheduleRunner` taking over while the socket is closed and handing back on open; screen off going black. Tests: Vitest with a fake clock for take-over, hand-back and agreement with the server's steps; a Playwright test that blocks the socket and `/api`, moves the clock past a step and an entry boundary, and checks the view and the black screen. |
| P.7 | Photos offline | M | The `wall-photos` cache and list in `display-sw.js` (its `VERSION` bumped), and `PhotoView` moving through it when `/api/photos/next` fails. Independent of P.1 to P.6, so it can go first. Tests: Vitest for the rotation from the kept list, and a Playwright test with the worker installed and `/api` blocked. |
| P.8 | The Pi agent keeps the screen timetable | M | `pi-agent`: subscribe to `pi/screen/schedule`, keep it (memory, and a file where writable), and have `FallbackPolicy` follow the windows while in charge, with `wake_on_presence`; `doctor` shows the next window; the agent README. Tests: pytest for the policy (windows with and without presence, a timetable arriving while in charge, an empty one, an expired one) and the contract test. Needs only P.3's topic, so it can be built alongside P.4 to P.6. |
| P.9 | Date overrides | L | Overrides on a schedule (§2.1): the model and the day rules in `scheduleAt` (replace the day, on top, priority order, the entry that runs past midnight into an override day); `override_days` resolved on the server from dates, ranges, yearly dates and special days, re-sent at midnight and when special days change; the checks and the 409s; the editor's Overrides list with move up and down, the upcoming changes and the "hidden by a higher one" mark; the remote's "until" and `schedule_until` in the state; the HA override sensor. Tests: Vitest for every day rule, both DST days inside a range, 29 Feb, a special day moving; component tests and the settings visual baselines it changes. |
| P.10 | Scene steps | M | `view: 'scene'` steps: shown through the preview drawing without its badge, portrait art on a portrait wall, a deleted scene skipped; the resolved scene looks sent with the schedule and cached; the scene art in the display's offline cache; the editor's scene picker. Tests: Vitest and a visual test of a scene step in both orientations. |

**Order.** P.7 can start at once. P.1, then P.2, then P.3. After P.3, P.4, P.5, P.6 and P.8 are independent of each other. P.9 follows P.4 (it extends the editor), and P.10 follows P.9. Overrides could fold into P.1 to P.4 instead, but those are large already, and the weekly playlists are worth having on the wall first. Every PR keeps CI green on its own, docs included (architecture and README change with the code, not in a PR of their own).

**Exit criteria.** On the kitchen wall with the schedule in §1: the weekday morning playlist alternates agenda and month on time; changing the view from the remote holds it for 30 minutes and the playlist then picks up; at 22:30 the monitor goes into standby over CEC and at 06:30 it comes back on the agenda. With the Pi's Wi-Fi turned off from 16:50 to 22:40, the wall still moves through the evening playlist, the photos keep changing in a photo step, the monitor goes into standby at 22:30, and when the Wi-Fi comes back nothing jumps. Editing a step's duration on the settings page reaches the wall within a few seconds. On 25 December the Christmas Day override runs the Christmas scene and the photo frame all day instead of the week, offline too, and the screen-off from Christmas Eve still ends at 06:30.

---

## 6. What was considered and left out

- **Keep schedules in `config.yaml` and only add playlists.** Simpler, but the ask is to edit them in the UI, and layouts (which schedules name) already live in SQLite, so the two now meet in one place.
- **The page always runs the schedule, and the server only follows.** One runner instead of two, but HA, MQTT, the remote and a second display would all learn the view second-hand from a browser that may be offline. The server stays in charge while it is reachable, and the shared evaluator keeps the two from disagreeing.
- **Several schedules on at once, each with a switch** (today's model). With playlists, two overlapping schedules have no sensible meaning, so a display runs one schedule and the choice of schedule is the switch. Holiday and normal weeks are two schedules in the library.
- **Brightness per entry.** Easy to add later as an optional field on an entry; auto brightness covers it today.
- **Playing a video step to its end.** Steps are timed. A video in a photo step is cut at the step's end, as the photo rotation cuts it today.

---

## 7. Open questions

- **What should a manual change do?** This plan pauses the schedule for 30 minutes (a preference) or until the next entry, whichever is first. Today's rule is "until the next boundary", which with playlists would mean until the next step, a few minutes, which seems too short. Is 30 minutes right?
- **Offline across a reboot.** The overlay file system means a Pi that reboots while the server is away comes up blank. Moving the kiosk's Chromium profile (`~/.local/share/wallcal-kiosk`) and the agent's state to a small writable partition would let the page, the photos and the timetable survive a reboot. Worth a separate Pi PR?
- **Gaps.** Should a schedule have an optional "otherwise" playlist for the hours no entry covers, or is "leave the wall as it is" enough?
- **Overrides per schedule or shared?** This plan keeps overrides inside each schedule, so a holiday schedule can have its own Christmas. With one schedule per display that is simplest; a shared list for every schedule would save repeating Christmas if you end up with several.
- **Shortest step.** 30 seconds is the floor here, to keep the Pi's crossfades and photo fetches sensible. Lower?
