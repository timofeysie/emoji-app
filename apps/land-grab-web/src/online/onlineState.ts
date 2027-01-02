import { applyCaptureEvents, clearDeadChains, TICK_MS, type CellState, type ChainMap } from "@emoji-app/land-grab-core";
import {
  applyRuns,
  codeToCell,
  type EndReason,
  type GameInfo,
  type LivePlayer,
  type RejectReason,
  type RosterPlayer,
  type ServerMessage,
} from "@emoji-app/land-grab-protocol";
import { advanceHeadHistory, type BoardPlayer, type BoardView, type HeadHistory } from "../game/boardView";

/** The round on the board, as the server last described it. */
export interface OnlineRound {
  tick: number;
  /** One cell code each, row by row. See the protocol's `cells.ts`. */
  codes: number[];
  /** What the codes stand for. */
  playerOrder: string[];
  /** The players as sent, for predicting this person's boat. */
  live: LivePlayer[];
  view: BoardView;
}

export interface RoundResult {
  reason: EndReason;
  winnerId: string | null;
  /** Best first. */
  scores: { player: RosterPlayer; score: number; isYou: boolean }[];
}

/** What this browser knows about an online game. Built only from server messages. */
export interface OnlineState {
  /** `reconnecting` keeps the last known game on screen. */
  connection: "connecting" | "open" | "reconnecting" | "closed";
  /** Why the server last said no. */
  rejected: RejectReason | null;
  /** The referee took this person out, so they can't join again. */
  removed: boolean;
  game: GameInfo | null;
  /** Milliseconds per tick, as the server runs it. */
  tickMs: number;
  /** This person's place, or `null` while they are only watching. */
  playerId: string | null;
  /** Kept after the round ends, until the lobby opens again. */
  round: OnlineRound | null;
  /** Kept through the next lobby, until the next round starts. */
  result: RoundResult | null;
}

export const INITIAL_ONLINE_STATE: OnlineState = {
  connection: "connecting",
  rejected: null,
  removed: false,
  game: null,
  tickMs: TICK_MS,
  playerId: null,
  round: null,
  result: null,
};

/** The state after one server message. Throws on a tick that doesn't fit the board. */
export function applyServerMessage(state: OnlineState, message: ServerMessage): OnlineState {
  switch (message.type) {
    case "lg.welcome":
      return withGame(
        { ...state, connection: "open", removed: false, tickMs: message.tickMs, playerId: message.playerId ?? null },
        message.game,
      );
    case "lg.game":
      return withGame(state, message.game);
    case "lg.joined":
      return { ...state, playerId: message.playerId, rejected: null };
    case "lg.rejected":
      return { ...state, rejected: message.reason, removed: state.removed || message.reason === "removed" };

    case "lg.snapshot": {
      const { tick, rowCount, colCount, playerOrder, chains } = message;
      const codes = new Array<number>(rowCount * colCount).fill(0);
      applyRuns(codes, message.cells);
      const players = boardPlayers(message.players, state.game?.players ?? []);
      const view = boardView({ rowCount, colCount, codes, playerOrder, players, chains, headHistory: {} });
      return { ...state, round: { tick, codes, playerOrder, live: message.players, view } };
    }

    case "lg.tick": {
      if (!state.round) return state;
      const { playerOrder, view: previous } = state.round;
      const codes = state.round.codes.slice();
      applyRuns(codes, message.cells);
      const players = boardPlayers(message.players, state.game?.players ?? []);
      const alive = new Set(players.filter((player) => player.alive).map((player) => player.id));
      const chains = clearDeadChains(applyCaptureEvents(previous.chains, message.captures), alive);
      const view = boardView({ ...previous, codes, playerOrder, players, chains });
      return { ...state, round: { tick: message.tick, codes, playerOrder, live: message.players, view } };
    }

    // Only `OnlineSession` needs these.
    case "lg.pong":
      return state;

    case "lg.ended": {
      const roster = new Map(state.game?.players.map((player) => [player.id, player]));
      const scores = message.scores
        .flatMap(({ playerId, score }) => {
          const player = roster.get(playerId);
          return player ? [{ player, score, isYou: playerId === state.playerId }] : [];
        })
        .sort((a, b) => b.score - a.score);
      return { ...state, result: { reason: message.reason, winnerId: message.winnerId, scores } };
    }
  }
}

function withGame(state: OnlineState, game: GameInfo): OnlineState {
  const hasRound = game.phase === "playing" || game.phase === "results";
  const startsRound = game.phase === "playing" && state.game?.phase !== "playing";
  return {
    ...state,
    game,
    rejected: null,
    // A new lobby empties the roster, and everyone joins again. A bot in this
    // person's place means they gave it up.
    playerId: game.players.some((player) => player.id === state.playerId && !player.isBot) ? state.playerId : null,
    round: !hasRound || startsRound ? null : state.round,
    result: startsRound ? null : state.result,
  };
}

/** Names, colors and avatars come from the roster; the rest changes every tick. */
function boardPlayers(live: LivePlayer[], roster: RosterPlayer[]): BoardPlayer[] {
  return live.map(({ id, head, alive, ownedCount }) => {
    const player = roster.find((entry) => entry.id === id);
    return {
      id,
      label: player?.name ?? id,
      color: player?.color ?? 0xffffff,
      avatar: player?.avatar ?? null,
      head,
      alive,
      ownedCount,
    };
  });
}

function boardView(parts: {
  rowCount: number;
  colCount: number;
  codes: number[];
  playerOrder: string[];
  players: BoardPlayer[];
  chains: ChainMap;
  headHistory: HeadHistory;
}): BoardView {
  const { rowCount, colCount, codes, playerOrder, players, chains } = parts;
  // One shared cell per code: there are only two per player, and nothing edits them.
  const cells = new Map<number, CellState>();
  const cellOf = (code: number): CellState => {
    const known = cells.get(code);
    if (known) return known;
    const cell = codeToCell(code, playerOrder);
    cells.set(code, cell);
    return cell;
  };
  return {
    rowCount,
    colCount,
    grid: Array.from({ length: rowCount }, (_, row) =>
      codes.slice(row * colCount, (row + 1) * colCount).map(cellOf),
    ),
    players,
    chains,
    headHistory: advanceHeadHistory(parts.headHistory, players, chains),
  };
}
