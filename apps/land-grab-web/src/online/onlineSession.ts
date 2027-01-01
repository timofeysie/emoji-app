import { RECONNECT_MS, type AvatarGrid, type Direction } from "@emoji-app/land-grab-core";
import {
  LAND_GRAB_WS_PATH,
  PROTOCOL_VERSION,
  serverMessageSchema,
  type ClientMessage,
} from "@emoji-app/land-grab-protocol";
import webPackage from "../../package.json";
import { loadResumeToken, saveResumeToken } from "./resumeTokens";
import { applyServerMessage, INITIAL_ONLINE_STATE, type OnlineState } from "./onlineState";

/** Between attempts to get a lost connection back. */
const RETRY_MS = 1_000;

/** A round ticks several times a second, so this much silence means the connection is dead. */
const SILENCE_MS = 5_000;

/** WebSocket close code for "policy violation": the server said no, so don't try again. */
const CLOSE_POLICY = 1008;

/** The WebSocket address for a server given as `https://host` or `http://host:port`. */
export function onlineSocketUrl(serverUrl: string): string {
  const url = new URL(LAND_GRAB_WS_PATH, serverUrl);
  url.protocol = url.protocol.replace("http", "ws");
  return url.href;
}

/**
 * One person in one online game: sends their choices, and turns what the server
 * says into an `OnlineState`. A lost connection is retried for `RECONNECT_MS`,
 * which is how long the server keeps their boat.
 */
export class OnlineSession {
  private state = INITIAL_ONLINE_STATE;
  private socket!: WebSocket;
  private seq = 0;
  private lastInput: { direction: Direction; tick: number } | null = null;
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
    const { game, playerId, round } = this.state;
    if (!playerId || !round || game?.phase !== "playing") return;
    const tick = round.tick + 1;
    if (this.lastInput?.direction === direction && this.lastInput.tick === tick) return;
    this.lastInput = { direction, tick };
    this.seq += 1;
    this.send({ type: "lg.input", seq: this.seq, tick, direction });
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
    this.socket.onopen = null;
    this.socket.onmessage = null;
    this.socket.onclose = null;
    this.socket.close();
  }

  private open(): void {
    this.seq = 0;
    this.lastInput = null;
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
      if (message.type === "lg.welcome") this.lostAt = null;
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

  private send(message: ClientMessage): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private update(state: OnlineState): void {
    this.state = state;
    this.onChange(state);
  }
}
