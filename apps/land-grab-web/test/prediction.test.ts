import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInitialGameState,
  MAX_INPUT_LEAD_TICKS,
  queueInput,
  setPlayerFacing,
  stepGame,
  takeInput,
  type Direction,
  type GameState,
  type QueuedInput,
} from "@emoji-app/land-grab-core";
import {
  encodeRuns,
  gridToCodes,
  parseClientMessage,
  type GameInfo,
  type LivePlayer,
  type ServerMessage,
} from "@emoji-app/land-grab-protocol";
import { OnlineSession } from "../src/online/onlineSession";
import type { OnlineState } from "../src/online/onlineState";
import { predictBoat, TickClock } from "../src/online/prediction";

const TICK = 160;
const DIRECTIONS: Direction[] = ["up", "right", "down", "left"];

/** Repeatable randomness. */
function random(seed: number): () => number {
  let value = seed;
  return () => (value = (value * 16807) % 2147483647) / 2147483647;
}

const newMatch = (rng: () => number) =>
  createInitialGameState(20, 20, [{ id: "p1", label: "Ann", color: 1, isBot: false }], undefined, rng);

const live = (state: GameState, ackSeq = 0): LivePlayer => {
  const { head, facing, alive, ownedCount, hasStarted } = state.players.p1;
  return { id: "p1", head, facing, alive, ownedCount, started: hasStarted, ackSeq };
};

describe("predictBoat", () => {
  it("moves a boat exactly as the rules do, however it is steered", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = random(seed);
      let state = newMatch(rng);
      const turnAt = () => (rng() < 0.4 ? DIRECTIONS[Math.floor(rng() * 4)] : null);
      for (let i = 0; i < 30; i++) {
        const turn = turnAt();
        if (turn) setPlayerFacing(state, "p1", turn);
        state = stepGame(state);
      }
      const round = {
        tick: state.tick, codes: gridToCodes(state.grid, state.playerOrder), playerOrder: state.playerOrder,
        view: { rowCount: 20, colCount: 20 },
      };
      const from = live(state);
      const inputs: QueuedInput[] = [];
      for (let ahead = 1; ahead <= 4; ahead++) {
        const turn = turnAt();
        if (turn) {
          inputs.push({ seq: ahead, tick: round.tick + ahead, direction: turn });
          setPlayerFacing(state, "p1", turn);
        }
        state = stepGame(state);
        expect(predictBoat(round, from, inputs, state.tick).head).toEqual(state.players.p1.head);
        // Closing a loop makes new land, which a prediction can't know about.
        if (state.players.p1.trail.length === 0) break;
      }
    }
  });
});

describe("TickClock", () => {
  it("runs ahead by the round trip, and not at all before it is known", () => {
    const clock = new TickClock(TICK);
    clock.addServerTick(10, 1000);
    expect(clock.advance(1000)).toBe(10);
    clock.addRoundTrip(200); // with the margin, 1.4 ticks
    expect(clock.advance(1000)).toBe(11);
    expect(clock.advance(1000 + clock.msToNextTick(1000))).toBe(12);
  });

  it("shrugs off one late tick and one slow round trip", () => {
    const clock = new TickClock(TICK);
    for (let i = 0; i < 8; i++) clock.addRoundTrip(i === 4 ? 2000 : 100);
    for (let tick = 0; tick < 5; tick++) clock.addServerTick(tick, tick * TICK);
    clock.addServerTick(5, 5 * TICK + 90);
    expect(clock.advance(5 * TICK + 90)).toBe(6);
  });

  it("waits when the server goes quiet, and starts again for a new round", () => {
    const clock = new TickClock(TICK);
    clock.addServerTick(10, 0);
    expect(clock.advance(60_000)).toBe(10 + MAX_INPUT_LEAD_TICKS - 1);
    clock.addServerTick(0, 90_000);
    expect(clock.advance(90_000)).toBe(0);
  });
});

describe("OnlineSession over a slow connection", () => {
  let session: OnlineSession;
  let shown: OnlineState;
  let server: ReturnType<typeof slowServer>;

  /** A game server whose messages take `delay()` ms each way, and arrive in order. */
  function slowServer(delay: () => number) {
    const rng = random(7);
    let state = newMatch(rng);
    let codes: number[] = [];
    const queue: QueuedInput[] = [];
    let ackSeq = 0;
    const late: number[] = [];
    const heads: Record<number, { row: number; col: number }> = {};
    const arrival = { up: 0, down: 0 };
    const deliver = (way: "up" | "down", run: () => void) => {
      arrival[way] = Math.max(arrival[way], performance.now() + Math.round(delay()));
      setTimeout(run, arrival[way] - performance.now());
    };
    const game: GameInfo = {
      id: "g1", name: "Test", phase: "playing", countdownMs: null,
      players: [{ id: "p1", name: "Ann", color: 1, avatar: null, isBot: false }],
    };
    let socket: Socket;
    const send = (message: ServerMessage) => {
      const data = JSON.stringify(message);
      deliver("down", () => socket.onmessage?.({ data }));
    };
    class Socket {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() {
        socket = this;
        setTimeout(() => this.onopen?.(), 0);
      }
      close() {}
      send(text: string) {
        deliver("up", () => {
          const message = parseClientMessage(text)!;
          if (message.type === "lg.ping") send({ type: "lg.pong", id: message.id });
          if (message.type === "lg.input") {
            if (message.tick <= state.tick) late.push(message.seq);
            queueInput(queue, message, state.tick);
          }
          if (message.type !== "lg.hello") return;
          send({ type: "lg.welcome", tickMs: TICK, game, playerId: "p1" });
          codes = gridToCodes(state.grid, state.playerOrder);
          send({
            type: "lg.snapshot", tick: 0, rowCount: 20, colCount: 20, playerOrder: ["p1"],
            cells: encodeRuns(codes), players: [live(state)], chains: {},
          });
          setInterval(tick, TICK);
        });
      }
    }
    const tick = () => {
      const input = takeInput(queue, state.tick + 1);
      if (input) {
        setPlayerFacing(state, "p1", input.direction);
        ackSeq = input.seq;
      }
      state = stepGame(state);
      heads[state.tick] = state.players.p1.head;
      const next = gridToCodes(state.grid, state.playerOrder);
      send({ type: "lg.tick", tick: state.tick, cells: encodeRuns(next, codes), players: [live(state, ackSeq)], captures: [] });
      codes = next;
    };
    return { Socket, late, heads };
  }

  function play(delay: () => number, seconds: number) {
    server = slowServer(delay);
    vi.stubGlobal("WebSocket", server.Socket);
    session = new OnlineSession("http://localhost", "g1", (state) => (shown = state));
    vi.advanceTimersByTime(4_000); // long enough to measure the delay
    const rng = random(3);
    for (let i = 0; i < seconds * 5; i++) {
      if (rng() < 0.5) session.steer(DIRECTIONS[Math.floor(rng() * 4)]);
      vi.advanceTimersByTime(Math.floor(rng() * 400));
    }
  }

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    session.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it.each([1, 20, 75, 150, 300])("lands every turn where it was shown, %i ms each way", (ms) => {
    play(() => ms, 60);
    expect(server.late).toEqual([]);
    expect(session.stats()).toMatchObject({ delayMs: ms * 2, corrections: 0 });
  });

  it("catches up with the server after late inputs", () => {
    const rng = random(11);
    play(() => 75 + (rng() < 0.05 ? 400 : rng() * 20), 60);
    expect(server.late.length).toBeGreaterThan(0);
    // Nobody steers, so the boat ends up at a wall.
    vi.advanceTimersByTime(8_000);
    const lastTick = Math.max(...Object.keys(server.heads).map(Number));
    expect(shown.round!.view.players[0].head).toEqual(server.heads[lastTick]);
  });

  it("turns on the very next step, not a round trip later", () => {
    play(() => 300, 0);
    const home = shown.round!.view.players[0].head;
    session.steer("left");
    vi.advanceTimersByTime(TICK);
    expect(shown.round!.view.players[0].head).toEqual({ row: home.row, col: home.col - 1 });
    expect(shown.round!.live[0].head).toEqual(home); // the server hasn't said so yet
  });

  it("shows the boat as the server says when prediction is off", () => {
    play(() => 300, 0);
    session.setPredicting(false);
    const home = shown.round!.view.players[0].head;
    session.steer("left");
    vi.advanceTimersByTime(TICK);
    expect(shown.round!.view.players[0].head).toEqual(home);
    vi.advanceTimersByTime(600 + TICK);
    expect(shown.round!.view.players[0].head.col).toBeLessThan(home.col);
  });
});
