# LandGrab multiplayer plan

**Status: 2 January 2027.** Steps 1 (server foundations), 2 (two browsers, one match) and 3
(referee and complete matches) are built. Step 4's code is built, but not yet deployed or measured
on AWS. The rest is still a plan.

This doc gathers what the other docs already say about multiplayer LandGrab, checks it
against the current code, and lists what still needs deciding. Each item is one of:

- **Decided**: settled in an earlier doc, which is linked, or decided for this plan.
- **Proposed**: new in this doc, needs a yes or no.
- **Open**: listed in [Decisions to make](#decisions-to-make).

## Summary

- One Node server runs the real match. Clients send directions and draw what the server
  sends back.
- LandGrab reuses emoji-app's server process, load balancer, domain and deploy workflow.
  It gets its **own WebSocket path and its own messages**; the badge game's channel doesn't
  fit.
- The rules in `packages/land-grab-core` can run on the server almost unchanged. The new
  work is the game manager, the protocol, and a client that draws server state.
- A signed-in referee creates a named game and opens it, players join without an account, and
  the referee starts the round: see [Referee workflow](#referee-workflow).
- The hardest part is hiding network delay. The earlier sketch needs a change:
  see [Hiding network delay](#hiding-network-delay).
- First step: two browsers in one match on a local server, with no lobby or prediction.

## Where the details come from

| Source | What it covers |
| --- | --- |
| [`overall-plan.md`](../overall-plan.md) | **The original multiplayer sketch**: networking model, prediction, anti-cheat, deployment, moderation, phases |
| [`land-grab.md`](../land-grab-handoff/docs/land-grab.md) | Game rules, original server/client split |
| [`integration-with-emoji-app.md`](../land-grab-handoff/docs/integration-with-emoji-app.md) | Workspace layout, bundled mobile build, server URL setting |
| [`infra-costs.md`](../land-grab-handoff/docs/infra-costs.md) | Hosting cost and bandwidth estimates |
| [`playstore.md` Phase 6](../deployments/playstore.md#phase-6--multiplayer-release-considerations), [`appstore.md` Phase 6](../deployments/appstore.md#phase-6--multiplayer-update-ios-additions) | Version handshake, schedule file, reporting, store declarations |
| [`game-realtime-design.md`](../../real-time-game/game-realtime-design.md) | How the badge game communicates |
| [`web-sockets.md`](../../web-sockets.md), [`auth.md`](../../auth.md) | Planned split of `/ws` by audience |

## Already decided

| Decision | Source |
| --- | --- |
| The server owns the match; clients send direction intents only | overall-plan |
| Keep the current rules for the first version | overall-plan |
| No player accounts and no stored match data | overall-plan |
| Offline bot practice always works, using the same rules code | overall-plan |
| The mobile app bundles the web build and doesn't load it from the server | integration doc, playstore |
| ECS Fargate behind an ALB in `ap-southeast-2`, destroyed weekly and applied hours before a tournament | overall-plan |
| Names filtered on the server; per-match report with auto-kick; no chat | overall-plan |
| Expo WebView shell; no native renderer | overall-plan |
| LandGrab shares the emoji-app service for now | this plan, 31 December 2026 |
| 8 players on a 40×60 board, with bots filling empty places | this plan, 31 December 2026 |
| A round ends under the current rule, with no time limit | this plan, 31 December 2026 |
| A referee, who is a signed-in emoji-app user, creates a named game, opens it for joining and starts each round | this plan, 31 December 2026 |
| If the referee ends a round early, no one wins | this plan, 31 December 2026 |
| Any signed-in user can be the referee during development; no roles or permissions yet | this plan, 31 December 2026 |
| Games are separate and named, like badge and Leitner games. The default name is a `yyyy-mm-dd-hh-mm` timestamp | this plan, 31 December 2026 |
| Players use their own name and 8×8 avatar, with bad content controlled | this plan, 31 December 2026 |
| The tick rate is one constant in one config file, starting near the expected network delay | this plan, 31 December 2026 |
| `schedule.json` and the policy pages wait until the proof of concept is complete | this plan, 31 December 2026 |

Two older statements are out of date:

- `overall-plan.md` says the Expo app wraps the *deployed* web client. It is now bundled.
- `infra-costs.md` recommends Lightsail. `overall-plan.md` chose the emoji-app ECS setup.

## What exists today

| Piece | State |
| --- | --- |
| `packages/land-grab-core` | Pure TypeScript rules, bots, scoring and replay. No browser dependency |
| `apps/land-grab-web` | React and Phaser. `LandGrabScene.ts` only draws a `BoardView`, which comes from offline practice (`practiceMatch.ts`) or the server (`src/online/`). **Play online** shows only when a server URL is set; in development it defaults to `localhost:3000` |
| `apps/land-grab-mobile` | WebView shell. Passes in `gameServerUrl`, but nothing uses it yet |
| `server/` | NestJS with one `ws` server at `/ws`, handled in `BadgeStateService` |
| Infrastructure | One 0.25 vCPU / 512 MB task, 300 s ALB idle timeout, 30 s WebSocket ping |

## What we can reuse from the badge game

| Badge game piece | LandGrab |
| --- | --- |
| NestJS process, ALB, TLS, domain, Terraform | Reuse |
| 30 s ping and ALB timeout | Reuse, and also close sockets that stop answering |
| Hello, then a welcome with a full snapshot | Reuse the pattern |
| Reconnect with backoff, then resync from a snapshot | Reuse the pattern |
| Rooms (`pairRooms`) | Same idea, keyed by game instead of controller |
| "Changes go over REST; WebSocket only announces" | **Fits referee actions only.** Directions must go over the WebSocket |
| `/ws` channel | **Don't share.** Every new socket there counts as a dashboard and receives all badge events |
| Referee flow: Open for Joining, players join, Start Game | Reuse the pattern. LandGrab keeps its own simpler states in memory |
| Cognito sign-in and `RefereeGuard` | Reuse for referee actions |
| `pairBindings`, MongoDB game records | Not needed |
| Unchecked `token` field | Not enough. LandGrab needs a real per-match token |

## Proposed architecture

```mermaid
flowchart LR
  Web["Browser<br/>land-grab-web"]
  App["Expo app<br/>bundled land-grab-web"]
  Ref["Referee panel<br/>emoji-app client, signed in"]
  Static["Always-on static host<br/>schedule.json, terms, privacy<br/>(after proof of concept)"]
  subgraph Task["emoji-app ECS task"]
    Badge["Badge game<br/>/api, /ws"]
    LG["LandGrab module<br/>/ws/land-grab"]
    Rooms["Games<br/>land-grab-core tick loop"]
  end
  Web <-->|wss| LG
  App <-->|wss| LG
  Ref -->|https, Cognito token| LG
  LG -->|wss, game updates| Ref
  LG <--> Rooms
  App -->|https| Static
```

- **`packages/land-grab-protocol`** (new): message types and Zod schemas, shared by client
  and server.
- **`server/src/land-grab/`** (new): a socket gateway, a game manager and a match loop.
  It shares no state with `BadgeStateService`.
- **`apps/land-grab-web`** (split in step 2): the drawing is separate from the simulation, so it can draw from
  either the local simulation or server messages.
- **`client/`** (the emoji-app web client): a LandGrab referee page behind the existing
  sign-in. `land-grab-web` and the Expo app need no login.

### Server work the code needs first

1. **Route WebSocket upgrades by path.** The current `ws` server rejects any path except
   `/ws` with a 400, so a second one can't simply be added beside it. Use `noServer` for
   both and one `upgrade` handler in `main.ts`.
2. **Build `land-grab-core` for the server.** It exports TypeScript source, and the server
   build only compiles `server/src`. The Docker runtime image doesn't include `packages/`
   either. Add a compiled output for core and copy it into the image.
3. **Put shared settings in one config file.** See [Game config](#game-config).
4. **Set the board to 40×60 on the server.** Large-map size currently depends on the
   player's window.
5. **Give players real ids.** Replace the fixed `"you"` id with one assigned by the server.

Core uses `Math.random` for bot choices and respawn spots. That's fine when only the
server runs the match, but clients can't reproduce a match from inputs alone. They must
follow server state.

### Game config

**Decided:** the tick rate is a constant set in one place,
`packages/land-grab-core/src/config.ts`. Everything below and the player colours are there now,
except the last row:

| Constant | Starting value |
| --- | --- |
| `TICK_MS` | 160, moved from `simulation.ts`. See [Tick rate](#tick-rate) |
| Board size | 40×60 for multiplayer |
| Players per game | 8 |
| Countdown, reconnect time, idle start | 5 s, 30 s, 5 s |
| Most games at once | Set after the load test |

The server sends `tickMs` to clients in `lg.welcome`, so an installed app follows the server's
value even if it was built with an older one.

## Match lifecycle

Player count, bots, the round-end rule and the referee's role are decided. The rest is
proposed.

```mermaid
stateDiagram-v2
  [*] --> ready: referee creates game
  ready --> lobby: referee opens for joining
  lobby --> countdown: referee starts
  lobby --> ready: referee cancels
  countdown --> playing: bots fill empty places
  playing --> results: winner decided, or referee ends round
  results --> lobby: referee opens next round
  ready --> [*]: referee closes game
  results --> [*]: referee closes game
```

- **Separate named games (decided)**, like badge and Leitner games. Several can run at once,
  each with its own players, board and phase.
- **8 players (decided)**, with bots filling empty places. The eight player colours
  are in the [game config](#game-config).
- **Round end (decided): the current rule.** A round ends when only one player is left and
  there is no room for anyone else to respawn, or when one player owns the whole board.
  This is `findWinner` in `simulation.ts`, so core needs no change. Bots count as players.
- **Rounds can stall.** There is no time limit, and in a test of 20 bot-only rounds at 40×60,
  8 had no winner after more than 11,000 ticks (about 30 minutes at 160 ms). The other 12
  finished in 517–3,142 ticks (about 1.5–8 minutes). In the stalled rounds we inspected, two
  or more bots were still alive on a full board and never eliminated each other. People may
  break these stalemates, but a round left to bots might never end and would keep
  using the server. The referee can end a stalled round. As a backstop, the server ends a round once
  no people are left in it.
- **Disconnects**: a bot steers the boat using the existing `autopilot` flag. The player can
  reclaim it with their token for 30 seconds, also after reloading the page. In the lobby, a
  disconnected player's place is free at once. If everyone is away, the round goes on until the
  last 30 seconds run out. Choosing **Leave** gives up the place for good.
- **Everyone leaves during the countdown**: the game goes back to the lobby.
- **Idle players**: a boat stays still until its first input. Start it automatically after a
  few seconds so nobody can sit out a round.

### Referee workflow

**Decided:** a referee runs the open, join and start phases, as in the badge game. The referee
is a signed-in emoji-app user, not a controller device. The details below are proposed.

| Phase | Referee | Players |
| --- | --- | --- |
| `ready` | Creates and names the game, then **Open for Joining** or **Close Game** | Can't see the game yet, and can practise offline |
| `lobby` | Sees who has joined. **Start**, **Remove player** or **Cancel** | Pick the game from a list, then join with a name and avatar, up to 8 |
| `countdown` | Watches | Get ready. Joining is closed |
| `playing` | **End Round**, **Remove player** | Play. Anyone new waits for the next round |
| `results` | **Open Next Round** or **Close Game** | See the scores, then join again if they want to |

- **Game name (decided)**: the referee can type one. The default is the time the game was
  created, as `yyyy-mm-dd-hh-mm`, for example `2026-12-31-23-15`. The form fills it in using
  the referee's local time. Names can repeat, because each game also has its own id.
- **Who can join**: anyone online can see and join a game that is open for joining. There is no
  join code, so games are separate but not secret.
- **Only the referee starts a round.** It never starts on a timer or when the game fills up.
  At least one person must have joined; bots fill the other places.
- **Referee actions go over REST**, as in the badge game, protected by `RefereeGuard`:

  | Endpoint | Purpose |
  | --- | --- |
  | `POST /api/land-grab/games` | Create a game, with an optional name |
  | `POST /api/land-grab/games/:gameId/state` | `{ "action": "open" }`, or `start`, `cancel` or `end`. Rejects moves the phase doesn't allow |
  | `DELETE /api/land-grab/games/:gameId` | Close the game |
  | `DELETE /api/land-grab/games/:gameId/players/:playerId` | Remove a player. A bot takes over during a round, without their name and avatar |

  A removed player can't join again on the same connection, but nothing stops them from coming
  back with a new one.

- **Listing games** needs no login: `GET /api/land-grab/games` returns each open game's name,
  phase and player count. Signed-in referees also see `ready` games.
- **Live updates**: the referee page connects to `/ws/land-grab` without joining, and gets the
  same `lg.game` messages as players. That socket has no referee powers.
- **The referee doesn't take a player place.** To play as well, they join from the game like
  anyone else.
- **A round doesn't depend on the referee staying connected.** Any signed-in referee can take
  over the game.
- **A server restart removes all games**, because they are only in memory. The referee has to
  create them again.
- **Ending a round early (decided)**: no one wins. The results still show the scores. The same
  applies when the server ends a round because no people are left.
- **Who can be a referee (decided)**: any signed-in user, which is what `RefereeGuard` already
  allows. Roles and permissions are skipped during development. They are on the
  [safety checklist](#safety-and-store-requirements) for before public play.

### Names and avatars

**Decided:** players use the name and 8×8 avatar they already set in LandGrab, and bad content
is controlled.

**The badge games have no content filter to reuse.** Their player names are typed by a signed-in
referee, and the server checks only their length. LandGrab players type their own, so it needs:

- **Names**: a server-side word filter with a safe fallback such as `Player482`, as
  `overall-plan.md` describes. Use it for game names too. It must handle English and Korean.
- **Avatars**: a format check only. `overall-plan.md` decided that 8×8 is too small to need
  image checks.
- **Backstop**: the referee can remove a player.

## Protocol draft (proposed)

**Built in steps 1, 3 and 4** (`packages/land-grab-protocol`, which is the reference): everything
below except `lg.report`, which comes in step 5.

JSON over `wss://<host>/ws/land-grab`. Move to binary only if measurements call for it.

**Client to server**

| Message | Fields | Notes |
| --- | --- | --- |
| `lg.hello` | `gameId`, `protocolVersion`, `clientVersion`, `resumeToken?` | First message on every connection. Doesn't join |
| `lg.join` | `name`, `avatar` | Only accepted in `lobby` |
| `lg.input` | `seq`, `tick`, `direction` | `tick` is the tick the client meant it for |
| `lg.ping` | `id` | Once a second, to measure the round trip |
| `lg.report` | `playerId` | Counts towards auto-kick |
| `lg.leave` | none | A bot takes over at once |

**Server to client**

| Message | Fields | Notes |
| --- | --- | --- |
| `lg.welcome` | `tickMs`, game state, `playerId?` | `playerId` only when a resume token was accepted |
| `lg.joined` | `playerId`, `resumeToken` | Reply to `lg.join` |
| `lg.rejected` | `reason` | For example `update_required`, `game_not_found`, `not_open`, `game_full`, `removed`, `game_closed` or `replaced` (the same player connected again) |
| `lg.game` | name, phase, players, countdown | Sent on change, to everyone connected to that game |
| `lg.snapshot` | tick, board size, full grid, all players | On match start, reconnect or a missed tick |
| `lg.tick` | tick, changed cells, players, captures | Every tick. Each player has `ackSeq`, the last input the server has *played*, so everyone gets the same message |
| `lg.pong` | `id` | Reply to `lg.ping` |
| `lg.ended` | winner, final scores, reason | `reason` is `winner`, `referee`, `no_people` or `error` (a server fault). `winner` is null unless the reason is `winner` |

Cells are sent as runs of `[start, length, code]`, numbered row by row (`cells.ts`).
Send names and avatars only when the roster changes. Never send bot profiles or bot memory.

### Input checks

- Validate every message with Zod, and cap message size.
- Accept input only for the socket's own player.
- Apply at most one direction per player per tick, and drop old or repeated `seq` values.
- `setPlayerFacing` already blocks reversing onto your own trail.
- Check avatars as exactly 64 cells, each `null` or `#rrggbb`.

## Hiding network delay

`overall-plan.md` proposes:

- **Your boat**: move it at once on the client, then correct it from the server.
- **Other boats**: slide them between the last two known cells.
- **Territory**: draw only what the server confirms.

**One part needs changing.** The sketch says a predicted move is either what the server did
or was invalid. But boats keep moving every tick. If a turn arrives one tick late, the server
turns the boat **one cell further on** than the player saw. At 80 ms per tick, a player with
100 ms of delay would hit this on most turns.

Proposed approach:

1. The client runs its own boat slightly ahead of the server, by about the network delay.
2. Each input names the tick it's for, and the server applies it on that tick.
3. If an input arrives late, the server applies it on the next tick and the client corrects.
4. To correct, the client replays **ticks**, including those with no input, and not just
   unconfirmed inputs.

**Built in step 4:**

- `inputQueue.ts` in `land-grab-core` decides which tick a turn lands on. Server and client both use
  it. Late turns play one per tick, in order. A client can aim at most `MAX_INPUT_LEAD_TICKS` (8) ahead.
- `prediction.ts` in `land-grab-web` runs the boat ahead by the measured round trip plus 30 ms, and
  replays it from every server tick. It knows the movement rules but not other boats, so a stand-off or
  a capture is corrected when the server reports it.
- The boat's wake is drawn ahead with it. Land, captures and scores wait for the server.
- Other boats glide between cells.
- `?stats` in the address shows the delay and corrections, and can turn prediction off to compare.

In simulated tests, every turn landed where it was shown at round trips from 2 to 600 ms. In a real
browser behind a simulated 150–190 ms round trip, 40 turns needed no corrections. Real connections
are still to be tested.

### Tick rate

| Option | For | Against |
| --- | --- | --- |
| 160 ms (core's `TICK_MS`) | More time to hide delay, half the traffic | Slower than today's default 2× practice speed |
| 80 ms (today's 2× speed) | Matches current feel | Harder with players far from Sydney |

**Decided:** `TICK_MS` is one constant in the [game config](#game-config), and starts at about
the network delay we expect.

**Starting value: 160 ms.** We have no measurements yet. A round trip between Korea and Sydney
is roughly 130–160 ms (an estimate), and players in Australia should see much less. 160 ms
is also core's current value, so the rules and saved match times don't change.

In step 4, measure real round trips from Korea and Australia and adjust the constant. Offline
practice uses the same constant, so changing it changes practice too. Practice also runs at 2×
by default, so online play will feel half as fast unless practice's default changes.

## Measurements

Bot-only matches on an Apple M4 Pro, 5 matches per row, up to 1,500 ticks each. Message
sizes are uncompressed JSON from a rough `lg.tick` format.

| Board, players | Time per tick, mean / p99 / max | Tick message, mean / max | Full grid as plain JSON |
| --- | --- | --- | --- |
| 16×24, 4 | 0.09 / 0.7 / 1.2 ms | 0.25 KB / 4.6 KB | 10 KB |
| 40×60, 8 | 0.6 / 2.2 / 3.1 ms | 0.56 KB / 32 KB | 75 KB |
| 120×180, 8 | 1.5 / 7.3 / 16.7 ms | 0.65 KB / 117 KB | 497 KB |

- **CPU looks fine for a few games**, but the 0.25 vCPU Fargate task will be much slower
  than this laptop and also serves the badge game. Load test it there before setting a
  limit on games at once.
- **Send changes, not the full grid.** `overall-plan.md` calls changes-only a nice-to-have
  and puts full-grid updates at a few KB/s. As plain JSON, a 40×60 board every 80 ms is
  about 930 KB/s per player. Changes only is about 7 KB/s.
- **Big captures cause spikes**, so encode changed cells compactly, for example as runs.
- **Board size**: **decided, 40×60 for 8 players.** 16×24 is too small: four bots finished in
  170–232 ticks, under 20 seconds at 80 ms.

## Hosting

**Decided: LandGrab shares the existing emoji-app service for now.** It is the least work and
adds no fixed cost. The accepted trade-offs:

- **Matches live in one process's memory**, so the service must stay at one task. With two,
  players could land in different copies of the lobby.
- **Every deploy interrupts both games** and ends running LandGrab matches. During a rolling deploy, old and new tasks also
  overlap briefly. Don't deploy during a tournament.
- **A crash or overload also hits both games.**
- **LandGrab is online only when emoji-app is.** Its server also needs the emoji-app
  secrets, such as the OpenAI key, to start.

Move LandGrab to its own ECS service behind the same ALB if it needs its own schedule, or if
load tests show one game slowing the other. Keeping the module separate makes that easier.

Clients should use a LandGrab hostname (for example `landgrab.kogs.link`) from the start,
because the URL is built into installed apps.

**Built in step 4:** Terraform adds `landgrab.kogs.link` to the certificate and DNS
(`land_grab_domain_name`). On that hostname (`LAND_GRAB_HOST`) the server shows the LandGrab player
page instead of emoji-app. The page is built into the same image and plays on the server it came from.
Referees keep using emoji-app.

## Safety and store requirements

Needed before strangers can play together, but not for private testing:

- [ ] Name filter from step 3 working for player and game names
- [ ] Limit who can be a referee (skipped during development)
- [ ] Report a player, with automatic kick after a threshold
- [ ] Hide another player's name and avatar
- [ ] Accept community rules before going online
- [ ] Protocol version check with an "update to play online" screen
- [ ] `schedule.json` on an always-on host, showing the next online session
- [ ] Return to practice cleanly when the server is down or drops mid-match
- [ ] Check whether the stores need a parental gate for children using their own names
- [ ] Update privacy policy, content rating and data declarations
- [ ] Set log retention, since server logs may hold IP addresses

## Build steps (proposed)

1. **Server foundations.** Upgrade routing, core build, game config, protocol package, and
   one game with a tick loop that starts by itself for now. *Done when:* a test client joins,
   steers and sees ticks, and the badge `/ws` tests still pass.
2. **Two browsers, one match.** Separate drawing from simulation, then add an online mode.
   *Done when:* two browsers and bots finish a match locally, and offline practice still
   works.
3. **Referee and complete matches.** Referee page and endpoints, named games, joining, name
   filter, countdown, results, reconnect, bot takeover. *Done when:* a signed-in referee
   creates, opens, starts and ends a game, two games can run at once, signed-out users can join
   but can't control a game, and a player can drop out and return mid-match.
4. **Staging and delay test.** Deploy, load test, then play from Korea and Australia.
   Add prediction and adjust the tick rate. *Done when:* testers agree that turns land where
   they expect.

**The proof of concept is complete after step 4** (proposed).

5. **Safety and mobile.** The checklist above, including `schedule.json` and the policy pages,
   plus the Expo app's online mode. *Done when:* the Phase 6 store checklists are complete.

This differs from `overall-plan.md` phase 1 in one way: automatic reporting moves from the
first milestone to step 5, because steps 1–4 are private tests.

## Decisions to make

Nothing is open for the proof of concept. One question is left for step 5: where to host
`schedule.json` and the policy pages. The suggestion is one always-on static host outside
Terraform destroy.
