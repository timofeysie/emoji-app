import { MAX_INPUT_LEAD_TICKS } from "./config";
import type { Direction } from "./types";

/**
 * One boat's turns that haven't been played yet. The server plays them, and the
 * client predicts them, with these same functions, so both put a turn on the same tick.
 */
export interface QueuedInput {
  seq: number;
  /** The tick it is meant for. */
  tick: number;
  direction: Direction;
}

/**
 * Add a turn, in place, while `currentTick` is the last tick played. A second turn
 * for the same tick replaces the first, as in offline practice. A tick too far ahead
 * is brought closer, and a full queue replaces its last turn, so it can't grow.
 */
export function queueInput(queue: QueuedInput[], input: QueuedInput, currentTick: number): void {
  const last = queue[queue.length - 1];
  // Never before an earlier turn, whatever tick the client claims.
  const tick = Math.max(Math.min(input.tick, currentTick + MAX_INPUT_LEAD_TICKS), last?.tick ?? 0);
  if (last && (last.tick === tick || queue.length >= MAX_INPUT_LEAD_TICKS)) queue.pop();
  queue.push({ ...input, tick });
}

/**
 * Take out the turn to play on `tick`, if there is one. Late turns are played one
 * per tick in order, so two quick turns that arrive together still make both corners.
 */
export function takeInput(queue: QueuedInput[], tick: number): QueuedInput | undefined {
  return queue.length > 0 && queue[0].tick <= tick ? queue.shift() : undefined;
}
