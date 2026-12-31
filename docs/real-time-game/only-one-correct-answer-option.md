# Only one correct answer — game options plan

**Status: implemented (2026-12-28).** Server, client, Zero and Pico are
done, and the server specs pass. The hardware checks in
`docs/manual-tests.md` section 11 are still to run. Where the code differs
from the plan, see [Implementation notes](#implementation-notes) at the end.

## Goal

When a badge scans the correct card, the round is won. No other badge can then
answer that round, and the round ends at once.

This plan adds two round options to class games:

| Option | Field | Default | What it does |
| --- | --- | --- | --- |
| **Only one correct** | `onlyOneCorrect` | **on** for new games | The first correct scan wins the round and ends it. |
| **Keep trying** | `keepTrying` | **off** (one answer per badge) | A wrong scan doesn't use up the badge's answer: it can scan again. |

When a round is won, badges that never scanned are shown an **orange X**
("too slow").

Scoring doesn't change: a correct guess scores as it does now.

Each question has exactly one correct `AnswerOption` (`computeQuestionResult`
looks it up with `findOne({ isCorrect: true })`). These options decide how
many badges can win a round, not how many correct options a question has.

## The two options together

| `onlyOneCorrect` | `keepTrying` | A wrong scan | First correct scan | Round ends |
| --- | --- | --- | --- | --- |
| on (default) | off (default) | uses up that badge's answer (red X) | wins; every other badge is refused | on the first correct scan, or when every joined badge has answered (all wrong) |
| on | on | red X, then the badge can scan again | wins; every other badge is refused | on the first correct scan (or the referee closes it) |
| off | off | uses up that badge's answer (as now) | correct; others can still answer (as now) | when every joined badge has answered (as now) |
| off | on | red X, then the badge can scan again | correct, and that badge is done | when every joined badge has found the correct card (or the referee closes it) |

The referee can always close a round by hand, as now.

## How a round closes today

```text
Pico TAG:<uid> ──BLE──▶ Zero _relay_nfc_tag()
                          └─ POST /api/guesses
                               GameFlowController.submitGuess
                                 GameDataRepository.submitGuess   (transaction: game active,
                                                                   question open, store Guess)
                                 201 { isCorrect, slotLabel, … }   ← reply first
                                 haveAllJoinedPlayersGuessed?
                                   yes → QuestionCloser.closeAndNotify(…, 'all_pairs_answered')
                                           question.closed  → dashboard + stations
                                           question.result  → dashboard + stations
                                           RoundFlowService.onQuestionClosed (autoAdvance)
```

- `server/src/game-flow.controller.ts` `submitGuess` (around line 933): the
  only place a guess closes a round.
- `server/src/question-closer.ts`: `CloseReason` is
  `'referee' | 'all_pairs_answered' | 'player_removed'`.
- `server/src/persistence/game-data.repository.ts` `submitGuess` (around line
  992): runs in `withOptionalTransaction` and throws when the question is not
  `open`.
- `server/src/persistence/models.ts`: the `uniq_guess_per_pair` index
  (`questionId + pairName`) allows one `Guess` per badge per round.
- Zero (`rainbow-connection/python/emoji-os/emoji-os-zero.py`):
  - `_relay_nfc_tag` drops a scan from a badge in `_badges_answered`.
    `_apply_pair_answer` adds the badge to that set after its first result.
  - On `question.closed` the Zero sets `_ws_question_id = None`, so later
    scans are dropped on the Zero, and it sends `GAME:ready_prompt` (or waits
    for the countdown when `autoNext` is set).
  - On `question.result` it calls `_apply_pair_answer` for each badge. That
    call is skipped once the round is closed (`_ws_question_phase` is
    `closed` / `complete`). A badge that never scanned is therefore **not**
    shown a red X today: it shows the white "round closed" dot.
- Pico (`emoji-os-pico.py`): it polls NFC only in the `question_open` state,
  and shows `GAME:correct` (blue circle) / `GAME:wrong` (red X,
  `draw_red_cross` in `emojis.py`).

So once the round closes, no badge can answer it. The new work is:

1. close the round on the first correct scan
2. refuse scans that reach the server between the winning guess and the close
3. let badges scan again after a wrong answer (`keepTrying`)
4. show the orange X on badges that were too slow

## Design decisions

### D1 — Only new games get "only one correct"

`Game.onlyOneCorrect?: boolean`. When it is **missing, it reads as off**, so
games made before this ships keep the old rule.

- `createGame` and the draft `createGame` path write `onlyOneCorrect: true`
  unless the request says otherwise.
- The draft schema defaults it to `true`. Older drafts stored without the field
  pass through the zod default, so games made from them get `true` too. They
  are new games.
- All reads go through `roundSettingsOf(game)`:
  `onlyOneCorrect: game.onlyOneCorrect === true`. Nothing reads the raw field.
- Leitner games have one player. Their first correct scan is also their last
  answer, so the option changes nothing there. Leitner games don't write the
  field, and the UI hides it, as `autoAdvanceLocked` does for auto-advance.

### D2 — "Keep trying" option, off by default

`Game.keepTrying?: boolean`. Missing reads as off (one answer per badge), for
old and new games alike. It is read through `roundSettingsOf` as
`keepTrying: game.keepTrying === true`, and goes through the same settings
endpoints and draft settings as `onlyOneCorrect`. Leitner games: hidden.
Their one player already gets a fresh card later in Leitner order.

**Storing wrong tries.** `Guess` stays the badge's one answer for the round.
Results, the guess chart, scores, xAPI and `haveAllJoinedPlayersGuessed` all
expect one `Guess` per badge, and they keep working unchanged.

- With `keepTrying` **off**, nothing changes: the first scan, right or wrong,
  is the `Guess`.
- With `keepTrying` **on**:
  - a **wrong** scan is stored as a `GuessAttempt` (new collection, append-only,
    no unique index: `gameId`, `questionId`, `pairName`, `stationName`,
    `badgeName`, `cardUid`, `slotLabel`, `createdAt`). It is not a `Guess`, so
    the badge has not "answered".
  - a **correct** scan creates the `Guess`, as now.
  - At close, a badge with wrong attempts and no `Guess` is shown as wrong:
    `computeQuestionResult` uses its last attempt's `slotLabel` with
    `isCorrect: false`.
- The guess response gains `canRetry: true` for a wrong scan with `keepTrying`
  on. The Zero uses it to re-arm that badge's NFC.
- `haveAllJoinedPlayersGuessed` counts `Guess` rows only. With `keepTrying` on
  it therefore means "every joined badge has found the correct card". That
  gives the "off + on" row in the table above without extra code.
- **On + off (the defaults):** if every joined badge answers wrong, no one wins.
  `all_pairs_answered` closes the round as now.

**Spam guard.** A badge left on the reader sends one scan per Pico result hold
(`NFC_PICO_RESULT_DISPLAY_S`). The Zero adds a short re-arm delay (D7), so a
badge can't flood the server. No server-side rate limit is planned.

### D3 — Only one guess can win a round

There is a race: two badges scan the correct card a few milliseconds apart.
Both `submitGuess` transactions read the question as `open`, and both would
store a correct guess before the close runs.

Fix: claim the win on the `Question` document inside the same transaction.

```ts
// in submitGuess, after the answer option is resolved and isCorrect is known
if (answerOption.isCorrect && roundSettingsOf(game).onlyOneCorrect) {
  const claimed = await Question.updateOne(
    { _id: question._id, state: 'open', wonBy: { $exists: false } },
    { $set: { wonBy: { pairName: player, guessId: newGuessId, at: new Date() } } },
    { session },
  );
  if (claimed.modifiedCount === 0) throw new RoundAlreadyWonError();
}
```

- New `Question.wonBy?: { pairName: string; guessId: ObjectId; at: Date }`.
  The dashboard, results and xAPI can show who won.
- If two transactions write the same question, Mongo aborts one with a
  `WriteConflict` (`TransientTransactionError`). `withOptionalTransaction`
  does not retry yet. Retry `submitGuess` **once** on a transient error. On
  the retry the question already has `wonBy`, so the losing badge gets
  `RoundAlreadyWonError`, not a 400.
- The question read at the top of `submitGuess` also refuses any guess or
  attempt (right or wrong) once `wonBy` is set. The round is over even though
  the close has not run yet.

### D4 — A clear refusal for late scans

`RoundAlreadyWonError` → HTTP **409**:

```json
{ "error": "Failed to submit guess", "code": "round_won", "wonBy": "green", "message": "…" }
```

Scans that arrive after the close still get the existing "Question is not
open" error. Make that a 409 with `code: "round_closed"` too: it is the same
situation for the badge, and it is now normal, not a fault.

### D5 — The winning guess closes the round

The guess result gains `wonRound: true`. In `GameFlowController.submitGuess`,
after the 201 reply (keep "reply first"):

```ts
if (outcome.wonRound) {
  await this.questionCloser.closeAndNotify(gameId, questionId, 'first_correct');
} else if (outcome.guessId && (await …haveAllJoinedPlayersGuessed(…))) {
  await this.questionCloser.closeAndNotify(gameId, questionId, 'all_pairs_answered');
}
```

A `GuessAttempt` (wrong scan, `keepTrying` on) returns `guessId: ''`. That
call never closes the round or marks the badge joined by guess. Mark it joined
by attempt instead, because a scan proves the badge is playing.

`CloseReason` gains `'first_correct'`. Nothing else changes: `RoundFlowService`
still opens the next round after the reveal when `advancesByItself(game)`,
and the final round still ends the game.

### D6 — Events say why the round closed, who won, and who was too slow

Add optional fields. Older controllers ignore them.

- `question.closed`: `reason: CloseReason`, and `wonBy: "<badgeName>"` when
  the reason is `first_correct`.
- `question.result`: `wonBy`, and on each result row
  `tooSlow: true` when the round was won (`first_correct`) and this badge
  **never scanned**: no `Guess` and no `GuessAttempt`.
  `computeQuestionResult(gameId, questionId, { wonBy })` gets the winner
  from `closeAndNotify`, or reads `Question.wonBy`.
- A badge that scanned wrong is **not** too slow: it stays a red X, including
  wrong tries with `keepTrying` on.
- Rounds that close for any other reason (referee, all answered, player
  removed) have no too-slow rows. Badges that never scanned keep today's white
  "round closed" dot.
- `nfc.tagged` (dashboard) gains `canRetry` for wrong attempts, so the
  dashboard can show "trying again".

### D7 — Hardware flow for "keep trying" and "too slow"

**Keep trying** needs only a Zero change.

1. The Zero gets 201 `{ isCorrect: false, canRetry: true }`.
2. It shows `GAME:wrong` on that badge, as now, but does **not** add it to
   `_badges_answered`.
3. After `RETRY_REARM_S` (new, 2 s) it sends `GAME:question_open` to that
   badge, if the round is still open and the badge has not answered. The
   Pico's existing `question_open` handling re-arms NFC and shows `?`.

No Pico change is needed for keep trying.

**Too slow** needs a new glyph on both devices.

1. Zero, `question.result`: for a row with `tooSlow`, call
   `_apply_pair_answer(name, …, outcome="too_slow", force=True)`. `force` is
   needed because the round is already closed (see "How a round closes
   today").
2. The Zero sends `GAME:too_slow` to that badge, and Mode 1 shows
   `too_slow_x_matrix` (the `others_x_matrix` shape with `'O'` orange, from
   `color_map` in `emojis_zero.py`) on the LCD. The matrix lives in
   `emoji-os-zero.py`, next to the other game glyphs.
3. After `TOO_SLOW_HOLD_S` (new, 3 s, under the minimum 3 s reveal) the Zero
   sends the badge's current command again (`_current_game_cmd(badge)`). That
   is `GAME:ready_prompt`, or the countdown that `autoNext` games get. If the
   countdown arrives first, it simply takes over.
4. Pico: new `GAME:too_slow` → `_show_too_slow()`, an orange cross with the
   same pixel layout as `draw_red_cross`. Add `draw_orange_cross()` in
   `emojis.py`, with the colour from the GlowBit API (for example
   `matrix.rgbColour(255, 110, 0)`). Check on the device that it reads as
   orange, not red or yellow. NFC stays off.

### D8 — Wrong attempts go to the LRS

Wrong tries are learning evidence, so the xAPI export sends them. This is the
last server step, after keep trying works on the hardware.

- `GameDataRepository` game export data gains `attempts` (the game run's
  `GuessAttempt` rows), next to `guesses`.
- `buildGameStatements` (`xapi/statement-builder.ts`) builds one `answered`
  statement per attempt, with `result.success: false`, the same way it builds
  one for each `Guess`.
- The statement id must be stable and must not clash with a guess's id:
  `answeredAttemptStatementId(gameId, attemptId)` =
  `xapiUuid(`${gameId}:${attemptId}:attempt`)`. A re-export then stays
  idempotent.
- An attempt-number extension on `answered` (1, 2, …, in `createdAt` order per
  badge and question, counting the final `Guess` as the last attempt) lets the
  LRS tell a first-try correct answer from a correct answer after wrong tries.
  It is sent only for badges that had tries in that round, so statements from
  rounds without tries stay byte-identical (re-export stays idempotent).
  Missing means the first scan.
- `assessed` statements (learning-object observations): **one per badge per
  round, from its first scan**, whether that was an attempt or the `Guess`. A
  badge that scans wrong three times and then right counts as one failure, not
  three failures and a success. Evidence from keep-trying rounds then weighs
  the same as from one-answer rounds.
- The `scored` statement doesn't change (scoring is unchanged).
- `GameExportService`'s "correct" count (line 160, `answered` with
  `success`) doesn't change: attempts are never successful.

## Work by layer

### 1. Server (`emoji-app/server`)

| File | Change |
| --- | --- |
| `persistence/models.ts` | `gameSchema`: `onlyOneCorrect` and `keepTrying` (`{ type: Boolean }`, missing = off). `questionSchema.wonBy` subdocument. New `guessAttemptSchema` / `GuessAttempt` model (index `{ gameId, questionId, pairName, createdAt }`). Content-draft `settings` subschema: `onlyOneCorrect` (default `true`), `keepTrying` (default `false`). |
| `persistence/game-data.repository.ts` | `RoundSettings` gains `onlyOneCorrect` and `keepTrying`. `roundSettingsOf` reads both as `=== true`. `createGame` writes `onlyOneCorrect: true` by default. The draft `createGame` path (around line 595) and `updateRoundSettings` accept both. `GameDetail` exposes both. In `submitGuess`: the `wonBy` check and claim (D3), `GuessAttempt` for wrong scans with `keepTrying` (D2), `wonRound` / `canRetry` in the result, retry once on a transient transaction error. New `RoundAlreadyWonError`. `computeQuestionResult`: last-attempt fallback (D2), `tooSlow` and `wonBy` (D6). `markJoinedByGuess` also takes attempts. Game reset / delete / Play Again clears `GuessAttempt` rows wherever it clears `Guess` rows. |
| `game-flow.controller.ts` | `createGameSchema` and `roundSettingsSchema` take `onlyOneCorrect` and `keepTrying`. Update the `refine` message to "Send at least one setting". `setRoundSettings` returns them, and refuses them on Leitner games. `submitGuess`: 409 + `code` (D4), close on `wonRound` (D5), `canRetry` on `nfc.tagged`. |
| `question-closer.ts` | `'first_correct'` reason. `reason` and `wonBy` on `question.closed`. `wonBy` and `tooSlow` on `question.result` (D6). Log line `reason=first_correct wonBy=<badge> tooSlow=[…]`. |
| `content/game-draft.ts` | Draft `settings.onlyOneCorrect: z.boolean().default(true)`, `settings.keepTrying: z.boolean().default(false)`. |
| `content/content-drafts.controller.ts`, `persistence/content-draft.repository.ts` | Pass both from the draft to the game it creates, and back when a game is remixed. |
| `test/library-fixtures.ts` | Add `onlyOneCorrect: true, keepTrying: false` to the draft settings fixture. |
| `xapi/` | Export wrong attempts (D8). |

### 2. Zero (`rainbow-connection/python/emoji-os/emoji-os-zero.py`)

- `_post_guess_and_apply`:
  - On HTTP 409 with `code` `round_won` or `round_closed`: log `round_won` /
    `round_closed` (not "outcome unknown") and add the badge to
    `_badges_answered`, so it doesn't post again before `question.closed`.
    Show nothing: `question.result` follows.
  - On 201 with `canRetry`: show wrong, don't mark the badge answered, and
    re-arm it after `RETRY_REARM_S` (D7).
- `_apply_pair_answer`: take an outcome (`correct` / `wrong` / `too_slow`), not
  only `is_correct`. Map it to `GAME:correct` / `GAME:wrong` / `GAME:too_slow`.
- `question.result`: `tooSlow` rows → `too_slow` with `force=True`, then the
  `TOO_SLOW_HOLD_S` hand-back to `_current_game_cmd` (D7).
- `question.closed`: log `reason` and `wonBy` in `_log_game_state`.
- `_badge_results`, `_station_result`, `_current_game_cmd`,
  `_game_mode_display_matrix`: handle `too_slow`, so re-syncs and the Mode 1
  LCD show the orange X while it is held.
- `_GAME_STATE_LABELS` / the command → state map (around line 248–273): add
  `too_slow: "Too slow"` and `"GAME:too_slow": "too_slow"`.
- `too_slow_x_matrix` (orange `'O'` X), next to the other game glyphs.
- Reconnect snapshot (`players[]` with `guessed` / `isCorrect`): nothing to
  change. With `keepTrying` on, `guessed` is only true after a correct scan, so
  a reconnected badge that had only tried wrong is re-armed.

### 3. Pico (`rainbow-connection/python/emoji-os/emoji-os-pico.py`, `emojis.py`)

- `emojis.py`: `draw_orange_cross()`, the same layout as `draw_red_cross`.
- `emoji-os-pico.py`: `_show_too_slow()`, and `too_slow` in the `GAME:*`
  dispatcher, `detail_by_cmd` ("orange X; BLE GAME:too_slow"), the Platform
  icon state map (around line 383) and the game-state comment block (around
  line 1069). NFC stays off in `too_slow`.
- Older Pico firmware ignores the unknown `GAME:too_slow` and keeps the
  "round closed" dot. That is fine.
- "Keep trying" needs no Pico change (D7).

### 4. Client (`emoji-app/client/src`)

| File | Change |
| --- | --- |
| `app/game-authoring/RoundSettingsFields.tsx` | `RoundSettings` gains `onlyOneCorrect` and `keepTrying`. Two checkboxes: **Only one correct** ("The first badge to scan the correct card wins the round, and the round ends. Badges that hadn't scanned are shown an orange X.") and **Keep trying after a wrong answer** ("A wrong scan shows the red X, then the badge can scan again. Off: each badge gets one answer per round."). Hidden for Leitner games (`leitner` prop). |
| `app/views/components/GameRoundSettings.tsx` | Props `onlyOneCorrect` and `keepTrying` (missing → `false`: older games, D1). Send them in the `settings` POST (not for Leitner). |
| `app/views/GameDetailView.tsx` | Read both from the game and pass them on. In the `question.closed` handling, show "Won by <badge>" when `reason === 'first_correct'`. |
| `app/views/BadgesView.tsx` | `reason?` / `wonBy?` on the `question.closed` envelope type (around line 132), `tooSlow?` on result rows, `canRetry?` on `nfc.tagged`. Result chips: the winner marked, an orange "Too slow" chip, and "Trying again" after a wrong attempt. |
| `app/shared/game-state-icon.ts` | A `too_slow` state (orange X icon) next to `correct` / `wrong`. |
| `app/views/GamePlayView.tsx` | No change: this view shows no round status. |
| `app/game-authoring/drafts-api.ts`, `GameDraftEditor.tsx`, `app/views/GameDraftView.tsx` | Draft `settings.onlyOneCorrect` (new drafts: `true`) and `settings.keepTrying` (`false`). |
| `app/chat/game-authoring/useGameAuthoringChatArea.ts` | Optional `proposeGame` inputs for both (for example "everyone can win" → `onlyOneCorrect: false`, "let them keep guessing" → `keepTrying: true`), described in the area's prompt section. |

### 5. Docs

- `emoji-app/CLAUDE.md`: under "Rounds that open by themselves", a line on
  `onlyOneCorrect` (new games on, older games off) and `keepTrying` (off).
  Read both with `roundSettingsOf`. Also the close reason `first_correct`, and
  that `GuessAttempt` holds wrong tries so that `Guess` stays one per badge.
- `docs/real-time-game/game-modes.md`: round-close rules, the `too_slow` state
  in the three-platform display reference and the State Reference.
- `docs/real-time-game/8-scoring.md`: `wonBy` / `tooSlow` on
  `question.result`. Scoring itself is unchanged.
- `docs/web-sockets.md`: no change (it doesn't describe the round events).
- `docs/manual-tests.md`: the manual tests below.
- `docs/xAPI/`: `answered` statements for wrong attempts, the attempt-number
  extension, and the first-scan rule for `assessed` (D8).

## Tests

Server (Jest):

- `roundSettingsOf`: missing → both off. `true` / `false` are kept as stored.
- `createGame` / draft create: new games get `onlyOneCorrect: true`,
  `keepTrying` missing (off).
- Repository `submitGuess`:
  - only one correct, correct → `wonRound: true`, `Question.wonBy` set
  - only one correct, a second correct guess → `RoundAlreadyWonError`
  - only one correct, a wrong guess or attempt after `wonBy` →
    `RoundAlreadyWonError`
  - two correct guesses at the same time (`Promise.all`) → exactly one wins and
    the other gets `RoundAlreadyWonError`
  - keep trying, wrong → `GuessAttempt` stored, no `Guess`, `canRetry: true`.
    Then correct → `Guess`
  - keep trying off, wrong → `Guess` as now; a second scan → refused as now
  - both off → current behaviour (several correct guesses, no `wonBy`)
- `computeQuestionResult`: `tooSlow` only for badges with no guess and no
  attempt, and only when the round was won. Last-attempt `slotLabel` for
  wrong-only badges.
- `game-flow.controller.spec.ts`:
  - a winning guess replies 201, then calls
    `closeAndNotify(…, 'first_correct')`
  - a late guess replies 409 `round_won`
  - a wrong attempt with keep trying does not close the round
  - keep trying + only one correct off: the round closes when every joined
    badge is correct
  - settings endpoint: accepts both options, refuses them while the game is
    active and on Leitner games
- `question-closer.spec.ts`: `reason`, `wonBy` and `tooSlow` on the events.
  With `autoAdvance`, `RoundFlowService.onQuestionClosed` still runs.
- `content/game-draft.spec.ts`: draft defaults, and that both values reach the
  created game.
- `xapi/statement-builder.spec.ts` / `game-export.service.spec.ts`: one
  `answered` statement per attempt (`success: false`, attempt number, stable id
  that differs from the guess's). One `assessed` observation per badge per
  round, from its first scan. Exporting twice sends the same statement ids.

Client: the `RoundSettingsFields` checkboxes (defaults, hidden for Leitner),
`GameRoundSettings` sends both, and the `BadgesView` "Too slow" chip.

Manual (`docs/manual-tests.md`), two stations or one Mode 2 station with 3
badges (A, B, C):

1. Defaults: A scans the correct card. A shows the blue circle and the round
   closes. C (never scanned) shows the orange X for about 3 s, then the ready
   prompt. B's scans are ignored. The dashboard shows "Won by A" and "Too
   slow" for C.
2. Defaults: B scans wrong (red X, can't scan again), then A scans correct. B
   stays a red X, not orange.
3. A and B scan the correct card at almost the same time: exactly one wins.
4. Keep trying on: B scans wrong (red X), its `?` comes back after about 2 s,
   B scans correct and wins.
5. Only one correct off, keep trying on: the round stays open until every
   joined badge has found the correct card.
6. Both off: the old behaviour.
7. A game made before this ships: the old behaviour (only one correct off).
8. With "Rounds open by themselves": the orange X gives way to the countdown,
   and the next round opens.
9. Old Pico firmware: `GAME:too_slow` is ignored and the dot stays. No error.

## Implementation order

1. Server model, `roundSettingsOf`, settings endpoints, draft schema (+ specs).
2. `submitGuess`: win claim, retry, 409 codes, `GuessAttempt` (+ race and
   attempt specs).
3. Controller close on `wonRound`, `CloseReason`, event fields, `tooSlow` (+
   specs).
4. Client settings checkboxes (draft page and game page).
5. Dashboard "Won by", "Too slow" and "Trying again".
6. Zero: 409 handling, re-arm, `too_slow`.
7. Pico: orange X. Test on hardware.
8. xAPI export of wrong attempts (D8, + specs).
9. Docs.

## Settled decisions

1. **Existing games:** only new games get "only one correct". When the field is
   missing, it reads as off (D1).
2. **Wrong answers:** a new **Keep trying** option. The default is one answer
   per badge (D2).
3. **Badges that never scanned** while another badge won get an orange X,
   "too slow" (D6, D7).
4. **Scoring:** unchanged for now.
5. **Badges that tried:** with keep trying on, a badge that scanned wrong and
   was still trying when another badge won gets a **red X**, not the orange
   one. Orange is only for badges that never scanned (D6).
6. **Wrong attempts go to the LRS** as `answered` statements, after the rest
   works (D8).

## Implementation notes

Where the code differs from, or adds to, the plan above:

- **Two refusal errors:** `RoundAlreadyWonError` (with `wonBy`) and a new
  `QuestionNotOpenError` (`round_closed`) replace the plain "Question is not
  open" error. A plain `Error` still maps to 400.
- **Results:** `QuestionCloser` computes the result before it sends
  `question.closed`, so both events carry `wonBy`, and both carry `reason`.
- **Game page:** `QuestionDetail.wonBy` (from `Question.wonBy`) lets the
  referee's round card show **Won by <badge>** after a reload too.
- **Dashboard:** `BadgesView` result chips say `· Won the round`,
  `· Trying again` and **Too slow** (orange); `game-state-icon.ts` has a
  `too_slow` state with an orange X.
- **Chat:** `proposeGame` takes `everyoneCanWin` (→ `onlyOneCorrect: false`)
  and `keepTrying`.
- **Duplicate:** a duplicated game keeps its original's two options, like its
  other round settings. Duplicating an older game therefore gives "Only one
  correct" off.
- **Zero:**
  - The orange X runs in its own task (`asyncio.ensure_future`), so the 3 s hold
    doesn't stop the WebSocket loop.
  - `question.countdown` drops any orange X still held, so the hand-back
    never draws over the countdown.
- **Pico:**
  - `draw_orange_cross()` uses `matrix.rgbColour(255, 110, 0)`.
  - `GAME:too_slow` plays the "question closed" sound.
  - A countdown after a too-slow round is drawn in orange.
- **Not changed:** `rainbow-connection/.../project/multiplayer-mode.md` (the
  platform icon reference) has staged edits of yours. The new `too_slow` row
  is in `game-modes.md` and still needs adding there.
- **Versions:** no version was bumped (Zero `v0.9.1`, Pico `0.6.1`).
