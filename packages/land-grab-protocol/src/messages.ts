import { z } from "zod";
import { AVATAR_CELL_COUNT } from "@emoji-app/land-grab-core";

/**
 * Every message on `/ws/land-grab`, as JSON text frames. See "Protocol draft" in
 * docs/landgrab/multiplayer/multiplayer-plan.md.
 */

/** Where the server listens. The badge game's `/ws` is separate. */
export const LAND_GRAB_WS_PATH = "/ws/land-grab";

/** Raise this when an older client could no longer play. */
export const PROTOCOL_VERSION = 1;

export const MAX_NAME_LENGTH = 24;

const direction = z.enum(["up", "down", "left", "right"]);
const count = z.number().int().nonnegative();
const cellPosition = z.object({ row: count, col: count });
const avatar = z.array(z.string().regex(/^#[0-9a-f]{6}$/i).nullable()).length(AVATAR_CELL_COUNT);

/** See "Match lifecycle" in the plan. The referee moves a game between these. */
export const gamePhaseSchema = z.enum(["ready", "lobby", "countdown", "playing", "results"]);
export type GamePhase = z.infer<typeof gamePhaseSchema>;

// ---- Client to server ----

export const clientMessageSchema = z.discriminatedUnion("type", [
  /** First message on every connection. Doesn't join. */
  z.object({
    type: z.literal("lg.hello"),
    gameId: z.string().min(1).max(64),
    protocolVersion: z.number().int(),
    clientVersion: z.string().max(32),
    /** From `lg.joined`, to take the same place back after losing the connection. */
    resumeToken: z.string().max(64).optional(),
  }),
  /** Only accepted in `lobby`. A null avatar means the default one. */
  z.object({
    type: z.literal("lg.join"),
    name: z.string().trim().min(1).max(MAX_NAME_LENGTH),
    avatar: avatar.nullable(),
  }),
  /** `tick` is the tick it is meant for (see core's `inputQueue.ts`); `seq` rises with every input. */
  z.object({
    type: z.literal("lg.input"),
    seq: z.number().int().positive(),
    tick: count,
    direction,
  }),
  /** Answered at once with `lg.pong`, to measure the round trip. `id` is the client's own. */
  z.object({ type: z.literal("lg.ping"), id: count }),
  /** Give up the place; a bot takes over at once. */
  z.object({ type: z.literal("lg.leave") }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

/** A message from the raw text of a frame, or null if it isn't a valid one. */
export function parseClientMessage(raw: string): ClientMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = clientMessageSchema.safeParse(json);
  return result.success ? result.data : null;
}

// ---- Server to client ----

const rosterPlayer = z.object({
  id: z.string(),
  name: z.string(),
  /** Packed `0xRRGGBB`. */
  color: count,
  avatar: avatar.nullable(),
  /** True for bots, and for a person's place once a bot has taken it over. */
  isBot: z.boolean(),
});
export type RosterPlayer = z.infer<typeof rosterPlayer>;

const gameInfo = z.object({
  id: z.string(),
  name: z.string(),
  phase: gamePhaseSchema,
  players: z.array(rosterPlayer),
  /** Milliseconds left when this was sent, or null outside `countdown`. */
  countdownMs: count.nullable(),
});
export type GameInfo = z.infer<typeof gameInfo>;

/** What changes about a player from tick to tick. Names and avatars are in `lg.game`. */
const livePlayer = z.object({
  id: z.string(),
  head: cellPosition,
  facing: direction,
  alive: z.boolean(),
  ownedCount: count,
  /** False while the boat waits at home for a first input. */
  started: z.boolean(),
  /** The last `lg.input` `seq` the server has played for this player; 0 for none. Later ones are still queued. */
  ackSeq: count,
});
export type LivePlayer = z.infer<typeof livePlayer>;

/** See `encodeRuns`. */
const cellRuns = z.array(z.tuple([count, z.number().int().positive(), count]));

export const rejectReasonSchema = z.enum([
  "update_required",
  "game_not_found",
  "not_open",
  "game_full",
  "already_joined",
  "invalid_message",
  /** The referee took this person out of the game. */
  "removed",
  /** The referee closed the game. */
  "game_closed",
  /** The same player connected again from somewhere else. */
  "replaced",
]);
export type RejectReason = z.infer<typeof rejectReasonSchema>;

export const serverMessageSchema = z.discriminatedUnion("type", [
  /** Reply to `lg.hello`. Run the game at `tickMs`, whatever the client was built with. */
  z.object({
    type: z.literal("lg.welcome"),
    tickMs: z.number().positive(),
    game: gameInfo,
    /** The place a `resumeToken` won back, if it did. `seq` starts again from 1. */
    playerId: z.string().optional(),
  }),
  /** Reply to `lg.join`. The token is secret: whoever has it can steer this boat. */
  z.object({ type: z.literal("lg.joined"), playerId: z.string(), resumeToken: z.string() }),
  z.object({ type: z.literal("lg.rejected"), reason: rejectReasonSchema }),
  /** Sent to everyone connected whenever the phase or roster changes. */
  z.object({ type: z.literal("lg.game"), game: gameInfo }),
  /** The full state: at the start, on connecting during a round or its results, and after missed ticks. */
  z.object({
    type: z.literal("lg.snapshot"),
    tick: count,
    rowCount: count,
    colCount: count,
    /** Cell codes index into this. */
    playerOrder: z.array(z.string()),
    cells: cellRuns,
    players: z.array(livePlayer),
    /** Captured player ids trailing each player, as in core's `ChainMap`. */
    chains: z.record(z.array(z.string())),
  }),
  /** One tick: only the cells that changed. */
  z.object({
    type: z.literal("lg.tick"),
    tick: count,
    cells: cellRuns,
    players: z.array(livePlayer),
    captures: z.array(z.object({ capturerId: z.string(), victimId: z.string() })),
  }),
  /** Reply to `lg.ping`. */
  z.object({ type: z.literal("lg.pong"), id: count }),
  /** The round is over. Also sent on connecting during `results`. */
  z.object({
    type: z.literal("lg.ended"),
    /** `error` is a fault in the server's tick loop. */
    reason: z.enum(["winner", "referee", "no_people", "error"]),
    /** Null unless `reason` is `winner`. */
    winnerId: z.string().nullable(),
    scores: z.array(z.object({ playerId: z.string(), score: count, ownedCount: count, captures: count })),
  }),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type EndReason = Extract<ServerMessage, { type: "lg.ended" }>["reason"];

// ---- REST ----

/** Create with POST, list with GET; the rest is under `/:gameId`. */
export const LAND_GRAB_GAMES_PATH = "/api/land-grab/games";

/** One game in the list. `ready` ones are only listed for referees. */
export const gameSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  phase: gamePhaseSchema,
  /** People with a place, not counting bots. */
  playerCount: count,
});
export type GameSummary = z.infer<typeof gameSummarySchema>;

export const gameListSchema = z.object({ games: z.array(gameSummarySchema) });

/** What a referee can do with `POST /:gameId/state`. */
export const refereeActionSchema = z.enum(["open", "cancel", "start", "end"]);
export type RefereeAction = z.infer<typeof refereeActionSchema>;

/** `yyyy-mm-dd-hh-mm` in the caller's local time: what a game is called unless the referee types a name. */
export function defaultGameName(now: Date = new Date()): string {
  const parts = [now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes()];
  return [now.getFullYear(), ...parts.map((part) => String(part).padStart(2, "0"))].join("-");
}
