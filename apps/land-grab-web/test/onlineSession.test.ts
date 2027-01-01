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
  onclose: (() => void) | null = null;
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
  /** What was sent, as the server would read it. */
  messages() {
    return this.sent.map(parseClientMessage);
  }
}

const player = { id: "p1", name: "Ann", color: 1, avatar: null, isBot: false };
const game = (phase: GameInfo["phase"]): GameInfo => ({ id: "dev", name: "Dev", phase, players: [player] });
const live = { id: "p1", head: { row: 0, col: 0 }, facing: "up" as const, alive: true, ownedCount: 1, ackSeq: 0 };

describe("OnlineSession", () => {
  let state: OnlineState | undefined;
  let session: OnlineSession;
  let socket: FakeSocket;

  beforeEach(() => {
    vi.stubGlobal("WebSocket", FakeSocket);
    session = new OnlineSession("https://game.example.com", "dev", (next) => (state = next));
    socket = FakeSocket.last;
    socket.onopen?.();
    socket.sent = [];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    state = undefined;
  });

  function startRound() {
    socket.receive({ type: "lg.welcome", tickMs: 160, game: game("lobby") });
    socket.receive({ type: "lg.joined", playerId: "p1" });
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
    new OnlineSession("http://localhost:3000", "dev", () => undefined);
    FakeSocket.last.onopen?.();
    expect(FakeSocket.last.messages()).toEqual([expect.objectContaining({ type: "lg.hello", gameId: "dev" })]);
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
    expect(socket.sent).toEqual([]);
  });

  it("closes on a message it can't read", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    startRound();
    socket.receive({ type: "lg.tick", tick: 1, cells: [[3, 9, 1]], players: [], captures: [] });
    expect(state?.connection).toBe("closed");
    expect(socket.readyState).toBe(3);
  });

  it("reports a lost connection, but not one it closed itself", () => {
    startRound();
    socket.onclose?.();
    expect(state?.connection).toBe("closed");
    session.close();
    expect(socket.onclose).toBeNull();
  });
});
