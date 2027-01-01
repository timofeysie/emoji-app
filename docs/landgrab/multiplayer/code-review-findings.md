# LandGrab multiplayer code review findings

Findings from reviewing each step in [`steps.md`](steps.md), and what was done about them.

## Step 1: server foundations

**Reviewed:** 31 December 2026. **Result:** ready to commit. It meets the *done when* check in
[Build steps](multiplayer-plan.md#build-steps-proposed), and no blocking bugs were found.

| # | Finding | Severity | Status |
| --- | --- | --- | --- |
| 1 | A client that stops reading can use up the server's memory | Medium | **Fixed** 1 January 2027 |
| 2 | A slow client can miss the final board | Low | **Fixed** 2 January 2027, in step 3 |
| 3 | A dropped connection can leave a boat without a driver for 30–60 seconds | Low | **Fixed** 2 January 2027, in step 3 |

### 1. A client that stops reading can use up the server's memory (fixed)

**Problem.** The 256 KB buffer limit only applied to ticks. `lg.game` went to every client,
however much was already queued for it. Each join or leave in the lobby sends the full roster
with avatars, and nothing limited how often a client could do that.

In a test with six players, one stalled watcher and one client repeatedly joining and leaving,
the watcher's queue grew by about 110 MB per second and reached 563 MB after 5 seconds. The
heartbeat could take up to 60 seconds to drop it. Production wasn't exposed, because the `dev`
game doesn't exist there.

**Fix**, in `server/src/land-grab/land-grab-game.ts`:

| Limit | Value | Constant |
| --- | --- | --- |
| Skip ticks, then catch up with a snapshot (already there) | Over 256 KB queued | `MAX_BUFFERED_BYTES` |
| Disconnect a client that isn't reading | Over 1 MB queued | `DISCONNECT_BUFFERED_BYTES` |
| Disconnect a client that sends too much | 60 messages at once, refilled at 30 per second | `MESSAGE_BURST`, `MESSAGES_PER_SECOND` |

- Every message the game sends goes through one method, `deliver()`, which checks the queue.
- `land-grab.gateway.ts` calls `allowMessage()` before handling each message after `lg.hello`.
- A disconnected client's place is freed in the lobby, or a bot takes over during a round. The
  server logs `client_dropped` with the reason.

**Tests.** Six were added, two of them with real sockets: a client that floods the lobby, and one
that stops reading. The second checks that the queue stays under 2 MB.

**For step 2:** the browser should send a direction only when it changes. A held key can repeat
about 30 times a second, which is right at the limit.

### 2. A slow client can miss the final board (fixed)

If a client is still behind when the round ends, it gets `lg.ended` but not the catch-up
snapshot. Someone who connects during `results` gets neither the board nor the scores, because
`connect()` only sends a snapshot while the phase is `playing`.

**Fix:** when a round ends, a client that missed ticks gets a last snapshot first. Connecting during
`results` sends the final board and the scores.

### 3. A dropped connection can leave a boat without a driver (fixed)

If the network drops without closing the socket, a bot only takes over after a missed heartbeat,
30–60 seconds later. Until then the boat keeps going in its last direction.

**Fix:** the heartbeat is now 5 seconds, so a bot takes over after 5–10 seconds. The browser also
reconnects by itself if a round goes silent for 5 seconds.

### Checks

Results after the fix, unless noted:

| Check | Result |
| --- | --- |
| Server tests | 666 passed |
| Core, protocol and web tests (before the fix, which doesn't touch them) | 149, 9 and 19 passed |
| Server typecheck, and lint on `server/src/land-grab` | Clean |
| LandGrab package and app typechecks (before the fix) | Clean |
| Production install using only the files Docker copies (before the fix) | Works, and both packages load |
| `npm run typecheck` (before the fix) | **Fails** with 4 errors in `client/` |

- **The typecheck errors aren't from step 1.** They are in `useSmartHomeChatArea.ts`,
  `Message.tsx` and `RichMessage.tsx`, which step 1 doesn't change. The script stops there and
  never reaches the server, so the server was checked separately.
- **Not tested:** the Docker image build and the Playwright tests. The install check used Node 20,
  while the image uses Node 22.
