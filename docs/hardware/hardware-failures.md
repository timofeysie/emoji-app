# Hardware failure alerts

**Status:** 🟡 in progress — steps 1–8 done

If a badge's NFC reader stops working, or a controller loses its badge,
while a game is running, the game pauses itself and the referee sees why.
Players should never carry on thinking their taps count when they don't.

| Failure | Detected by | Game is `active` | Game is `lobby` |
| --- | --- | --- | --- |
| NFC reader missing at boot | Pico (init fails) | pause + modal | modal |
| NFC reader fails mid-game | Pico (health probe) | pause + modal | modal |
| Badge drops off Bluetooth (flat battery, out of range) | Zero (BLE disconnect) | orange name for 5 s, then pause + modal | orange name, then modal |
| Pico main loop frozen, BLE still up | Zero (`HW:` reports stop) | pause + modal | modal |
| Controller dies or loses network | Server (status goes stale) | pause + modal | modal |

Only badges **bound to the game** count. A broken badge on a station that is
not in the game, or in a slot that never joined, shows on the Badges page but
never pauses anything.

This applies to every game that has badges: class games and single-player
Leitner games (`leitner-solo`) pause the same way and get the same modal.

The referee always resumes the game. It never resumes by itself, even once
every fault is fixed, so the room knows when play starts again. The referee
can fix a fault by repairing the badge, swapping the player to a spare badge,
or removing the player.

---

## 1. What we can tell today

### At boot

`emoji-os-pico.py` tries `PiicoDev_RFID(...)` five times and leaves
`rfid = None` when every attempt fails (the log in the request). Nothing
reports this: the Pico still pairs, the Zero posts `connected`, and the
Badges page shows a healthy badge. In a game, the badge shows `?` but the
NFC polling block is skipped (`if _game_state == "question_open" and rfid is not None`),
so taps silently do nothing.

### Mid-game

There are two ways an NFC reader goes bad after a good boot:

1. **The I2C bus fails** (loose cable, bad pull-up, brown-out on the
   module). `rfid.tagPresent()` / `rfid.readID()` then raise `OSError`
   (`[Errno 5] EIO` or `ETIMEDOUT`). Today the game poll catches it and only
   prints `NFC game poll error: ...`, every 10 ms, forever.
2. **The chip is alive on the bus but has stopped working** (MFRC522
   locked up after a glitch, antenna disconnected). Reads don't raise; they
   just never find a tag. This is indistinguishable from "nobody tapped",
   unless we check the chip directly.

Also: NFC is polled **only while a round is open**. Between rounds, and in
the lobby, nothing touches the reader, so a failure is found only when a
player taps, which is too late.

### Badge loss

The Zero already knows: Bleak calls `_on_pico_disconnect`, which posts
`bleStatus: "disconnected"` for that slot, and the 5 s `STATUS` heartbeat
write fails. The server records it and the Badges page shows the broken link,
but `GameFlowController` never looks at it, so the game keeps going.

### Paused games are not paused on the hardware

`paused` already exists (`gameStateValues`, referee **Pause** / **Resume**
buttons), but `controllerEventForState` has no `paused` entry, so the Zero and
Pico are never told. A badge in `question_open` keeps sending `TAG:`, and
`submitGuess` only checks that the **question** is open, not the game, so
guesses still score while paused. This must be fixed for any of the plan to
work, and it's worth fixing on its own.

---

## 2. Detecting NFC health on the Pico

Add a small health monitor to `emoji-os-pico.py`, independent of game state.

### States

| `nfc` | Meaning |
| --- | --- |
| `ok` | Reader answered its last probe |
| `missing` | Init failed at boot (`rfid is None`) |
| `failed` | Was working, now failing probes or polls |
| `unknown` | Zero-side only: Pico firmware too old to report |

### Probe

Every `NFC_PROBE_S = 3` seconds, from the main loop (not the BLE IRQ):

- Read the MFRC522 `VersionReg` (0x37) over I2C. Record the value at boot
  (typically 0x91 / 0x92, or 0x88 / 0xB2 on clones). A raised `OSError`, or a
  value of 0x00 / 0xFF / different from boot, is a failed probe. Use the
  library's register read if it exposes one, else
  `i2c.readfrom_mem(0x2C, 0x37, 1)` on the same bus (0x2C is the PiicoDev RFID
  default address — verify on our modules).
- Also count `OSError`s from the existing game and legacy NFC polls as failed
  probes, and stop the 10 ms error spam (log on state change only). Only
  `OSError` counts (an I2C failure); a BLE send error has its own `try` so it
  can never mark the reader failed. Polls don't run while the reader isn't `ok`.
- If the library exposes neither `_rreg` nor `i2c`, the probe logs that once
  and only poll errors count.
- `NFC_FAIL_AFTER = 2` consecutive failures → `failed`. One success → `ok`.
- While `failed` or `missing`, try to re-create `PiicoDev_RFID` every
  `NFC_REINIT_S = 10` s, so a reseated cable recovers without a reboot.

The VersionReg check catches a dead bus or a chip that reset. It does **not**
catch a broken antenna coil; see [Limitations](#8-limitations).

### Reporting to the Zero

New Pico → Zero notify (TX characteristic), sent only to Zeros past
`PAIR_OK`:

- about 1 s after `PAIR_OK`, from the main loop. Not straight after it: the
  Zero takes the first notify after `PAIR:` as the handshake reply, so an
  `HW:` sent with it could fail the pairing,
- on every state change,
- and every `HW_REPORT_S = 5` s from the main loop (this doubles as a
  main-loop liveness signal).

```text
HW:nfc=ok
HW:nfc=failed;err=EIO
HW:nfc=missing;err=EIO
HW:nfc=failed;err=ver:0x00
```

`err` is the errno name, or `ver:0x..` for a VersionReg that reads 0x00 /
0xFF or differs from the first good read. It never contains `;` or `=`.

Zero firmware before step 3 logs an `HW:` line only when it changes.

Use the `HW:` prefix, not `NFC:` — `NFC:<card_id>` is the legacy card path
and the Zero would treat the text as a card ID. Keep it `key=value;...` so we
can add `battery=` later without a new message.

### On the badge itself

While `nfc != ok` and the game is `question_open`, show the `?` struck
through by a red diagonal (bottom-left to top-right) instead of `?`, so the
player sees the badge is not listening. It redraws as soon as the state
changes. (The Zero
will also get `game.paused`; this covers the gap before it arrives.)

Bump the Pico `VERSION`.

---

## 3. Zero controller

`emoji-os-zero.py`:

1. **Parse `HW:`** in `_on_pico_tx_notify` and keep, per roster link,
   `link.nfc_status`, `link.nfc_error` and `link.last_hw_at` (monotonic).
2. **Post on change.** When `nfc_status` changes, call
   `_post_slot_status(name, "connected")` at once instead of waiting for the
   40 s liveness post. Add to `_status_payload`:

   ```json
   { "nfcStatus": "failed", "nfcError": "EIO" }
   ```

   `nfcStatus` is `unknown` until the first `HW:` arrives, and stays
   `unknown` for Pico firmware that never sends one (no false alarms on old
   badges).
3. **Frozen Pico watchdog.** In `_heartbeat_loop`, if a link that has sent
   `HW:` before hasn't sent one for `HW_STALE_S = 15` s, post
   `nfcStatus: "failed", nfcError: "no-report"`. The BLE IRQ can keep
   answering while the Pico main loop is stuck, so the link alone can't tell
   us this. The next report clears it. The end-of-game animations hold the
   Pico main loop for up to ~10 s, so the Pico sends a report just before
   playing one.

   A link's health goes back to `unknown` on every connect and disconnect,
   so a dropped badge is reported by `bleStatus`, never by `no-report`.
   `HW:` reports are logged as `[HW]` lines on a change only, and the
   `[STATUS]` line shows `nfc=`. The server's status schema drops unknown
   fields, so the new fields are safe before step 4.
4. **Badge loss** is already posted as `disconnected`. No change, except to
   post it **once, immediately** (it already does via `_on_pico_disconnect`).

   *As found in testing:* a badge that loses power is often not reported
   by BlueZ as disconnected for a long time, so `_on_pico_disconnect` never
   fired and the game kept going. The 5 s `STATUS` heartbeat is now an
   acknowledged write with a 3 s timeout, run for all badges at once
   (`_heartbeat_link`). `HEARTBEAT_FAIL_AFTER = 2` misses in a row drop the
   link (`_drop_silent_link`): post `disconnected`, close the client, rescan.
   The badge is reported 10–16 s after it loses power, and the
   server's 5 s grace period follows.
5. **Handle `game.paused` / `game.resumed`** in `_ws_handle_event`: set
   `_ws_game_state = "paused"`, send `GAME:paused` to every connected badge,
   and show `PAUSED` on the LCD (`_game_status_label`). On `game.resumed` go
   back through `_apply_game_state_to_display()`, which already re-syncs each
   Pico. Add `paused` to the `controller.welcome` handling so a reconnecting
   Zero comes back paused.

Pico: `GAME:paused` → pause glyph, NFC polling off (it already only polls in
`question_open`), beat and countdown stopped.

Bump the Zero `VERSION`.

---

## 4. Server

### 4.1 Status schema

`server/src/badge-state.service.ts`:

```ts
export const nfcStatusSchema = z.enum(['ok', 'missing', 'failed', 'unknown']);

// statusBodySchema
nfcStatus: nfcStatusSchema.optional().catch('unknown'),
nfcError: z.string().transform((e) => e.slice(0, 40)).optional().catch(undefined),
```

Carry both through `StatusDto`, `StationBadgeDto` and the `status.changed`
broadcast. Missing means `unknown`. A bad value never rejects the post (that
would make the badge look offline): an unknown `nfcStatus` reads as
`unknown`, an over-long `nfcError` is cut to 40 characters, and a non-string
one is dropped.

### 4.2 Fault rules

New `server/src/games/hardware-watch.service.ts` (`HardwareWatchService`).
It turns badge status into **faults** and decides what to do with them.

```ts
type HardwareFaultKind = 'nfc-missing' | 'nfc-failed' | 'badge-lost' | 'controller-lost';

type HardwareFault = {
  kind: HardwareFaultKind;
  stationName: string;
  badgeName: string;
  detail?: string;       // nfcError, e.g. "EIO", "no-report"
  detectedAt: string;    // server ISO time
};
```

| Kind | When |
| --- | --- |
| `nfc-missing` | slot `nfcStatus === 'missing'` |
| `nfc-failed` | slot `nfcStatus === 'failed'` |
| `badge-lost` | slot `bleStatus` is `disconnected` / `scanning` / `connecting` after having been `connected` |
| `controller-lost` | the station's last status is older than `STATION_LIVE_MS` (90 s) |

`unknown` is never a fault.

`BadgeStateService` gets an `onSlotStatusChanged(listener)` hook (same shape
as `onRosterChanged`). `HardwareWatchService` listens to it, plus a 10 s
timer for `controller-lost` (stale status produces no event).

On each change it looks up the games the badge is bound to (`PairBinding`
by `stationName` + `badgeName`, games in `lobby` / `active` / `paused`, of
any `kind`, so Leitner solo games included):

- **`active`** → pause the game with reason `hardware` (4.3).
- **`lobby`** → no state change; broadcast `game.hardware.changed` so the
  referee sees the modal.
- **`paused`** → update the stored faults (add new ones, mark recovered
  ones) and broadcast `game.hardware.changed`.

#### Grace period and warnings

`badge-lost` has a grace period (`BADGE_LOST_GRACE_MS = 5_000`), so a BLE
blip that reconnects within seconds doesn't pause the game. NFC faults pause
at once: the Pico already debounced them.

During the grace period the badge is a **warning**, not a fault:

```ts
type HardwareWarning = {
  kind: 'badge-link-dropping';
  stationName: string;
  badgeName: string;
  since: string;         // server ISO time the link dropped
};
```

- The link drops → add a warning, broadcast `game.hardware.changed`
  (`{ gameId, faults, warnings }`), start the timer.
- It reconnects within 5 s → remove the warning, broadcast again. The game
  never paused.
- The timer runs out → the warning becomes a `badge-lost` fault and the game
  pauses.

Warnings are in memory only; they are not stored on the game.

#### As built (step 6)

- One pass (`HardwareWatchService.refresh`) reads every `lobby` / `active` /
  `paused` game with its bindings (`listWatchedGames`) and works out each
  game's live faults and warnings. It runs when a slot's health changes
  (link, `nfcStatus`, `nfcError`, or a station posting again after 90 s),
  after every game state change, and every 10 s (`controller-lost` and new
  bindings produce no event). Passes run one at a time, so a game is paused
  once.
- `game.hardware.changed` is sent only when a game's faults or warnings
  change.
- A badge has at most one fault, the worst: `controller-lost` (its old
  status says nothing), then `badge-lost`, then NFC. NFC counts only while
  the link is `connected`.
- A station not seen since the server started is not `controller-lost`: it
  has had no chance to report.
- **Start anyway / Resume anyway** (`ignoreHardware`) acknowledges the
  current faults, so the next pass doesn't pause the game straight back. A
  new fault, or one that clears and comes back, pauses it again.
- While paused, each change updates `pause.faults` (`updatePauseFaults`):
  new faults are added, fixed ones get `recoveredAt`, one that comes back
  is open again. The game never resumes by itself.
- `game.paused` to stations carries `reason` (`referee` / `hardware`).
- **Which badges count** (step 7): in the `lobby` every bound badge (the
  referee fixes them before anyone joins); in an `active` or `paused` game,
  and for the Start / Resume 409, only badges that **joined**. A station binds
  its whole roster, so a slot that never joined is bound but never pauses
  the game (`badgesThatCount`).

### 4.3 Pausing

`GameFlowController.applyGameState` is private. Mirror the
`roundFlow.setAutoEnd(...)` pattern: the controller calls
`hardwareWatch.setAutoPause(async (gameId, faults) => ...)` in its
constructor, and the callback runs `applyGameState(gameId, 'paused')` and
stores the reason.

Store the reason on the game so it survives a reload and shows what happened
even after the badge recovers:

```ts
// Game model
pause: {
  reason: 'referee' | 'hardware',
  at: Date,
  faults: [{ kind, stationName, badgeName, detail, detectedAt, recoveredAt }],
} | null
```

Cleared on resume. Include `pause` in `getGameDetail` / the play view.
A referee pause stores `{ reason: 'referee', faults: [] }`; games paused
before this field read `pause` as `null`.

### 4.4 Paused means paused

- Add `paused: 'game.paused'` to `controllerEventForState`, and send
  `game.resumed` when going `paused → active` (today that sends
  `game.started`, which re-opens the first round on the Zero side; check
  `applyGameState` doesn't open another question on resume — it only should
  when no round is open).
- `submitGuess`: reject unless the game is `active` (409). This is the
  backstop for old firmware that ignores `game.paused`.
- An open round stays open while paused (don't close it — that would score
  everyone who hadn't tapped as wrong). `RoundFlowService.onGameState`
  already cancels pending countdowns on `paused`.
- `QuestionCloser` timeouts: there are none. A round closes when everyone
  has answered or the referee closes it, so nothing runs down while paused.
- Resume keeps the game's `startedAt`. It used to reset it, and scores only
  count guesses after `startedAt`, so a pause wiped the score so far.
- The referee can't open a round while paused (409); closing one is allowed.
  The Zero holds every `GAME:*` while paused and re-syncs on `game.resumed`.
- Rounds that open by themselves (Leitner, `autoAdvance`): Resume counts
  down into the next round, or, when the pause came during the final
  round's reveal, finishes the reveal and ends the game.

### 4.5 Starting and resuming with a fault

Same pattern as `cardSlotProblem` on Start Game:

- `POST /games/:id/state { state: 'active' }` returns **409** with
  `{ error, hardwareFaults: HardwareFault[] }` when a bound badge has a live
  fault (from `lobby` → Start, and from `paused` → Resume).
- The body accepts `ignoreHardware: true` for the referee's "Start anyway" /
  "Resume anyway" (e.g. the player has a working phone fallback, or the
  referee removed the player and wants to go on).

### 4.6 Swapping a player to a spare badge

`POST /games/:gameId/badge-swaps` (referee only):

```json
{ "fromBadgeName": "purple", "toBadgeName": "spare-1", "toStationName": "white" }
```

The pieces already exist: `PlayerRepository.bindPlayer` takes a `reason`
(`replacement`), ends the old badge's binding, and refuses another student on
a Leitner game. xAPI already copes with one player on several badges
(`statement-builder.ts`). The swap, in one transaction:

1. Check the spare: live, `nfcStatus === 'ok'`, and not bound to another
   live game.
2. Add a `PairBinding` for the spare (joined, same as the broken badge) on
   its station. If that station isn't bound to the game yet, bind it.
3. `bindPlayer({ badgeName: toBadgeName, playerId, reason: 'replacement' })`
   for the player on the broken badge.
4. Remove the broken badge's `PairBinding`, so its faults no longer belong
   to the game and Resume becomes possible.
5. Broadcast `bindings.changed` and send the spare's station the current
   game state (`game.paused`, plus the open question), so its Zero syncs the
   badge through `_sync_badge_game_state`.

Mark the fault `resolvedBy: 'swap'` in `pause.faults`.

**Scores.** `getGameScores` groups guesses by `badgeName`, so a swapped
player's score would split across two badges. Group by the player's
bindings instead (badge + time window, as the xAPI builder already does), or
move the score across on swap. Decide while building step 7; grouping by
player is the cleaner fix.

`GET /games/:gameId/spare-badges` lists the badges that qualify for step 1,
for the modal's picker.

#### As built (step 7)

- **Scores follow the badge, not the player.** Many class-game badges have no
  player bound, so grouping by player would still split their score. Instead
  the spare's `PairBinding` gets `replacesBadgeNames` (the broken badge, plus
  any it replaced). Scores, round results, "has everyone answered" and the
  answer status count the old badge's guesses as the spare's, and a replaced
  badge put back by a roster sync is not a second player. The field is
  cleared whenever a station binds the badge, so it never carries into
  another game.
- A spare that answers a round the player already answered on the broken
  badge is refused (409, `AlreadyAnsweredError`).
- A spare qualifies when it's connected to a live controller, `nfcStatus` is
  `ok`, and it's bound to no game still being played, or to this game
  without having joined (a station binds its whole roster).
- The player binding moves with `reason: 'replacement'`. A Leitner game whose
  student was never bound binds them to the spare.
- Both stations get a `controller.welcome` snapshot (`sendBindingSnapshot`),
  so each Zero re-syncs which badges are playing.
- **Remove player**: `DELETE /games/:gameId/badges/:badgeName` (referee).
  Guesses stay, the player binding ends, the fault is marked
  `resolvedBy: 'removed'`, and the round closes if everyone left has
  answered. Refused on a Leitner game.
- `paused → completed` is allowed, for the dialog's End game.

### 4.7 Events

| Event | To | Payload |
| --- | --- | --- |
| `status.changed` | dashboard | + `nfcStatus`, `nfcError` |
| `game.state.changed` | dashboard | + `pause` when state is `paused` |
| `game.hardware.changed` | dashboard | `{ gameId, faults, warnings }` (current, live faults and grace-period warnings for that game) |
| `game.paused` | bound stations | `{ gameId, reason, serverTime }` |
| `game.resumed` | bound stations | `{ gameId, serverTime }` |
| `bindings.changed` | dashboard | existing event, also sent after a swap |

Add `GET /games/:id/hardware` returning the current faults and warnings, so
the referee panel can load them on open without waiting for an event.

---

## 5. Client

### 5.1 NFC on the badge card

In `BadgesView.tsx` `StationSlotCard`, the top-right status text
(`SLOT_STATUS_LABELS`: "connected", "scanning", ...) duplicates what
`BleConnectionRow` already draws. Replace it with an **NFC icon** in the same
place, which sits above the `ClientBadgeIcon` (the star in a box) at the end of
the row:

| `nfcStatus` | Icon (lucide `Nfc`) | Title / aria-label |
| --- | --- | --- |
| `ok` | `Nfc`, `text-primary` | "NFC reader working" |
| `failed` | `Nfc` red with a slash overlay, pulsing | "NFC reader stopped responding (EIO)" |
| `missing` | `Nfc` red with a slash overlay | "NFC reader not found at startup" |
| `unknown` | `Nfc`, `text-muted-foreground/60` | "NFC status unknown (badge firmware too old)" |
| badge not live | hidden | — |

Keep the non-connected labels ("scanning", "not connected") as the
`BleConnectionRow` aria-label only; they are already shown by its middle icon.

Add `nfcStatus` / `nfcError` to `StatusChangedEvent` in `badge-stations.ts`.

**Badge name colour.** The badge name tells the referee how the badge is
doing at a glance, on the badge card and on the referee's `PlayerChip`s:

| Badge state | Name colour |
| --- | --- |
| Healthy | as today |
| Warning: link dropped, within the 5 s grace period | orange (`text-orange-600`, `dark:text-orange-400`), with a title "Lost contact with the controller — reconnecting…" |
| Fault (NFC failed / missing, badge lost, controller lost) | red (`text-destructive`) |

The Badges page works this out from the slot's own status (a slot that was
`connected` and dropped less than 5 s ago is orange). The referee screen uses
the `warnings` and `faults` from `game.hardware.changed`.

The card is exported from `BadgesView.tsx` as `BadgeSlotCard` so the modal
can reuse it unchanged; `game`, `nfcCardMap` and `versionInfo` are optional
there. The health rules live in `badge-stations.ts` (`slotHealth`,
`BADGE_HEALTH_NAME_CLASS`, `badgeHealthTitle`, `BADGE_LOST_GRACE_MS`) so the
referee's player chips (step 8) colour names the same way. A slot remembers
`droppedAt` when a live link drops; a slot that never connected is not a
fault.

### 5.2 Hardware problem modal

New `client/src/app/views/components/HardwareProblemDialog.tsx`, built on
`shared/dialog.tsx`:

- Title: **Game paused — hardware problem** (active→paused) or
  **Badge problem** (lobby).
- One row per fault: the reused badge card on the left (live, so the referee
  sees the NFC icon turn green or the BLE link come back), and the reason on
  the right in plain words:
  - `nfc-failed`: "Purple's NFC reader stopped responding. Check the cable
    between the badge and the reader."
  - `nfc-missing`: "Purple's NFC reader wasn't found when the badge started.
    Check the cable, then restart the badge."
  - `badge-lost`: "Purple's badge lost its connection to the controller.
    The battery may be flat."
  - `controller-lost`: "Controller *white* stopped reporting. It may be off or
    offline."
- A recovered fault shows a green "Fixed" chip and stays in the list until
  the dialog closes. A swapped one shows "Swapped to *spare-1*".
- Per row:
  - **Swap badge** opens a picker of spare badges
    (`GET /games/:id/spare-badges`), each shown as its badge card so the
    referee can see it's live with a green NFC icon. Choosing one calls
    `POST /games/:id/badge-swaps`. If there is no spare, the button says
    "No spare badge" and is disabled.
  - **Remove player** (existing participant removal). Not offered on a
    Leitner solo game: removing its only player leaves nothing to play, so
    it offers Swap badge and End game only.
- Footer:
  - **Resume** (enabled when every fault is fixed, swapped or removed),
  - **Resume anyway** (with the faults still open; sends `ignoreHardware`),
  - **End game**.
  In the lobby: **OK**; the rows still offer Swap badge and Remove player.
- The same dialog works for Leitner solo games, which pause like any other
  game.

### 5.3 Referee screen

In `GameRefereePanel.tsx` (and `GamePlayView.tsx`, which shows the paused
banner):

- Load `GET /games/:id/hardware` on mount and listen for
  `game.hardware.changed` / `game.state.changed`.
- Open the dialog when:
  - the game becomes `paused` with `pause.reason === 'hardware'`,
  - the game is `lobby` and a new fault appears (including right after
    **Open for Joining**, when a bound badge already has a fault),
  - Start / Resume returns 409 with `hardwareFaults`.
- Once dismissed, keep a warning chip next to the state badge
  ("⚠ 1 hardware problem") that reopens it, so the referee isn't trapped in
  a modal.
- The paused banner says *why*: "Paused: Purple's NFC reader stopped
  responding" instead of only "Paused".
- Mark the affected `PlayerChip`s with the same NFC-off / link-off icon, and
  colour the badge name orange or red as in 5.1. An orange warning doesn't
  open the modal; it only becomes a modal if it turns into a fault.
- Leitner solo games show their referee view through the same panel, so
  they get all of the above.

#### As built (step 8)

- `useGameHardware` (GET `/hardware`, `game.hardware.changed`, live
  `status.changed` for the badge cards), `HardwareProblemDialog`, and
  `hardware-faults.ts` for the wording (`faultExplanation`, `pauseSummary`)
  and the chips' health (`badgeHealthInGame`).
- The dialog opens once per hardware pause (keyed by `pause.at`), on a new
  lobby fault, and on a Start / Resume 409. After a refused Start it offers
  **Start game** / **Start anyway** next to OK.
- The "⚠ N hardware problems" chip counts live faults of the badges that
  count, and reopens the dialog.
- The paused banner in `GamePlayView` reads "Paused: Purple's NFC reader
  stopped responding (+1 more)", amber for a hardware pause.

---

## 6. Steps

Each step is shippable on its own and keeps old firmware working.

| # | Step | Where |
| --- | --- | --- |
| 1 ✅ | **Paused means paused**: `game.paused` / `game.resumed` events, `submitGuess` rejects unless `active`, Zero + Pico handle `paused`, no new question on resume | `game-flow.controller.ts`, `game-data.repository.ts`, `emoji-os-zero.py`, `emoji-os-pico.py` |
| 2 ✅ | **Pico NFC health**: probe, re-init, `HW:` reports, error spam removed, cross-out glyph | `emoji-os-pico.py` |
| 3 ✅ | **Zero relays health**: parse `HW:`, `nfcStatus` / `nfcError` in status posts, immediate post on change, frozen-Pico watchdog | `emoji-os-zero.py` |
| 4 ✅ | **Server status**: schema + DTOs + broadcast | `badge-state.service.ts` |
| 5 ✅ | **Badge card NFC icon**: replace status text, orange / red badge name, extract reusable card | `BadgesView.tsx`, `badge-stations.ts` |
| 6 ✅ | **Fault rules + auto-pause**: `HardwareWatchService`, `onSlotStatusChanged`, grace-period warnings, `pause` on the game model, `game.hardware.changed`, `GET /games/:id/hardware`, 409 on Start / Resume; class and Leitner games | `server/src/games/`, `game-flow.controller.ts`, `models.ts` |
| 7 ✅ | **Badge swap**: `POST /games/:id/badge-swaps`, `GET /games/:id/spare-badges`, `DELETE /games/:id/badges/:badgeName`, scores carried over by `replacesBadgeNames` | `hardware.controller.ts`, `player.repository.ts`, `game-data.repository.ts` |
| 8 ✅ | **Referee modal**: `HardwareProblemDialog` with Swap badge / Remove player, spare picker, warning chip, orange / red player chips, paused banner reason | `GameRefereePanel.tsx`, `GamePlayView.tsx` |
| 9 | **Docs**: update `real-time-game/next-steps.md` and the logging section in `rainbow-connection/python/emoji-os/project/multiplayer-mode.md` with the `HW:` message and new events | docs |

## 7. Tests

Server (Jest):

- `submitGuess` on a paused game → rejected, no guess stored.
- `paused` sends `game.paused` to bound stations; Resume sends `game.resumed`
  and does not open a second round.
- `HardwareWatchService`:
  - `nfc-failed` on a bound badge in an `active` game → game `paused`, reason
    `hardware`, fault stored.
  - same on an unbound badge, or a badge in another game → nothing.
  - `nfcStatus: unknown` / missing field → never a fault.
  - link drop → warning broadcast at once, no pause.
  - link back within the grace period → warning removed, no pause.
  - link still down after the grace period → `badge-lost` fault, game paused.
  - stale station (no status for 90 s) → `controller-lost`.
  - fault in `lobby` → `game.hardware.changed`, state unchanged.
  - fault in an active Leitner solo game → paused, same as a class game.
  - recovery while paused → fault gets `recoveredAt`, game stays paused
    (never resumes by itself).
- Start / Resume with a live fault → 409 with `hardwareFaults`; with
  `ignoreHardware: true` → 200.
- Badge swap:
  - moves the player (`PlayerBinding` with `replacement`) and the joined
    `PairBinding` to the spare, removes the broken badge, then Resume is
    allowed.
  - refuses a spare that isn't live, has NFC not `ok`, or is in another game.
  - on a Leitner game, works for its student.
  - the player's score is the same before and after the swap.

Client:

- Badge card shows the right NFC icon for each `nfcStatus` and none when
  the badge isn't live; the "connected" text is gone.
- Badge name turns orange on a warning and red on a fault, on the badge
  card and the referee's player chip.
- Dialog opens on `game.state.changed → paused` with a hardware reason;
  Resume is disabled until every fault is fixed, swapped or removed.
- Swap badge lists only qualifying spares; a Leitner game offers no Remove
  player.

Hardware (add to `docs/manual-tests.md`):

- [ ] Boot a Pico with the RFID cable unplugged → badge card shows NFC
      missing; Open for Joining with that badge bound → modal.
- [ ] Start a game, unplug the RFID cable mid-round → game pauses within
      ~6 s (2 probes × 3 s), modal names the badge, badge shows the
      cross-out glyph.
- [ ] Plug it back in → icon goes green within ~10 s, modal shows Fixed,
      Resume works and the open round continues.
- [ ] Pull a badge's battery mid-game → badge name turns orange at once,
      game pauses after 5 s, name turns red, modal says the badge lost its
      connection.
- [ ] Walk a badge out of range and back within 5 s → orange, then back to
      normal; the game never pauses.
- [ ] With a fault open, Swap badge to a spare on another station → the
      spare shows the paused game, Resume works, the player's next tap on
      the spare scores for them.
- [ ] Same in a Leitner solo game.
- [ ] Power off the Zero mid-game → `controller-lost` within ~100 s.
- [ ] An old Pico (no `HW:`) plays a full game with no false pauses.

## 8. Limitations

- **Antenna faults.** A chip that answers I2C but whose antenna is
  disconnected looks healthy. A later step could read the RF field / antenna
  gain registers, or flag a badge that never taps across several rounds while
  others do. Not in this plan.
- **Controller loss is slow.** It relies on the 40 s liveness post and the
  90 s stale window. If that's too slow for games, lower
  `STATUS_LIVENESS_POST_S` while a game is `active`, or use the Zero's
  WebSocket closing as the signal (the server sees the socket drop at once).
- **The buzzer shares the bus.** The PiicoDev buzzer is daisy-chained on
  the same I2C0 bus. A bus fault silences it too; that's fine, but if the
  buzzer init succeeded and RFID probes fail, the fault is in the RFID module
  rather than the cable to the Pico. Worth putting in `nfcError` later.

## 9. Decisions

1. **No auto-resume.** The referee always resumes, even once every fault is
   fixed.
2. **5 s grace period for a lost badge.** During it the badge name turns
   orange on the badge card and the referee's player chip; after it, the game
   pauses and the name turns red.
3. **Swap to a spare badge** is offered in the modal alongside Remove player
   (4.6, 5.2).
4. **Leitner solo games pause** like class games, with the same modal and
   the badge swap. They don't offer Remove player.
