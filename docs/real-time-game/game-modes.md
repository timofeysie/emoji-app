# Game modes — controller and badge topologies

This document describes the two supported topologies for pairing a Pi Zero
controller with one or more Pico badge devices. Both topologies share the same
server data model; the differences are in BLE connection management on the Zero
and in how the dashboard groups and labels badge activity.

---

## Mode 1 — Standard pair (one controller, one badge) ✅ current

### Standard pair overview

One Raspberry Pi Zero controller is permanently paired to exactly one Pico
badge. This is the baseline topology for the current demo.

```text
┌─────────────────────────┐      BLE      ┌────────────────────────┐
│  Pi Zero controller     │ ◀────────────▶ │  Pico badge            │
│  PAIR_NAME = "green"    │               │  PAIR_NAME = "green"   │
│  controllerId = "zero-1"│               │  badgeId = "badge-aa…" │
└─────────────────────────┘               └────────────────────────┘
          │
          │ REST + WebSocket
          ▼
    emoji-app server
```

### Standard pair identity

| Field | Holds | Example |
| --- | --- | --- |
| `pairName` | Controller / station name (shared config) | `"green"` |
| `controllerId` | Zero's logical id (set in `emoji-os-zero.py`) | `"zero-living-room"` |
| `badgeId` | Pico's MAC-derived address (unique per chip) | `"badge-88-a2-9e-4c-8c-7f"` |

`pairName` is the human-facing label on the dashboard. `badgeId` is the
physical device identifier — it is already unique even in this 1:1 mode and
is carried on every server event.

### Standard pair configuration

Both devices share the same `pair_config.py`:

```python
PAIR_NAME = "green"
```

The Zero scans for a BLE peripheral advertising as `Pico-Client-green`. The
Pico only accepts the connection when the Zero sends `PAIR:green` and replies
`PAIR_OK:<VERSION>`.

### BLE connection lifecycle

```text
Zero boots → scans for "Pico-Client-green" → connects → sends "PAIR:green"
Pico replies "PAIR_OK:0.3.2" → Zero marks connected → heartbeat loop starts
```

One `BleakClient` instance. If the connection drops the Zero reconnects with
backoff.

### Server state

- `POST /api/status` — Zero posts `pairName`, `controllerVersion`, `picoVersion`,
  `batteryLevel`, `badgeId`, `bleStatus`.
- One station card appears on the dashboard, labelled by `pairName`, with a
  single badge slot.
- `submitGuess` carries `pairName` (and `badgeName`, which equals `pairName`
  in Mode 1).

### Current limitations

- One badge per station. If the physical Pico is swapped, the `badgeId` changes
  but `pairName` stays stable.
- For more than one badge on a station, use Mode 2 below. Mode 1 is the same
  code path with a one-name roster.

---

## Mode 2 — Multi-badge station (one controller, N named badges) ✅ implemented

Implementation plan and as-built notes:
[`multi-badge-plan.md`](./multi-badge-plan.md). Hardware verification is
tracked in that plan's Milestone 7 and Milestone 8 checklists.

### Multi-badge station overview

One Pi Zero controller keeps simultaneous BLE links to **several Pico badges**.
Each Pico has its **own** `PAIR_NAME`; the Zero connects only to the names in
its `BADGE_NAMES` roster. **Each badge is a separate player**, keyed by its
`badgeName`: each has its own binding, join, guess per question, score row,
and winner / loser outcome. This is not a team mode.

Badges can be buttonless. The Zero is the only input device: emoji choices,
join, and readiness all come from the Zero. The referee binds the station
once and one `KEY1` join covers every connected badge, but the server records
each badge as its own player.

```text
┌──────────────────────────────┐  BLE  ┌──────────────────────────────┐
│  Pi Zero controller          │ ◀────▶ │  Pico PAIR_NAME = "green"    │
│  PAIR_NAME   = "green"       │  BLE  ├──────────────────────────────┤
│  BADGE_NAMES = ["green",     │ ◀────▶ │  Pico PAIR_NAME = "green-2"  │
│    "green-2", "green-3"]     │  BLE  ├──────────────────────────────┤
│                              │ ◀────▶ │  Pico PAIR_NAME = "green-3"  │
└──────────────────────────────┘       └──────────────────────────────┘
          │
          │ REST + WebSocket (pairName = "green")
          ▼
    emoji-app server
```

### Multi-badge station identity

| Field | Holds | Example |
| --- | --- | --- |
| `pairName` / `stationName` | Controller / station id. WS room, referee bind target, roster owner. Not a player | `"green"` |
| `badgeNames` | Ordered roster from the Zero's `BADGE_NAMES` (dashboard slot order) | `["green", "green-2", "green-3"]` |
| `badgeName` | One roster slot; equals that Pico's `PAIR_NAME`. The player key: binding, join, readiness, guess, score | `"green-2"` |
| `badgeId` | Pico MAC-derived id. Diagnostics only | `"badge-aa-bb…"` |
| `controllerId` | Zero's logical id | `"zero-1"` |

`badgeName` is the stable badge identity. `badgeId` changes if a Pico is
swapped, so nothing is keyed on it. In Mode 1 the only badge's name equals
`PAIR_NAME`, so the station and the player share one name. Badge names must
be unique across all stations; binding a station whose roster name belongs
to another live station returns `409`.

### Multi-badge station configuration

Only the Zero file has a roster:

```python
# Zero pair_config.py
PAIR_NAME = "green"
BADGE_NAMES = ["green", "green-2", "green-3"]
```

Each Pico gets its own name, which must appear in that roster:

```python
# Pico pair_config.py
PAIR_NAME = "green-2"
```

Omitting `BADGE_NAMES` (or leaving it empty) is Mode 1: the roster is
`[PAIR_NAME]`. Names are case-sensitive. Keep them short; the Pico truncates
long `Pico-Client-<PAIR_NAME>` advertising names.

### Multi-badge BLE connection lifecycle

```text
Zero boots → logs PAIR_NAME and BADGE_NAMES
           → posts status "scanning" for every roster name (empty slots appear)
           → one scan for every unmatched Pico-Client-<badgeName>
           → connects matches one at a time
           → sends PAIR:<badgeName> to each, waits for PAIR_OK:<version>
           → syncs a late badge to the current GAME:* state
           → rescans periodically to fill empty slots
```

- Scans are serialized (BlueZ rejects overlapping scans).
- A Pico whose name is not in the roster is never connected.
- A drop on one badge reconnects only that slot.
- Every 5 s the Zero sends each badge an acknowledged `STATUS` heartbeat.
  Two missed in a row (3 s timeout each) count as a drop, even when
  Bluetooth hasn't noticed yet, so a badge that loses power is reported
  `disconnected` within about 15 s
  (see [Hardware problems](#hardware-problems)).
- Plan for 2–4 badges per Zero on the first hardware pass; a connect that
  fails past the BLE budget leaves that slot **not connected**.

### Multi-badge game flow

| Controller event | Badge result |
| --- | --- |
| Emoji selection on the Zero | `MENU:POS:NEG` written to every connected badge; one `POST /api/emoji` for the station |
| Referee binds the station `pairName` | Server creates one player binding per roster badge |
| `game.opened` | Every connected badge shows `GAME:lobby` |
| `KEY1` join (`POST /api/games/:id/join` with `badgeNames`) | Every connected badge joins as a player and shows `GAME:lobby_joined` |
| Badge connects while the station is joined | The Zero auto-joins that badge and sends it the current `GAME:*` command |
| Question open / closed, ready prompt | Every connected badge gets the matching `GAME:*` |
| `question.result` | Each badge shows its own correct / wrong |
| `game.ended` | Each badge shows its own winner / loser |

NFC: any connected badge can scan. The Zero posts the guess with the station
`pairName` and the scanning badge as `badgeName` (the player):

```json
{
  "gameId": "…",
  "questionId": "…",
  "pairName": "green",
  "badgeName": "green-2",
  "cardUid": "…",
  "slotLabel": "B"
}
```

The server keeps one guess per badge per question. A scan from a sibling
badge is that badge's own guess; a repeat scan from the same badge is
rejected. The question closes automatically once every joined player has
guessed, so an unpowered roster badge does not hold it open. `nfc.tagged`,
`question.result` rows, and scores carry `badgeName` (the player) and
`stationName`.

### Multi-badge server and dashboard

- `POST /api/status` carries `badgeName` and `badgeNames` (one post per slot).
- `GET /api/badges` returns a `stations[]` view: one station per `pairName`
  with one slot per roster name, including never-connected names.
- The Badges view renders a **station card** (controller version, battery,
  `n/m badges`, and a `Joined x/m · answered y/x` summary) with one slot per
  roster name. Each slot shows its own joined state, NFC chip
  (`NFC · B`), and result.
- The referee panel binds the station `pairName` once and shows
  `n/m badges` on the invite list. Bound players are grouped under their
  station, each with its own joined / ready chip.
- Player views, scores, the guess chart, and `question.result` have one row
  per badge, with a station subtitle when it differs from the badge name.

### Multi-badge Pico changes

None. Each Pico advertises `Pico-Client-<PAIR_NAME>`, accepts only
`PAIR:<PAIR_NAME>`, applies emoji and `GAME:*` writes, and notifies
`TAG:<uid>`. All coordination happens on the Zero.

### Use cases

| Use case | Badges per controller | Notes |
| --- | --- | --- |
| Individual player station | 1 | Mode 1 |
| Learning-sport station with buttonless badges | 2–4 | Mode 2 |
| Several players sharing one controller | 2–4 | Mode 2; one score per badge |
| Larger sets | 5+ | Limited by the Zero's concurrent BLE connections |

A team mode (several badges sharing one team score) is not implemented. It
may be added later as a separate mode.

---

## Game flow — Zero controller and React app

This section describes the end-to-end operational flow for a single game
session, combining the physical Zero/Pico station with the React web app.

### Button map (Zero display HAT)

The Waveshare 1.44" display HAT has a 5-way joystick and three side buttons.

| Control | Action |
| --- | --- |
| **KEY2** | In `none` state → enter `start`; in `start` state → cycle menu (0→1→2→3→0); in `choosing` → confirm selection + animate; in game/fullscreen mode → exit to menu select (does not join) |
| **Joystick CENTER** | In `start` state → enter `choosing` with pos=1; in `choosing` → redraw |
| **Joystick UP** | In `choosing` → move pos up (cycles 1→2→3→4→1) |
| **Joystick DOWN** | In `choosing` → move pos down |
| **Joystick LEFT/RIGHT** | Navigate within choosing mode |
| **KEY1** | Positive emoji selection; in the game lobby → join; between rounds → ready |
| **KEY3** | Negative emoji selection; in the game lobby → remain unjoined; between rounds → wait |

### Navigating to game mode

The game mode slot is at **menu 3 (Others), pos 4**.

```text
Power on
  → state = "none"

Press KEY2
  → state = "start", menu = 0 shown

Press KEY2 (three more times)
  → menu cycles: 0 → 1 → 2 → 3 ("Other" highlighted)

Press CENTER
  → state = "choosing", pos = 1 (Others menu, first item)

Press Joystick UP (three times)
  → pos = 4 (the 'G' game mode slot is now the main emoji)

Press KEY2
  → confirm selection → animation → apply_selection() runs
  → game_mode_active = True
  → state = "none", pos = 0, neg = 0
  → display redraws with game status text
```

### Three-platform game-state display reference

The Zero receives game events from the server and relays `GAME:*` commands to
the Pico. The React column covers the player view, referee view, and dashboard
badge where they differ.

| State | Pico badge (8×8 matrix) | Zero controller (LCD) | React app |
| --- | --- | --- | --- |
| Game mode standby (`mode`) | Capital white `G` | Capital white `G` | Referee lifecycle shows `ready`; dashboard badge uses the Gamepad icon |
| Lobby choice (`lobby`) | Yellow 4×4 centre; green 2×2 top-right; red 2×2 bottom-right | Same three shapes; `KEY1 JOIN  KEY3 NO` | Player view says the game is open for joining; referee pair chip says `waiting to join`; dashboard uses Door Open |
| Joined lobby (`lobby_joined`) | White 4×4 outline | White 4×4 outline | Referee pair chip says `ready to start`; dashboard uses Hand Platter |
| Game active (`active`) | Solid green 4×4 centre | Solid green 4×4 centre | Referee state is `active`; this state is brief because Start Game automatically opens round 1 |
| Question open (`question_open`) | Question mark; NFC polling active | Question mark | Player view reveals the round question and answer options; referee round is `open`; dashboard uses Message Circle Question |
| NFC reader down while a question is open | Question mark struck through by a red diagonal; taps can't be read | Question mark (the game pauses, see below) | Badge card shows a red, crossed-out NFC icon and a red badge name |
| Card scanned (`card_scanned`) | Green 4×4 outline while the guess response is pending | Holds the question or result display | Referee and dashboard receive `nfc.tagged`; the round closes automatically after every bound pair guesses |
| Correct (`correct`) | Blue filled circle | Blue filled circle | Dashboard and result UI use a blue Circle |
| Wrong (`wrong`) | Red X | Red X | Dashboard and result UI use a red X |
| Wrong try, keep trying (`wrong`) | Red X for 2 s, then the question mark again with NFC on | Red X for 2 s, then the question mark | Dashboard chip says `Trying again` |
| Too slow (`too_slow`) | Orange X for 3 s after another badge won the round, then the between-round display | Orange X for 3 s | Dashboard uses an orange X and an orange `Too slow` chip; the referee's round card says `Won by <badge>` |
| Between-round prompt (`ready_prompt`) | Green 2×2 top-right and red 2×2 bottom-right | White 2×2 centre; `KEY1 READY  KEY3 WAIT` | Player view says `Ready for round X?`; pair chips in player and referee views show `?` while awaiting a response |
| Ready for next round (`ready`) | Green 2×2 top-right | White 2×2 centre; `READY` | Pair chips show a green check and `ready` |
| Wait before next round (`wait`) | Red 2×2 bottom-right | White 2×2 centre; `WAIT` | Pair chips show a red X and `wait` |
| Next round waiting | Retains ready, wait, or prompt display | Retains ready, wait, or prompt display | Player view hides the question and says `Waiting for the referee to open the next round.` |
| All rounds complete (`rounds_complete`) | Solid yellow 4×4 centre without join/no corners | Solid yellow 4×4 centre; `ROUNDS COMPLETE` | Player view shows `Total rounds: X` and `Game complete`; referee can end the game |
| Paused by the referee (`paused`) | Two white pause bars; NFC off, melody and countdown stopped | Two white pause bars; `PAUSED: REFEREE` (yellow) | Player view banner says `Paused`; referee lifecycle shows `paused` |
| Paused for a hardware problem (`paused`, reason `hardware`) | Two white pause bars (a lost badge shows nothing; it is off or out of range) | Two white pause bars; `PAUSED: HARDWARE` (red) | Referee gets the **Game paused — hardware problem** dialog; the banner says why, e.g. `Paused: Purple's badge lost its connection`; the badge's name turns red |
| Game ended (`game_ended`) | Scrolls `DONE`, then goes dark | `GAME OVER` when no ranked outcome is available | Player view says the game ended; dashboard uses Sparkles |
| Winner (`winner`) | Fireworks animation | Fireworks animation | Dashboard uses Trophy and displays the winning score |
| Loser (`loser`) | Rain animation | Rain animation | Dashboard uses Eye Closed and displays the score |

### App (React) referee actions

The referee drives the game lifecycle from the React app. After Step 6, all of
these are available via the `GameDetailView` referee panel. Until Step 6 is
built, use direct API calls.

| Referee action | API call | Zero reacts | Pico reacts |
| --- | --- | --- | --- |
| Bind controller to game | `POST /api/games/:id/pairs { pairName }` | Immediately (if connected) and on every WS connect: receives `controller.welcome` with game snapshot | — |
| Open for joining (lobby) | `POST /api/games/:id/state { state: "lobby" }` | Shows yellow centre with green/red choices | Shows the same three shapes |
| Player presses KEY1 | Zero posts `POST /api/games/:id/join` | Shows white outline | Shows white outline |
| Start game | `POST /api/games/:id/state { state: "active" }` | Green square, then question mark | Green square, then question mark; round 1 opens automatically |
| Open a later round | `POST /api/questions/:qid/state { gameId, state: "open" }` | Shows question mark | Shows question mark and arms NFC |
| Player scans NFC card | Pico notifies `TAG:<uid>` → Zero posts `POST /api/guesses` | Shows correct or wrong | Shows correct or wrong; server closes the round after all bound pairs guess |
| Round closes | Automatic after all guesses, or referee posts `state: "closed"` | Shows `KEY1 READY  KEY3 WAIT` | Shows green/red corner choices |
| Player presses KEY1 / KEY3 | Zero posts `POST /api/games/:id/readiness` | Shows `READY` / `WAIT` | Shows the selected green / red corner |
| End game | `POST /api/games/:id/state { state: "completed" }` | Shows winner, loser, or `GAME OVER` | Fireworks, rain, or scrolling `DONE` |
| Pause | `POST /api/games/:id/state { state: "paused" }` | `PAUSED: REFEREE`; holds every `GAME:*` and emoji command | Pause bars; NFC off |
| Resume | `POST /api/games/:id/state { state: "active" }` (409 with `hardwareFaults` while a counted badge has a fault; `ignoreHardware: true` for **Resume anyway**) | Back to each badge's own state | Back to `?`, the answer, or the ready / wait prompt |
| Swap badge (hardware dialog) | `POST /api/games/:id/badge-swaps { fromBadgeName, toBadgeName, toStationName }` | The spare's Zero syncs it to `GAME:paused` | The spare badge shows pause bars; its score carries on from the broken badge |
| Remove player (hardware dialog) | `DELETE /api/games/:id/badges/:badgeName` | — | — |

### End-to-end sequence diagram

```text
Referee (app)              Server             Zero               Pico
     │                       │                 │                  │
     ├─ POST /games/:id/pairs ─►               │                  │
     │  { pairName }          │                 │                  │
     │                        │                 │                  │
     ├─ POST /games/:id/state ─►               │                  │
     │  { state: lobby }      ├── WS game.opened ──►              │
     │                        │                 ├── GAME:lobby ───►│
     │                        │                 │ join/no choices  │ join/no choices
     │                        │                 │                  │
     │         (user presses KEY1 on Zero)       │                  │
     │                        ◄── POST /games/:id/join ──          │
     │◄── WS controller.joined ┤                 ├── lobby_joined ►│
     │                        │                 │                  │
     ├─ POST /games/:id/state ─►               │                  │
     │  { state: active }     ├── WS game.started ──►             │
     │                        ├── auto-open round 1                │
     │◄── WS question.opened ─┤                 ├── question_open ►│
     │ player reveals round 1 │                 │ ? glyph          │ ? glyph
     │                        │                 │                  │
     │      (player scans NFC card on Pico)      │                  │
     │                        │                 ◄── BLE TAG:uid ───
     │                        ◄── POST /guesses ──                 │
     │◄── WS nfc.tagged ──────┤                 │                  │
     │                        ├── all pairs guessed: close round   │
     │◄── WS question.closed ─┤                 ├── ready_prompt ─►│
     │ Ready for round 2?     │                 │ KEY1/KEY3        │ green/red
     │                        │                 │                  │
     │       (user presses KEY1 ready)            │                  │
     │                        ◄── POST /games/:id/readiness ────── │
     │◄── readiness.changed ──┤                 ├── GAME:ready ──►│
     │ pair chip: ready       │                 │                  │ green corner
     │                        │                 │                  │
     ├─ POST /questions/:q/state►              │                  │
     │  { state: open }       ├── WS question.opened ──►          │
     │ player reveals round 2 │                 ├── question_open ►│
     │                        │                 │                  │ ? glyph
     │                        │                 │                  │
     ├─ POST /games/:id/state ─►               │                  │
     │  { state: completed }  ├── WS game.ended ──►               │
     │                        │                 ├── winner/loser ─►│
     │ scores + outcome       │                 │ outcome animation│ outcome animation
```

### Current implementation notes

- Start Game automatically opens only the first round, and only if that
  round is `closed`. New rounds start as `draft`, so on a game's first run
  the referee opens round 1. After Play Again or Restart, rounds are reset
  to `closed` and open automatically (see `../games/game-flow.md`).
- Later questions stay hidden from the player view until the referee opens them.
- The server automatically closes a round after every joined player submits a
  guess.
- **Only one correct** (on for new games): the first correct scan wins the
  round and closes it (reason `first_correct`). Other badges' scans are refused
  with 409 `round_won`, and badges that never scanned get the orange X.
  **Keep trying** (off by default): a wrong scan doesn't use up the badge's
  answer. See [only-one-correct-answer-option.md](./only-one-correct-answer-option.md).
- Ready and wait responses are persisted on `pairBindings` and broadcast to the
  player and referee views.
- Only one question can be open at a time.

### Hardware problems

If a badge's NFC reader stops working, or a controller loses its badge,
while a game is running, the game pauses itself and the referee sees why.
This works the same in every mode, for class games and Leitner games.
Design and as-built notes:
[`../hardware/hardware-failures.md`](../hardware/hardware-failures.md).

| Problem | Who notices | How fast |
| --- | --- | --- |
| NFC reader missing when the badge starts | Badge (reader not found at boot) | At once |
| NFC reader stops working | Badge (probes the reader every 3 s) | About 6 s (two failed probes) |
| Badge loses power or goes out of range | Controller (Bluetooth drop, or two missed heartbeats) | About 15 s, then a 5 s grace period |
| Badge frozen, Bluetooth still up | Controller (no `HW:` report from the badge for 15 s) | About 15 s |
| Controller off or offline | Server (no status from the station for 90 s) | About 90 s |

What happens depends on the game state:

- **`active`**: the game pauses with reason `hardware`. Badges show pause
  bars, taps don't count, and the referee gets the
  **Game paused — hardware problem** dialog.
- **`lobby`**: nothing pauses; the referee gets a **Badge problem**
  dialog, so they can fix it before **Start Game**. Start is refused (409)
  until it is fixed, unless the referee chooses **Start anyway**.
- **`paused`**: the dialog's list stays up to date. A fixed badge shows
  **Fixed**.

Which badges count: in the lobby, every badge bound to the game. Once the
game is playing, only badges that **joined**. A spare badge on the station
that never joined can fail without pausing anything; it still shows on the
Badges page.

A badge whose link drops turns **orange** on the Badges page and the
referee's player chips. If it reconnects within 5 s, nothing else happens.
After that it turns **red** and the game pauses.

The game **never resumes by itself**, even once every fault is fixed, so the
room knows when play starts again. The referee can:

- fix the badge (reseat the reader cable, charge or restart the badge) and
  press **Resume** once every row shows **Fixed**,
- **Swap badge**: move the player to a spare badge that is connected and has
  a working reader. The score carries over,
- **Remove player** (class games only): their earlier guesses stay,
- **Resume anyway**: carry on with the fault still open,
- **End game**.

---

## Comparison summary

| Aspect | Mode 1 | Mode 2 |
| --- | --- | --- |
| Badges per controller | 1 | Roster of N (2–4 tested target) |
| `pairName` meaning | Controller + badge station (one player) | Controller station (not a player) |
| Player key | `pairName` (equals the badge name) | `badgeName`, one player per badge |
| Individual badge id | Not needed | `badgeName` (roster slot); `badgeId` diagnostic |
| Zero config | `PAIR_NAME` only | `PAIR_NAME` + `BADGE_NAMES` |
| Pico config | Same `PAIR_NAME` as the Zero | Own `PAIR_NAME`, listed in `BADGE_NAMES` |
| Zero BLE clients | 1 | One per connected roster name |
| Referee bind / `KEY1` join | Once per `pairName` | Once per station; expands to every badge |
| Guess / score / outcome | One per `pairName` | One per badge |
| Guess payload | `pairName` | `pairName` + `badgeName` |
| Dashboard | One-slot station card | Station card with one slot per roster name |
| Pico code changes | None | None |

---

## State Reference

A unified, at-a-glance list of the game states. The graphic is the shared
badge and controller display; see the
[three-platform reference](#three-platform-game-state-display-reference) for
per-device detail.

| Index | State | Unified graphic | Description (non-technical) |
| --- | --- | --- | --- |
| 1 | `mode` | White `G` | The station is in game mode and waiting for a game. |
| 2 | `lobby` | Yellow centre square, green and red corners | A game is open; the player chooses to join or sit out. |
| 3 | `lobby_joined` | White square outline | The player has joined and is waiting for the game to start. |
| 4 | `active` | Solid green square | The game has started; the first round is about to open. |
| 5 | `question_open` | Question mark | A question is live; the player scans a card to answer. |
| 5a | `question_open`, NFC down | Question mark struck through in red | A question is live, but this badge's card reader isn't working, so taps won't count. The game pauses straight after. |
| 6 | `card_scanned` | Green square outline | The answer is in and being checked. |
| 7 | `correct` | Blue circle | The answer was right. |
| 8 | `wrong` | Red X | The answer was wrong. |
| 9 | `ready_prompt` | Green and red corners | The round is over; the player says whether they are ready for the next one. |
| 10 | `ready` | Green corner | The player is ready for the next round. |
| 11 | `wait` | Red corner | The player wants to wait before the next round. |
| 12 | Next round waiting | Keeps the ready, wait, or prompt graphic | Everyone is waiting for the referee to open the next round. |
| 13 | `rounds_complete` | Solid yellow square | All rounds are finished; waiting for the referee to end the game. |
| 14 | `paused` | Two white pause bars | The referee has paused the game. Taps don't count until it resumes. |
| 14a | `paused` (hardware) | Two white pause bars; `PAUSED: HARDWARE` on the controller | A badge or controller has a problem (card reader down, badge lost, controller offline), so the game paused itself. It waits for the referee to fix it and resume. |
| 15 | `game_ended` | `DONE` / `GAME OVER` | The game is over with no win or loss to show. |
| 16 | `winner` | Fireworks | The player won. |
| 17 | `loser` | Rain | The player did not win. |

## Referee states

When a group plays together, the referee uses a hand signal and a spoken call,
the way sports officials do, so that everyone moves to the next step together.
The signal goes with the matching app action; the app changes the game state,
and the signal tells the players in the room what just happened. Index numbers
match the [State Reference](#state-reference) table.

| Index | State | Referee signal | Call | App action | Inspired by |
| --- | --- | --- | --- | --- | --- |
| 2 | `lobby` | Arm raised, open palm, then sweep it toward the players | "Players, take your places!" | Open for joining | Soccer referee calling the teams onto the pitch |
| 4 | `active` | One short whistle, then point straight ahead | "Play ball!" | Start game | Baseball umpire starting play; soccer kick-off |
| 5 | `question_open` | Both hands toss upward | "Question up!" | Open round | Basketball tip-off |
| 7 / 8 | `correct` / `wrong` | Correct: both arms straight up. Wrong: arms crossed and uncrossed low in front | "Good!" / "No!" | None (automatic) | Rugby try; American football incomplete pass |
| 9 | `ready_prompt` | Point to each player in turn | "Ready?" | Close round (or automatic) | Boxing referee checking each corner before a round |
| 11 | `wait` | Open palm held out toward the waiting player | "Hold." | None (player choice) | Referee holding play while a player gets ready |
| 12 | Next round waiting | Raise one finger, then lower it as the round opens | "Set…" | Open next round | Athletics starter: "On your marks, set" |
| 13 | `rounds_complete` | Arms crossed above the head | "That's all the rounds!" | None (automatic) | End of a period in many sports |
| 14 | `paused` | Hands make a T | "Time out!" | Pause | Basketball and American football timeout |
| 14a | `paused` (hardware) | Hands make a T, then point at the player with the broken badge | "Equipment check!" | None (automatic); fix, swap or remove in the dialog, then Resume | Tennis or cricket stopping play to replace a broken racket or bat |
| 15 | `game_ended` | Three whistles, both arms point to the centre | "Full time!" | End game | Soccer full-time whistle |
| 16 / 17 | `winner` / `loser` | Raise the winner's arm, then all players shake hands | "Winner!" / "Well played!" | None (shown after End game) | Boxing referee raising the winner's arm; handshake line |
