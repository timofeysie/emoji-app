import {
  DELTA,
  MAX_INPUT_LEAD_TICKS,
  OPPOSITE,
  queueInput,
  takeInput,
  type Direction,
  type QueuedInput,
  type Vec2,
} from "@emoji-app/land-grab-core";
import { codeToCell, type LivePlayer } from "@emoji-app/land-grab-protocol";
import type { OnlineRound } from "./onlineState";

/**
 * Hides network delay for this person's own boat: see "Hiding network delay" in
 * docs/landgrab/multiplayer/multiplayer-plan.md. `TickClock` says how far ahead of
 * the server to run, and `predictBoat` replays the boat from the server's last word.
 */

/** Ticks to remember arrival times for. Long enough to see past a burst of late ones. */
const ARRIVALS = 16;
const ROUND_TRIPS = 8;
/** Added to the round trip, so an input that takes a little longer is still on time. */
const MARGIN_MS = 30;

/** Works out which tick this person's own boat should be on. */
export class TickClock {
  /** When each recent tick arrived, less the time of that tick in the round. */
  private arrivals: number[] = [];
  private roundTrips: number[] = [];
  /** The last tick heard from the server. */
  private serverTick = 0;
  /** Where the boat is now. It never goes back, except for a new round. */
  private tick = 0;

  constructor(private readonly tickMs: number) {}

  /** The usual round trip, or null before the first measurement. */
  get delayMs(): number | null {
    return this.roundTrip(0.5);
  }

  /** False until the server's first tick: there is nothing to run ahead of. */
  get running(): boolean {
    return this.arrivals.length > 0;
  }

  addRoundTrip(ms: number): void {
    this.roundTrips = [...this.roundTrips, ms].slice(-ROUND_TRIPS);
  }

  addServerTick(tick: number, now: number): void {
    if (tick < this.serverTick) {
      this.arrivals = [];
      this.tick = 0;
    }
    this.serverTick = tick;
    this.arrivals = [...this.arrivals, now - tick * this.tickMs].slice(-ARRIVALS);
  }

  /** The tick to show now. */
  advance(now: number): number {
    const wanted = Math.floor((now - this.base()) / this.tickMs);
    const furthest = this.serverTick + MAX_INPUT_LEAD_TICKS - 1;
    this.tick = Math.min(Math.max(this.tick, this.serverTick, wanted), furthest);
    return this.tick;
  }

  /** Milliseconds from now to the tick after the one `advance` gave. */
  msToNextTick(now: number): number {
    return Math.max(1, Math.ceil(this.base() + (this.tick + 1) * this.tickMs - now));
  }

  /** When tick 0 was due here. Delay only ever makes a tick late, so the earliest arrival is the truest. */
  private base(): number {
    const roundTrip = this.roundTrip(0.75);
    const lead = roundTrip === null ? 0 : roundTrip + MARGIN_MS;
    return Math.min(...this.arrivals) - lead;
  }

  private roundTrip(quantile: number): number | null {
    const sorted = [...this.roundTrips].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) * quantile)] ?? null;
  }
}

export interface PredictedBoat {
  head: Vec2;
  /** Cells entered since the server's tick, in order. */
  path: Vec2[];
  /** The ones of those that lay a wake. */
  wake: Vec2[];
}

/**
 * Where a living boat will be on `tick`, if nobody gets in its way: the server's
 * last word, moved on tick by tick with the inputs the server hasn't played yet.
 * The movement rules are `stepGame`'s, for one boat.
 */
export function predictBoat(
  round: Pick<OnlineRound, "tick" | "codes" | "playerOrder"> & { view: { rowCount: number; colCount: number } },
  boat: LivePlayer,
  inputs: readonly QueuedInput[],
  tick: number,
): PredictedBoat {
  const { rowCount, colCount } = round.view;
  const queue: QueuedInput[] = [];
  for (const input of inputs) if (input.seq > boat.ackSeq) queueInput(queue, input, round.tick);

  let { head, started }: { head: Vec2; started: boolean } = boat;
  let facing: Direction = boat.facing;
  const path: Vec2[] = [];
  const wake: Vec2[] = [];
  const isOwn = (code: number, kind: "territory" | "trail") => {
    const cell = codeToCell(code, round.playerOrder);
    return cell.kind === kind && cell.playerId === boat.id;
  };
  let hasTrail = round.codes.some((code) => code !== 0 && isOwn(code, "trail"));

  for (let next = round.tick + 1; next <= tick; next++) {
    const input = takeInput(queue, next);
    if (input && !(hasTrail && input.direction === OPPOSITE[facing])) {
      facing = input.direction;
      started = true;
    }
    if (!started) continue;
    const to = { row: head.row + DELTA[facing].row, col: head.col + DELTA[facing].col };
    if (to.row < 0 || to.row >= rowCount || to.col < 0 || to.col >= colCount) continue;
    head = to;
    path.push(to);
    const code = round.codes[to.row * colCount + to.col];
    if (isOwn(code, "territory")) {
      hasTrail = false;
    } else {
      hasTrail = true;
      if (!isOwn(code, "trail")) wake.push(to);
    }
  }
  return { head, path, wake };
}

/** The round with this person's boat drawn where it is predicted to be. Land stays as the server says. */
export function withPredictedBoat(round: OnlineRound, playerId: string, boat: PredictedBoat): OnlineRound {
  if (boat.path.length === 0) return round;
  const { view } = round;
  const grid = view.grid.slice();
  for (const { row, col } of boat.wake) {
    grid[row] = grid[row].slice();
    grid[row][col] = { kind: "trail", playerId };
  }
  return {
    ...round,
    view: {
      ...view,
      grid,
      players: view.players.map((player) => (player.id === playerId ? { ...player, head: boat.head } : player)),
      // Keeps their captured avatars right behind the boat.
      headHistory: { ...view.headHistory, [playerId]: [...(view.headHistory[playerId] ?? []), ...boat.path] },
    },
  };
}
