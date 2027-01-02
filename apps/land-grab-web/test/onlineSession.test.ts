import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseClientMessage, type GameInfo, type ServerMessage } from "@emoji-app/land-grab-protocol";
import { OnlineSession, onlineSocketUrl } from "../src/online/onlineSession";
import type { OnlineState } from "../src/online/onlineState";

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.readyState = 3;
  }
  receive(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  /** What was sent, as the server would read it, without the pings. */
  messages() {
    return this.sent.map(parseClientMessage).filter((message) => message?.type !== "lg.ping");
  }
}

const player = { id: "p1", name: "Ann", color: 1, avatar: null, isBot: false };
const game = (phase: GameInfo["phase"]): GameInfo => ({ id: "g1", name: "Test", phase, players: [player], countdownMs: null });
const live = { id: "p1", head: { row: 0, col: 0 }, facing: "up" as const, alive: true, ownedCount: 1, started: false, ackSeq: 0 };

describe("OnlineSession", () => {
  let state: OnlineState | undefined;
  let session: OnlineSession;
  let socket: FakeSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
    vi.stubGlobal("WebSocket", FakeSocket);
    session = new OnlineSession("https://game.example.com", "g1", (next) => (state = next));
    socket = FakeSocket.last;
    socket.onopen?.();
    socket.sent = [];
  });
  afterEach(() => {
    session.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    state = undefined;
  });

  function startRound() {
    socket.receive({ type: "lg.welcome", tickMs: 160, game: game("lobby") });
    socket.receive({ type: "lg.joined", playerId: "p1", resumeToken: "secret" });
    socket.receive({ type: "lg.game", game: game("playing") });
    socket.receive({
      type: "lg.snapshot", tick: 0, rowCount: 2, colCount: 2, playerOrder: ["p1"], cells: [[0, 4, 1]], players: [live], chains: {},
    });
  }

  it("builds the socket address from the server address", () => {
    expect(onlineSocketUrl("https://game.example.com/")).toBe("wss://game.example.com/ws/land-grab");
    expect(onlineSocketUrl("http://localhost:3000")).toBe("ws://localhost:3000/ws/land-grab");
  });

  it("says hello first, with a message the server accepts", () => {
    new OnlineSession("http://localhost:3000", "g1", () => undefined);
    FakeSocket.last.onopen?.();
    expect(FakeSocket.last.messages()).toEqual([expect.objectContaining({ type: "lg.hello", gameId: "g1" })]);
  });

  it("sends a held direction once per tick, and a new one at once", () => {
    startRound();
    for (let i = 0; i < 5; i++) session.steer("left");
    session.steer("up");
    socket.receive({ type: "lg.tick", tick: 1, cells: [], players: [live], captures: [] });
    session.steer("up");
    expect(socket.messages()).toEqual([
      { type: "lg.input", seq: 1, tick: 1, direction: "left" },
      { type: "lg.input", seq: 2, tick: 1, direction: "up" },
      { type: "lg.input", seq: 3, tick: 2, direction: "up" },
    ]);
  });

  it("doesn't steer while only watching", () => {
    socket.receive({ type: "lg.welcome", tickMs: 160, game: game("playing") });
    session.steer("left");
    expect(socket.messages()).toEqual([]);
  });

  it("closes on a message it can't read", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    startRound();
    socket.receive({ type: "lg.tick", tick: 1, cells: [[3, 9, 1]], players: [], captures: [] });
    expect(state?.connection).toBe("closed");
    expect(socket.readyState).toBe(3);
  });

  it("reconnects with its token after losing the connection, and counts inputs from 1 again", () => {
    startRound();
    session.steer("left");
    socket.onclose?.({ code: 1006 });
    expect(state).toMatchObject({ connection: "reconnecting", playerId: "p1" });
    expect(state?.round).not.toBeNull();

    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.last).not.toBe(socket);
    socket = FakeSocket.last;
    socket.onopen?.();
    socket.receive({ type: "lg.welcome", tickMs: 160, game: game("playing"), playerId: "p1" });
    session.steer("up");
    expect(state).toMatchObject({ connection: "open", playerId: "p1" });
    expect(socket.messages()).toMatchObject([{ type: "lg.hello", resumeToken: "secret" }, { type: "lg.input", seq: 1 }]);
  });

  it("gives up after the time the server keeps the boat", () => {
    startRound();
    socket.onclose?.({ code: 1006 });
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(1_000);
      FakeSocket.last.onclose?.({ code: 1006 });
    }
    expect(state?.connection).toBe("closed");
    const last = FakeSocket.last;
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.last).toBe(last);
  });

  it("notices a round that has gone silent, but not a quiet lobby", () => {
    socket.receive({ type: "lg.welcome", tickMs: 160, game: game("lobby") });
    vi.advanceTimersByTime(60_000);
    expect(state?.connection).toBe("open");
    startRound();
    vi.advanceTimersByTime(5_000);
    expect(state?.connection).toBe("reconnecting");
  });

  it("doesn't try again when the server refuses, or when the first connection fails", () => {
    startRound();
    socket.receive({ type: "lg.rejected", reason: "replaced" });
    socket.onclose?.({ code: 1008 });
    expect(state).toMatchObject({ connection: "closed", rejected: "replaced" });

    session = new OnlineSession("http://localhost:3000", "g2", (next) => (state = next));
    FakeSocket.last.onclose?.({ code: 1006 });
    expect(state?.connection).toBe("closed");
  });

  it("forgets its place when leaving, but not when only hanging up", () => {
    const helloToken = () => {
      session = new OnlineSession("http://localhost:3000", "g1", () => undefined);
      FakeSocket.last.onopen?.();
      return FakeSocket.last.messages()[0];
    };
    startRound();
    session.close();
    expect(helloToken()).toMatchObject({ resumeToken: "secret" });
    session.leave();
    session.close();
    expect(helloToken()).not.toHaveProperty("resumeToken");
  });
});
