import { describe, expect, it } from "vitest";
import {
  applyCaptureEvents,
  clearDeadChains,
  createInitialGameState,
  PLAYER_COLORS,
  stepGame,
  type ChainMap,
  type GameState,
} from "@emoji-app/land-grab-core";
import {
  encodeRuns,
  gridToCodes,
  type GameInfo,
  type GamePhase,
  type LivePlayer,
  type RosterPlayer,
  type ServerMessage,
} from "@emoji-app/land-grab-protocol";
import { applyServerMessage, INITIAL_ONLINE_STATE, type OnlineState } from "../src/online/onlineState";

const roster: RosterPlayer[] = ["p1", "p2", "p3", "p4"].map((id, place) => ({
  id,
  name: `Name ${id}`,
  color: PLAYER_COLORS[place],
  avatar: null,
  isBot: place > 0,
}));

const game = (phase: GamePhase, players = roster): GameInfo => ({
  id: "g1", name: "Test", phase, players, countdownMs: phase === "countdown" ? 5000 : null,
});

const livePlayers = (state: GameState): LivePlayer[] =>
  state.playerOrder.map((id) => {
    const { head, facing, alive, ownedCount, hasStarted } = state.players[id];
    return { id, head, facing, alive, ownedCount, started: hasStarted, ackSeq: 0 };
  });

const snapshot = (state: GameState, chains: ChainMap = {}): ServerMessage => ({
  type: "lg.snapshot",
  tick: state.tick,
  rowCount: state.rowCount,
  colCount: state.colCount,
  playerOrder: state.playerOrder,
  cells: encodeRuns(gridToCodes(state.grid, state.playerOrder)),
  players: livePlayers(state),
  chains,
});

const play = (messages: ServerMessage[], from: OnlineState = INITIAL_ONLINE_STATE) =>
  messages.reduce(applyServerMessage, from);

const newMatch = () =>
  createInitialGameState(
    16,
    24,
    roster.map(({ id, name, color }) => ({ id, label: name, color, isBot: true })),
  );

describe("applyServerMessage", () => {
  it("follows the server's board through a whole match", () => {
    let state = newMatch();
    let chains: ChainMap = {};
    let codes = gridToCodes(state.grid, state.playerOrder);
    let online = play([
      { type: "lg.welcome", tickMs: 160, game: game("lobby", []) },
      { type: "lg.game", game: game("playing") },
      snapshot(state),
    ]);

    for (let i = 0; i < 400 && !state.winnerId; i++) {
      state = stepGame(state);
      const alive = new Set(state.playerOrder.filter((id) => state.players[id].alive));
      chains = clearDeadChains(applyCaptureEvents(chains, state.captureEvents), alive);
      const nextCodes = gridToCodes(state.grid, state.playerOrder);
      const before = online.round!.view.grid;
      online = applyServerMessage(online, {
        type: "lg.tick",
        tick: state.tick,
        cells: encodeRuns(nextCodes, codes),
        players: livePlayers(state),
        captures: state.captureEvents,
      });
      codes = nextCodes;

      const { view } = online.round!;
      expect(view.grid).not.toBe(before);
      expect(gridToCodes(view.grid, state.playerOrder)).toEqual(codes);
      expect(view.chains).toEqual(chains);
      for (const player of view.players) {
        const { head, alive: isAlive, ownedCount, color, label } = state.players[player.id];
        expect(player).toMatchObject({ head, alive: isAlive, ownedCount, color, label });
        expect(view.headHistory[player.id].at(-1)).toEqual(isAlive ? head : undefined);
      }
    }
    expect(state.tick).toBeGreaterThan(50);
  });

  it("starts over from a snapshot after missed ticks", () => {
    let state = newMatch();
    const online = play([{ type: "lg.welcome", tickMs: 160, game: game("playing") }, snapshot(state)]);
    for (let i = 0; i < 30; i++) state = stepGame(state);
    const caughtUp = applyServerMessage(online, snapshot(state, { p1: ["p2"] }));
    expect(caughtUp.round?.tick).toBe(30);
    expect(gridToCodes(caughtUp.round!.view.grid, state.playerOrder)).toEqual(
      gridToCodes(state.grid, state.playerOrder),
    );
    expect(caughtUp.round?.view.chains).toEqual({ p1: ["p2"] });
  });

  it("ignores ticks before the first snapshot, and refuses cells outside the board", () => {
    const tick: ServerMessage = { type: "lg.tick", tick: 1, cells: [[380, 10, 1]], players: [], captures: [] };
    const waiting = play([{ type: "lg.welcome", tickMs: 160, game: game("playing") }]);
    expect(applyServerMessage(waiting, tick)).toBe(waiting);
    const playing = applyServerMessage(waiting, snapshot(newMatch()));
    expect(() => applyServerMessage(playing, tick)).toThrow();
  });

  it("keeps the board for the results, then needs a new join in the next lobby", () => {
    const ended = play([
      { type: "lg.welcome", tickMs: 160, game: game("lobby", []) },
      { type: "lg.joined", playerId: "p1", resumeToken: "t" },
      { type: "lg.game", game: game("lobby") },
      { type: "lg.game", game: game("playing") },
      snapshot(newMatch()),
      {
        type: "lg.ended",
        reason: "winner",
        winnerId: "p1",
        scores: [
          { playerId: "p2", score: 5, ownedCount: 5, captures: 0 },
          { playerId: "p1", score: 90, ownedCount: 90, captures: 2 },
        ],
      },
      { type: "lg.game", game: game("results") },
    ]);
    expect(ended.playerId).toBe("p1");
    expect(ended.round).not.toBeNull();
    expect(ended.result?.scores.map(({ player, isYou }) => [player.name, isYou])).toEqual([
      ["Name p1", true],
      ["Name p2", false],
    ]);

    const lobby = applyServerMessage(ended, { type: "lg.game", game: game("lobby", []) });
    expect(lobby).toMatchObject({ playerId: null, round: null });
    expect(lobby.result).not.toBeNull();

    // Someone else now has place p1.
    const othersRound = play([
      { type: "lg.game", game: game("lobby", [roster[0]]) },
      { type: "lg.game", game: game("playing") },
    ], lobby);
    expect(othersRound).toMatchObject({ playerId: null, result: null });
  });

  it("takes the place the server gives back, and drops one it doesn't", () => {
    const welcome = (playerId?: string): ServerMessage => ({ type: "lg.welcome", tickMs: 160, game: game("playing"), playerId });
    const resumed = play([welcome("p1")]);
    expect(resumed.playerId).toBe("p1");
    expect(play([welcome()], resumed).playerId).toBeNull();
  });

  it("remembers being removed, until a new connection", () => {
    const botTookOver = roster.map((player) => ({ ...player, isBot: true }));
    const removed = play([
      { type: "lg.welcome", tickMs: 160, game: game("lobby") },
      { type: "lg.joined", playerId: "p1", resumeToken: "t" },
      { type: "lg.game", game: game("playing", botTookOver) },
      { type: "lg.rejected", reason: "removed" },
      { type: "lg.game", game: game("playing", botTookOver) },
    ]);
    expect(removed).toMatchObject({ playerId: null, removed: true });
    expect(play([{ type: "lg.welcome", tickMs: 160, game: game("lobby", []) }], removed).removed).toBe(false);
  });
});
