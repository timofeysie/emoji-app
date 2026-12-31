# Manual API test checklist

## Prerequisites

- Start the app server from repo root:
  - `npm run dev`
- Confirm API base URL:
  - Local default: `http://localhost:3000`

### Timestamps (server authority)

- **`timestamp` in JSON bodies** is **optional**. If present, it must be a valid ISO-8601
  string; the server **does not** use it as the canonical event time. Python’s
  `datetime.now(timezone.utc).isoformat()` uses a **`+00:00`** suffix (not **`Z`**); the API
  accepts both.
- **Stored times, `GET /api/badges`, and WebSocket payloads** use **server UTC** at request
  time. When the client sent a `timestamp`, the response may include **`clientTimestamp`**
  for debugging.
- **`bleStatus` on `POST /api/status`** must be one of: `startup`, `scanning`, `connecting`,
  `connected`, `disconnected`. The dashboard treats `connected` as stale (shows offline) if the
  server has not received a status update within about **90 seconds**; the Pi Zero script POSTs
  liveness while connected (see `docs/python/emoji-os-zero.py`).

## 1) Test `POST /api/status` success

Run in PowerShell:

```powershell
$statusBody = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  bleStatus = "connected"
  timestamp = "2026-03-25T10:00:00.000Z"
} | ConvertTo-Json

Invoke-WebRequest `
  -Method POST `
  -Uri "http://localhost:3000/api/status" `
  -ContentType "application/json" `
  -Body $statusBody
```

Expected:

- HTTP status: `201`
- JSON body includes `ok: true`

## 2) Test `POST /api/emoji` success

Run in PowerShell:

```powershell
$emojiBody = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  menu = 0
  pos = 1
  neg = 0
  label = "regular"
  timestamp = "2026-03-25T10:00:01.000Z"
} | ConvertTo-Json

Invoke-WebRequest `
  -Method POST `
  -Uri "http://localhost:3000/api/emoji" `
  -ContentType "application/json" `
  -Body $emojiBody
```

Expected:

- HTTP status: `201`
- JSON body includes `ok: true`

## 3) Test validation failures (`400`)

### 3a) Invalid `bleStatus`

```powershell
$badStatusBody = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  bleStatus = "bad-value"
  timestamp = "2026-03-25T10:00:00.000Z"
} | ConvertTo-Json

Invoke-WebRequest `
  -Method POST `
  -Uri "http://localhost:3000/api/status" `
  -ContentType "application/json" `
  -Body $badStatusBody
```

Expected:

- HTTP status: `400`
- Response has `error: "Validation failed"`
- `details` includes an error for `bleStatus`

### 3b) Missing emoji field

```powershell
$badEmojiBody = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  menu = 0
  pos = 1
  label = "regular"
  timestamp = "2026-03-25T10:00:01.000Z"
} | ConvertTo-Json

Invoke-WebRequest `
  -Method POST `
  -Uri "http://localhost:3000/api/emoji" `
  -ContentType "application/json" `
  -Body $badEmojiBody
```

Expected:

- HTTP status: `400`
- `details` includes a validation error for `neg`

## 4) Test WebSocket broadcast events

Open browser DevTools Console on any page served by the app and run:

```javascript
const ws = new WebSocket("ws://localhost:3000/ws");
ws.onopen = () => console.log("ws open");
ws.onmessage = (event) => console.log("ws message", JSON.parse(event.data));
ws.onerror = (event) => console.error("ws error", event);
ws.onclose = () => console.log("ws closed");
```

Then run the success requests from steps 1 and 2.

Expected WebSocket messages:

- One message with `type: "status.changed"` and matching payload
- One message with `type: "emoji.sent"` and matching payload

## 5) Test emoji history cap behavior

The server keeps only the last `N` emoji events in memory (`MAX_EMOJI_HISTORY` in
`server/src/main.ts`, currently `100`).

Manual check:

- Send more than 100 valid emoji requests (for example 110).
- Confirm server remains stable and continues returning `201`.
- If you temporarily add a debug log/inspection endpoint locally, verify only the
  last 100 events are retained.

## 6) Quick badge-view smoke test (terminal + UI)

Use this when testing the `Badges` page quickly.

### 6a) Set base URL in the same terminal

```powershell
$base = "http://localhost:3000"
```

### 6b) Create badge status event

```powershell
$body = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  bleStatus = "connected"
  timestamp = (Get-Date).ToUniversalTime().ToString("o")
} | ConvertTo-Json

Invoke-RestMethod -Method POST -Uri "$base/api/status" -ContentType "application/json" -Body $body
```

### 6c) Update same badge to disconnected

```powershell
$body = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  bleStatus = "disconnected"
  timestamp = (Get-Date).ToUniversalTime().ToString("o")
} | ConvertTo-Json

Invoke-RestMethod -Method POST -Uri "$base/api/status" -ContentType "application/json" -Body $body
```

### 6d) Send emoji event for same badge

```powershell
$emoji = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  menu = 3
  pos = 2
  neg = 0
  label = "regular"
  timestamp = (Get-Date).ToUniversalTime().ToString("o")
} | ConvertTo-Json

Invoke-RestMethod -Method POST -Uri "$base/api/emoji" -ContentType "application/json" -Body $emoji
```

Expected result:

- Each request returns `{ "ok": true }`.
- In the UI at `/badges`, `badge-kitchen` appears/updates with:
  - current BLE status
  - latest emoji fields (`label`, `menu`, `pos`, `neg`)
  - updated timestamps

## 7) Deployed App Runner (production URL)

Use the **same** REST endpoints as locally, but with the deployed **origin** (HTTPS, no port):

- Badges UI:  
  `https://4jvum6svrd.ap-southeast-2.awsapprunner.com/badges`
- API base (for `Invoke-RestMethod` / `curl`):  
  `https://4jvum6svrd.ap-southeast-2.awsapprunner.com`

Paths on that host include `/api/status`, `/api/emoji`, and **`GET /api/badges`** (snapshot of
in-memory badge state for the dashboard).

**Why the UI can look empty after a POST:** the Badges page updates from **WebSocket** events
and from **`GET /api/badges` on load**. If you POST from a terminal **before** opening `/badges`,
that broadcast may have happened when **no browser was connected**, so there was nothing to
receive. **Refresh the page** after deploying this fix: the client loads snapshot data from
`GET /api/badges`. With **multiple App Runner instances**, REST and WebSocket can land on
different replicas (in-memory state is not shared); use a single instance or shared state if
you need guaranteed consistency.

### 7a) Set base URL (PowerShell)

```powershell
$base = "https://4jvum6svrd.ap-southeast-2.awsapprunner.com"
```

### 7b) Add or update BLE status (creates/updates the badge row in `/badges`)

`POST /api/status` — body includes `controllerId`, `badgeId`, `bleStatus` (`connected` or `disconnected`), and ISO `timestamp`.

```powershell
$body = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  bleStatus = "connected"
  timestamp = (Get-Date).ToUniversalTime().ToString("o")
} | ConvertTo-Json

Invoke-RestMethod -Method POST -Uri "$base/api/status" -ContentType "application/json" -Body $body
```

Update status (example: disconnected):

```powershell
$body = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  bleStatus = "disconnected"
  timestamp = (Get-Date).ToUniversalTime().ToString("o")
} | ConvertTo-Json

Invoke-RestMethod -Method POST -Uri "$base/api/status" -ContentType "application/json" -Body $body
```

### 7c) Send an emoji event (last emoji + label for the badge)

`POST /api/emoji` — body includes `controllerId`, `badgeId`, `menu`, `pos`, `neg`, `label`, `timestamp`.

```powershell
$emoji = @{
  controllerId = "zero-living-room"
  badgeId = "badge-kitchen"
  menu = 0
  pos = 1
  neg = 0
  label = "regular"
  timestamp = (Get-Date).ToUniversalTime().ToString("o")
} | ConvertTo-Json

Invoke-RestMethod -Method POST -Uri "$base/api/emoji" -ContentType "application/json" -Body $emoji
```

### 7d) Verify in the browser

1. Open or **refresh**  
   `https://4jvum6svrd.ap-southeast-2.awsapprunner.com/badges`
2. The page calls **`GET /api/badges`** on load so existing server state appears after refresh.
3. With the page already open, each successful POST should push **WebSocket** events; the list
   should show:
   - link status from `/api/status`
   - last emoji from `/api/emoji`

The WebSocket URL on production is **`wss://`**same host**`/ws`** (the app uses the page origin in production).

**Note:** [AWS App Runner](https://docs.aws.amazon.com/apprunner/latest/dg/what-is-apprunner.html) often **does not support WebSocket upgrades**, so the browser may show a failed `wss://…/ws` connection. The Badges page **falls back to polling `GET /api/badges`** about every **10 seconds** when WebSocket is unavailable (polling **pauses while the tab is hidden**), so the UI still updates without WebSockets.

### 7d2) Optional: inspect snapshot (PowerShell)

```powershell
Invoke-RestMethod -Method GET -Uri "$base/api/badges"
```

You should see a `badges` array with any keys that have status and/or emoji on **that** server
instance.

### 7e) Expected HTTP responses

- Success: status `201` and JSON like `{ "ok": true }`
- Validation error: status `400` and `error` / `details` from the server

## 8) DB-backed game flow smoke test (`/api/games`, `/api/questions`, `/api/guesses`)

This validates the new Mongo-backed endpoints end-to-end.

### 8a) Start local Mongo as a single-node replica set

Transactions are used by game-flow repository paths, so local Mongo must run as
a replica set member.

```powershell
docker rm -f emoji-app-mongo
docker run -d --name emoji-app-mongo -p 27017:27017 mongo:7 --replSet rs0 --bind_ip_all
docker exec emoji-app-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})"
```

### 8b) Seed minimal local test IDs

Run from repository root:

```powershell
npm run seed:local
```

Expected output includes:

- `teacherUserId=000000000000000000000001`
- `studentUserId=000000000000000000000002`
- `badgeId=000000000000000000000003`

### 8c) Set base URL and reusable IDs

```powershell
$base = "http://localhost:3000"
$teacherUserId = "000000000000000000000001"
$studentUserId = "000000000000000000000002"
$badgeId = "000000000000000000000003"
```

### 8d) Create a game

```powershell
$createGameBody = @{
  title = "Milestone 2 Smoke Test Game"
  createdByUserId = $teacherUserId
} | ConvertTo-Json

$gameResponse = Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/games" `
  -ContentType "application/json" `
  -Body $createGameBody

$gameId = $gameResponse.gameId
$gameId
```

Expected:

- HTTP `201`
- Response includes `gameId`

### 8e) Add referee and player participants

```powershell
$refereeBody = @{
  userId = $teacherUserId
  role = "referee"
} | ConvertTo-Json

Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/games/$gameId/participants" `
  -ContentType "application/json" `
  -Body $refereeBody

$playerBody = @{
  userId = $studentUserId
  role = "player"
  playMode = "standard"
} | ConvertTo-Json

Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/games/$gameId/participants" `
  -ContentType "application/json" `
  -Body $playerBody
```

Expected:

- Both requests return HTTP `201` with `{ "ok": true }`

### 8f) Create and attach an NFC card group

```powershell
$cardGroupBody = @{
  name = "Smoke Test Card Set"
  description = "A/B cards for manual test"
  cards = @(
    @{
      cardUid = "CARD-UID-A-001"
      slotLabel = "A"
      displayName = "Answer Card A"
    },
    @{
      cardUid = "CARD-UID-B-001"
      slotLabel = "B"
      displayName = "Answer Card B"
    }
  )
} | ConvertTo-Json -Depth 5

$groupResponse = Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/games/nfc-card-groups" `
  -ContentType "application/json" `
  -Body $cardGroupBody

$groupId = $groupResponse.groupId
$groupId

$attachBody = @{
  assignedByUserId = $teacherUserId
} | ConvertTo-Json

Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/games/$gameId/nfc-card-groups/$groupId/attach" `
  -ContentType "application/json" `
  -Body $attachBody
```

Expected:

- Group create returns HTTP `201` and `groupId`
- Attach returns HTTP `201` with `{ "ok": true }`

### 8g) Create a question with answer options

```powershell
$questionBody = @{
  gameId = $gameId
  createdByUserId = $teacherUserId
  text = "Which option is correct?"
  sequence = 1
  mode = "standard"
  answerOptions = @(
    @{
      text = "Option A"
      sequence = 1
      slotLabel = "A"
      isCorrect = $true
    },
    @{
      text = "Option B"
      sequence = 2
      slotLabel = "B"
      isCorrect = $false
    }
  )
} | ConvertTo-Json -Depth 6

$questionResponse = Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/questions" `
  -ContentType "application/json" `
  -Body $questionBody

$questionId = $questionResponse.questionId
$questionId
```

Expected:

- HTTP `201`
- Response includes `questionId`

### 8h) Open the question

```powershell
$openQuestionBody = @{
  gameId = $gameId
  state = "open"
} | ConvertTo-Json

Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/questions/$questionId/state" `
  -ContentType "application/json" `
  -Body $openQuestionBody
```

Expected:

- HTTP `200` with `{ "ok": true }`

### 8i) Submit a guess by scanning card UID

```powershell
$guessBody = @{
  gameId = $gameId
  questionId = $questionId
  guesserUserId = $studentUserId
  badgeId = $badgeId
  cardUid = "CARD-UID-A-001"
} | ConvertTo-Json

Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/guesses" `
  -ContentType "application/json" `
  -Body $guessBody
```

Expected:

- HTTP `201`
- Response includes `guessId` and `answerOptionId`

### 8j) Close the question

```powershell
$closeQuestionBody = @{
  gameId = $gameId
  state = "closed"
} | ConvertTo-Json

Invoke-RestMethod `
  -Method POST `
  -Uri "$base/api/questions/$questionId/state" `
  -ContentType "application/json" `
  -Body $closeQuestionBody
```

Expected:

- HTTP `200` with `{ "ok": true }`

### 8k) Negative checks (quick)

- Submit a second guess for the same `questionId` and `guesserUserId`:
  expect failure (`400` from controller, duplicate-key behavior underneath).
- Submit guess with unknown `cardUid`: expect `400`.
- Submit guess after question is closed: expect `400`.

## 9) Atlas staging smoke evidence template

Use this when Milestone 3 smoke tests are run against staging.

### 9a) Set staging base URL

```powershell
$base = "https://<your-staging-host>"
```

### 9b) Run Section 8 flow against staging

- Execute the same sequence from section 8 (`games`, `participants`,
  `nfc-card-groups`, `questions`, `guesses`).
- Capture returned IDs and the UTC timestamp.

### 9c) Record artifacts in deployment runbook

Copy the resulting IDs and metadata into
`docs/deployments.md` under `Milestone 3 runbook: Atlas on AWS for MongoDB`:

- `gameId`
- `groupId`
- `questionId`
- `guessId`
- timestamp
- operator

## 10) Hardware failure alerts (badges, controllers)

Checks for [`hardware/hardware-failures.md`](./hardware/hardware-failures.md).
Run them on real devices, with a game bound to the station and at least one
badge **joined** (a badge that never joined doesn't pause the game).

### 10a) Before you start

- Restart the server after pulling changes. `npm run dev` compiles the
  server once at start-up, and `node --watch` only restarts when `dist/`
  changes. A server started before the hardware work has no fault rules,
  so nothing pauses. Check that `GET /api/pairs/<station>` returns a
  `pauseReason` field (it is `null` unless the game is paused).
- Watch three consoles: the server, the Zero and the Pico.

| Where | Line to look for |
| --- | --- |
| Pico | `[NFC] health: ok → failed (EIO)`, `[HW] sending HW:nfc=ok every 5s to 1 paired Zero(s)`, `[HB] 12 heartbeat(s) in 60s, last 3s ago \| game=paused nfc=ok paired=1` |
| Zero | `[HW] 'purple' nfc ok → failed(EIO)`, `[BLE] heartbeat 1/2 missed for 'purple': timeout`, `⚠ Pico 'purple' not answering (2 heartbeats missed) — treating as disconnected`, `[PAUSED] holding GAME:question_open …` |
| Server | `[HW] server \| link dropping \| station=… badge=… ble=disconnected`, `[HW] server \| badge lost \| …`, `[HW] server \| pausing \| gameId=… faults=badge-lost:…`, `[HW] server \| link back \| …` |

### 10b) Checklist

- [ ] Boot a Pico with the RFID cable unplugged → the badge card shows NFC
      missing; Open for Joining with that badge bound → **Badge problem**
      dialog; Start is refused until **Start anyway**.
- [ ] Start a game, unplug the RFID cable mid-round → the game pauses
      within about 6 s, the dialog names the badge, the badge shows `?`
      struck through in red, then pause bars.
- [ ] Plug it back in → the NFC icon goes green within about 10 s, the
      dialog shows **Fixed**, Resume works and the open round continues.
- [ ] Unplug a badge's power mid-game → within about 15 s the badge name
      turns orange, 5 s later the game pauses, the name turns red and the
      dialog says the badge lost its connection. The Zero LCD shows
      `PAUSED: HARDWARE`.
- [ ] Power it back on → it reconnects, the dialog shows **Fixed**, and the
      game stays paused until the referee resumes.
- [ ] Walk a badge out of range and back within 5 s → orange, then back to
      normal; the game never pauses.
- [ ] With a fault open, **Swap badge** to a spare → the spare shows pause
      bars, Resume works, the player's next tap on the spare scores for them.
- [ ] **Remove player** → the round closes if everyone left has answered;
      Resume works.
- [ ] Same in a Leitner solo game (no Remove player).
- [ ] Power off the Zero mid-game → `controller-lost` within about 100 s.
- [ ] Referee **Pause** → the Zero LCD shows `PAUSED: REFEREE`, emoji and
      `GAME:*` commands are held (`[PAUSED]` lines on the Zero), Resume
      re-syncs every badge.
- [ ] An old Pico (no `HW:`) plays a full game with no false pauses.

## 11) Only one correct and keep trying

Checks for
[`real-time-game/only-one-correct-answer-option.md`](./real-time-game/only-one-correct-answer-option.md).
Use two stations, or one Mode 2 station, with three joined badges (A, B, C).
The options are on the game page under **Rounds** (pause the game to change
them).

- [ ] Defaults (Only one correct on, Keep trying off): A scans the correct
      card. A shows the blue circle and the round closes. C (never scanned)
      shows the orange X for about 3 s, then the ready prompt. B's scans are
      ignored. The round card says **Won by A**, and the dashboard shows
      **Too slow** for C.
- [ ] Defaults: B scans wrong (red X, can't scan again), then A scans
      correct. B stays a red X, not orange.
- [ ] A and B scan the correct card at almost the same time: exactly one wins
      (the Zero log of the other shows `round_won`).
- [ ] Keep trying on: B scans wrong (red X), its `?` comes back after about
      2 s, B scans correct and wins.
- [ ] Only one correct off, keep trying on: the round stays open until every
      joined badge has found the correct card.
- [ ] Both off: several badges can be correct; the round closes when all have
      answered.
- [ ] A game made before this change: the old rule (Only one correct is off).
- [ ] With **Rounds open by themselves**: the orange X gives way to the
      countdown, and the next round opens.
- [ ] Old Pico firmware: `GAME:too_slow` is logged as unknown and the white
      dot stays. No error.
- [ ] Export a keep-trying game to the LRS: each wrong try is an `answered`
      statement with `success: false` and `ext/attempt`.
