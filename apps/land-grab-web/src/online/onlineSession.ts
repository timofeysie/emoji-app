import { RECONNECT_MS, type AvatarGrid, type Direction, type QueuedInput } from "@emoji-app/land-grab-core";
import {
  LAND_GRAB_WS_PATH,
  PROTOCOL_VERSION,
  serverMessageSchema,
  type ClientMessage,
} from "@emoji-app/land-grab-protocol";
import webPackage from "../../package.json";
import { loadResumeToken, saveResumeToken } from "./resumeTokens";
import { applyServerMessage, INITIAL_ONLINE_STATE, type OnlineState } from "./onlineState";
import { predictBoat, TickClock, withPredictedBoat, type PredictedBoat } from "./prediction";

/** Between attempts to get a lost connection back. */
const RETRY_MS = 1_000;

/** A round ticks several times a second, so this much silence means the connection is dead. */
const SILENCE_MS = 5_000;

/** How often to measure the round trip. */
const PING_MS = 1_000;

/** WebSocket close code for "policy violation": the server said no, so don't try again. */
const CLOSE_POLICY = 1008;

/** The WebSocket address for a server given as `https://host` or `http://host:port`. */
export function onlineSocketUrl(serverUrl: string): string {
  const url = new URL(LAND_GRAB_WS_PATH, serverUrl);
  url.protocol = url.protocol.replace("http", "ws");
  return url.href;
}

/** How the connection is doing, for testers (`?stats` in the address). */
export interface OnlineStats {
  delayMs: number | null;
  /** Times the server put this person's boat somewhere other than predicted. */
  corrections: number;
}

/**
 * One person in one online game: sends their choices, and turns what the server
 * says into an `OnlineState`, with their own boat run ahead to hide the delay. A lost connection is retried for `RECONNECT_MS`,
 * which is how long the server keeps their boat.
 */
export class OnlineSession {
  /** What the server said. `onChange` gets this with the boat's predicted place. */
  private state = INITIAL_ONLINE_STATE;
  private socket!: WebSocket;
  private seq = 0;
  /** Inputs the server hasn't played yet, as far as we know. */
  private inputs: QueuedInput[] = [];
  private lastInput: { direction: Direction; tick: number } | null = null;
  private clock = new TickClock(INITIAL_ONLINE_STATE.tickMs);
  /** The tick the boat is shown on, and where. Null while it isn't predicted. */
  private shown: { tick: number; boat: PredictedBoat } | null = null;
  private predicting = true;
  private corrections = 0;
  private pingId = 0;
  private pingSentAt = 0;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private stepTimer: ReturnType<typeof setTimeout> | undefined;
  private lostAt: number | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly serverUrl: string,
    private readonly gameId: string,
    private readonly onChange: (state: OnlineState) => void,
  ) {
    this.open();
  }

  join(name: string, avatar: AvatarGrid | null): void {
    this.send({ type: "lg.join", name, avatar });
  }

  /**
   * Turn the boat. A held key repeats about 30 times a second, which the server
   * would cut us off for, so the same direction goes out at most once per tick.
   */
  steer(direction: Direction): void {
    const { connection, game, playerId, round } = this.state;
    if (connection !== "open" || !playerId || !round || game?.phase !== "playing") return;
    // The next step this person will see their boat take.
    const tick = (this.shown?.tick ?? round.tick) + 1;
    if (this.lastInput?.direction === direction && this.lastInput.tick === tick) return;
    this.lastInput = { direction, tick };
    this.seq += 1;
    this.inputs.push({ seq: this.seq, tick, direction });
    this.send({ type: "lg.input", seq: this.seq, tick, direction });
  }

  /** Run this person's boat ahead of the server, or show it as the server says, to compare the two. */
  setPredicting(predicting: boolean): void {
    this.predicting = predicting;
    this.show();
  }

  stats(): OnlineStats {
    return { delayMs: this.clock.delayMs, corrections: this.corrections };
  }

  /** Give up the place for good. A bot steers on if a round is running. */
  leave(): void {
    this.send({ type: "lg.leave" });
    saveResumeToken(this.gameId, undefined);
  }

  /** Hang up, and stop trying to reconnect. Without `leave`, the place can still be won back for a while. */
  close(): void {
    clearTimeout(this.retryTimer);
    clearTimeout(this.silenceTimer);
    clearTimeout(this.stepTimer);
    clearInterval(this.pingTimer);
    this.socket.onopen = null;
    this.socket.onmessage = null;
    this.socket.onclose = null;
    this.socket.close();
  }

  private open(): void {
    this.seq = 0;
    this.inputs = [];
    this.lastInput = null;
    this.shown = null;
    this.socket = new WebSocket(onlineSocketUrl(this.serverUrl));
    this.socket.onopen = () =>
      this.send({
        type: "lg.hello",
        gameId: this.gameId,
        protocolVersion: PROTOCOL_VERSION,
        clientVersion: webPackage.version,
        resumeToken: loadResumeToken(this.gameId),
      });
    this.socket.onmessage = (event) => this.receive(String(event.data));
    this.socket.onclose = (event) => (event.code === CLOSE_POLICY ? this.giveUp() : this.lose());
    this.silenceTimer = setTimeout(() => this.lose(), SILENCE_MS);
  }

  /** The connection is gone. Try again, unless there never was one or it has taken too long. */
  private lose(): void {
    this.close();
    this.lostAt ??= Date.now();
    if (!this.state.game || Date.now() - this.lostAt >= RECONNECT_MS) {
      this.giveUp();
      return;
    }
    this.update({ ...this.state, connection: "reconnecting" });
    this.retryTimer = setTimeout(() => this.open(), RETRY_MS);
  }

  private giveUp(): void {
    this.close();
    this.update({ ...this.state, connection: "closed" });
  }

  private receive(text: string): void {
    clearTimeout(this.silenceTimer);
    let next: OnlineState;
    try {
      const message = serverMessageSchema.parse(JSON.parse(text));
      next = applyServerMessage(this.state, message);
      if (message.type === "lg.welcome") {
        this.lostAt = null;
        this.clock = new TickClock(message.tickMs);
        this.startPinging();
      }
      if (message.type === "lg.pong" && message.id === this.pingId) {
        this.clock.addRoundTrip(performance.now() - this.pingSentAt);
      }
      if (message.type === "lg.snapshot" || message.type === "lg.tick") this.followServer(next);
      if (message.type === "lg.joined") saveResumeToken(this.gameId, message.resumeToken);
    } catch (error) {
      // Later ticks build on this one, so the board can't be trusted any more.
      console.error("[LANDGRAB] client | bad_server_message", error);
      this.giveUp();
      return;
    }
    if (next.game?.phase === "playing") this.silenceTimer = setTimeout(() => this.lose(), SILENCE_MS);
    this.update(next);
  }

  private startPinging(): void {
    const ping = () => {
      this.pingId += 1;
      this.pingSentAt = performance.now();
      this.send({ type: "lg.ping", id: this.pingId });
    };
    ping();
    this.pingTimer = setInterval(ping, PING_MS);
  }

  /** Take in a new tick from the server, and notice if it moves the boat from where we showed it. */
  private followServer({ round, playerId }: OnlineState): void {
    if (!round) return;
    this.clock.addServerTick(round.tick, performance.now());
    const boat = round.live.find((player) => player.id === playerId);
    this.inputs = this.inputs.filter((input) => input.seq > (boat?.ackSeq ?? 0));
    if (!boat?.alive || !this.shown || this.shown.tick < round.tick) return;
    const { head } = predictBoat(round, boat, this.inputs, this.shown.tick);
    if (head.row !== this.shown.boat.head.row || head.col !== this.shown.boat.head.col) this.corrections += 1;
  }

  /** Pass on the state with this person's boat moved ahead, and come back when it takes its next step. */
  private show(): void {
    clearTimeout(this.stepTimer);
    this.shown = null;
    const { connection, game, playerId, round } = this.state;
    const boat = round?.live.find((player) => player.id === playerId);
    const canPredict = this.predicting && this.clock.running && connection === "open" && game?.phase === "playing";
    if (!canPredict || !playerId || !round || !boat?.alive) {
      this.onChange(this.state);
      return;
    }
    const now = performance.now();
    const tick = this.clock.advance(now);
    this.shown = { tick, boat: predictBoat(round, boat, this.inputs, tick) };
    this.stepTimer = setTimeout(() => this.show(), this.clock.msToNextTick(now));
    this.onChange({ ...this.state, round: withPredictedBoat(round, playerId, this.shown.boat) });
  }

  private send(message: ClientMessage): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private update(state: OnlineState): void {
    this.state = state;
    this.show();
  }
}
