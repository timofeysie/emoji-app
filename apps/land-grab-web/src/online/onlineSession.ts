import type { AvatarGrid, Direction } from "@emoji-app/land-grab-core";
import {
  LAND_GRAB_WS_PATH,
  PROTOCOL_VERSION,
  serverMessageSchema,
  type ClientMessage,
} from "@emoji-app/land-grab-protocol";
import webPackage from "../../package.json";
import { applyServerMessage, INITIAL_ONLINE_STATE, type OnlineState } from "./onlineState";

/** The one game the server runs until referees can create them (step 3 of the multiplayer plan). */
export const DEV_GAME_ID = "dev";

/** The WebSocket address for a server given as `https://host` or `http://host:port`. */
export function onlineSocketUrl(serverUrl: string): string {
  const url = new URL(LAND_GRAB_WS_PATH, serverUrl);
  url.protocol = url.protocol.replace("http", "ws");
  return url.href;
}

/**
 * One connection to one online game: sends this person's choices, and turns what
 * the server says into an `OnlineState`. It doesn't reconnect; open a new one.
 */
export class OnlineSession {
  private state = INITIAL_ONLINE_STATE;
  private readonly socket: WebSocket;
  private seq = 0;
  private lastInput: { direction: Direction; tick: number } | null = null;

  constructor(
    serverUrl: string,
    gameId: string,
    private readonly onChange: (state: OnlineState) => void,
  ) {
    this.socket = new WebSocket(onlineSocketUrl(serverUrl));
    this.socket.onopen = () =>
      this.send({
        type: "lg.hello",
        gameId,
        protocolVersion: PROTOCOL_VERSION,
        clientVersion: webPackage.version,
      });
    this.socket.onmessage = (event) => this.receive(String(event.data));
    this.socket.onclose = () => this.update({ ...this.state, connection: "closed" });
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

  /** Hang up. In the lobby this frees the place; during a round a bot steers on. */
  close(): void {
    this.socket.onopen = null;
    this.socket.onmessage = null;
    this.socket.onclose = null;
    this.socket.close();
  }

  private receive(text: string): void {
    let next: OnlineState;
    try {
      next = applyServerMessage(this.state, serverMessageSchema.parse(JSON.parse(text)));
    } catch (error) {
      // Later ticks build on this one, so the board can't be trusted any more.
      console.error("[LANDGRAB] client | bad_server_message", error);
      this.close();
      this.update({ ...this.state, connection: "closed" });
      return;
    }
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
