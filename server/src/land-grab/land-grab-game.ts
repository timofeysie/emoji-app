import {
  applyCaptureEvents,
  clearDeadChains,
  computeTotalScore,
  createInitialGameState,
  MULTIPLAYER_COL_COUNT,
  MULTIPLAYER_ROW_COUNT,
  PLAYER_COLORS,
  PLAYERS_PER_GAME,
  setPlayerFacing,
  stepGame,
  TICK_MS,
  type AvatarGrid,
  type BotType,
  type ChainMap,
  type Direction,
  type GameState,
} from '@emoji-app/land-grab-core';
import {
  encodeRuns,
  gridToCodes,
  type EndReason,
  type GameInfo,
  type GamePhase,
  type LivePlayer,
  type RejectReason,
  type RosterPlayer,
  type ServerMessage,
} from '@emoji-app/land-grab-protocol';

/** One connected person's socket, as far as a game needs it. */
export type GameClient = {
  send(text: string): void;
  /** Bytes queued but not yet sent. */
  readonly bufferedAmount: number;
  /** Hang up at once, dropping whatever is queued. The owner then calls `disconnect`. */
  terminate(): void;
};

/** Runs rounds without a referee, for testing until step 3 adds one. */
export type AutoRun = {
  /** From the first join to the start, so others can join too. */
  startDelayMs: number;
  /** From the end of a round to the next lobby. */
  restartDelayMs: number;
};

export type LandGrabGameOptions = { id: string; name: string; autoRun?: AutoRun };

/** Past this, a client gets no ticks until it catches up, then one snapshot. */
export const MAX_BUFFERED_BYTES = 256 * 1024;

/** Past this, a client is cut off: other messages can't be skipped, and would pile up in memory. */
export const DISCONNECT_BUFFERED_BYTES = 1024 * 1024;

/**
 * Messages a client may send: this many at once (a stalled network delivers a
 * backlog together), refilled at this rate. Far more than steering needs.
 */
export const MESSAGE_BURST = 60;
export const MESSAGES_PER_SECOND = 30;

const BOT_TYPES: BotType[] = ['invader', 'rambler', 'surveyor'];

type Connection = {
  playerId: string | null;
  missedTicks: boolean;
  /** Messages it may still send now, as of `allowanceAt`. */
  allowance: number;
  allowanceAt: number;
  /** Cut off, and waiting for its `disconnect`. */
  dropped: boolean;
};

/**
 * One multiplayer game: its connections, its roster and its tick loop. The rules
 * all live in `land-grab-core`; this decides who is playing and who is told what.
 */
export class LandGrabGame {
  readonly id: string;
  readonly name: string;

  private phase: GamePhase = 'lobby';
  private roster: RosterPlayer[] = [];
  private readonly connections = new Map<GameClient, Connection>();
  /** The last accepted `lg.input` `seq` of each player. */
  private readonly lastSeq = new Map<string, number>();

  private state: GameState | null = null;
  /** The board as last sent, to work out what changed. */
  private codes: number[] = [];
  private chains: ChainMap = {};

  private tickTimer: NodeJS.Timeout | null = null;
  private autoRunTimer: NodeJS.Timeout | null = null;
  private readonly autoRun: AutoRun | undefined;

  constructor(options: LandGrabGameOptions) {
    this.id = options.id;
    this.name = options.name;
    this.autoRun = options.autoRun;
  }

  info(): GameInfo {
    return { id: this.id, name: this.name, phase: this.phase, players: this.roster };
  }

  connect(client: GameClient): void {
    this.connections.set(client, {
      playerId: null,
      missedTicks: false,
      allowance: MESSAGE_BURST,
      allowanceAt: performance.now(),
      dropped: false,
    });
    this.send(client, { type: 'lg.welcome', tickMs: TICK_MS, game: this.info() });
    if (this.state && this.phase === 'playing') {
      this.send(client, this.snapshot(this.state));
    }
  }

  disconnect(client: GameClient): void {
    this.leave(client);
    this.connections.delete(client);
  }

  /** Count one message from a client. False, and the client is cut off, once it sends too many. */
  allowMessage(client: GameClient): boolean {
    const connection = this.connections.get(client);
    if (!connection || connection.dropped) return false;
    const now = performance.now();
    const refill = ((now - connection.allowanceAt) / 1000) * MESSAGES_PER_SECOND;
    connection.allowance = Math.min(MESSAGE_BURST, connection.allowance + refill);
    connection.allowanceAt = now;
    if (connection.allowance < 1) {
      this.drop(client, connection, 'too_many_messages');
      return false;
    }
    connection.allowance -= 1;
    return true;
  }

  /** Take a place in the lobby. Returns why not, or null once joined. */
  join(client: GameClient, name: string, avatar: AvatarGrid | null): RejectReason | null {
    const connection = this.connections.get(client);
    if (!connection) return 'game_not_found';
    if (connection.playerId) return 'already_joined';
    if (this.phase !== 'lobby') return 'not_open';
    const place = this.freePlace();
    if (place === null) return 'game_full';

    const playerId = playerIdOf(place);
    connection.playerId = playerId;
    this.roster = [...this.roster, { id: playerId, name, color: PLAYER_COLORS[place], avatar, isBot: false }];
    this.send(client, { type: 'lg.joined', playerId });
    this.broadcastInfo();
    this.scheduleAutoRun(this.autoRun?.startDelayMs, () => this.start());
    return null;
  }

  /** Give up the place. During a round a bot steers on. */
  leave(client: GameClient): void {
    const connection = this.connections.get(client);
    const playerId = connection?.playerId;
    if (!connection || !playerId) return;
    connection.playerId = null;

    if (this.phase === 'playing' && this.state) {
      this.state.players[playerId].autopilot = true;
      this.roster = this.roster.map((player) => (player.id === playerId ? { ...player, isBot: true } : player));
      this.broadcastInfo();
      if (!this.hasPeople()) this.end('no_people');
    } else if (this.phase === 'lobby') {
      this.roster = this.roster.filter((player) => player.id !== playerId);
      this.broadcastInfo();
    }
  }

  /**
   * Steer. Takes effect on the next tick, and the last turn before a tick wins,
   * as in offline practice. Old or repeated `seq` values are dropped.
   */
  input(client: GameClient, seq: number, direction: Direction): void {
    const playerId = this.connections.get(client)?.playerId;
    if (!playerId || !this.state || this.phase !== 'playing') return;
    if (seq <= (this.lastSeq.get(playerId) ?? 0)) return;
    this.lastSeq.set(playerId, seq);
    setPlayerFacing(this.state, playerId, direction);
  }

  /** Fill the empty places with bots and start the round. Needs at least one person. */
  start(): boolean {
    if (this.phase !== 'lobby' || !this.hasPeople()) return false;
    const botTypes = new Map<string, BotType>();
    for (let place = this.freePlace(); place !== null; place = this.freePlace()) {
      const botType = BOT_TYPES[place % BOT_TYPES.length];
      const id = playerIdOf(place);
      botTypes.set(id, botType);
      this.roster = [
        ...this.roster,
        { id, name: `${botType[0].toUpperCase()}${botType.slice(1)} ${place + 1}`, color: PLAYER_COLORS[place], avatar: null, isBot: true },
      ];
    }

    this.state = createInitialGameState(
      MULTIPLAYER_ROW_COUNT,
      MULTIPLAYER_COL_COUNT,
      this.roster.map(({ id, name, color, isBot }) => ({ id, label: name, color, isBot, botType: botTypes.get(id) })),
    );
    this.codes = gridToCodes(this.state.grid, this.state.playerOrder);
    this.chains = {};
    this.lastSeq.clear();
    for (const connection of this.connections.values()) connection.missedTicks = false;

    this.phase = 'playing';
    this.broadcastInfo();
    this.broadcast(this.snapshot(this.state));
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    return true;
  }

  /** Stop every timer. The game can't be used afterwards. */
  dispose(): void {
    this.stopTicking();
    if (this.autoRunTimer) clearTimeout(this.autoRunTimer);
    this.autoRunTimer = null;
  }

  private tick(): void {
    if (!this.state) return;
    // The badge game runs in this process too: a fault here must not stop it.
    try {
      const state = stepGame(this.state);
      this.state = state;
      const alive = new Set(state.playerOrder.filter((id) => state.players[id].alive));
      this.chains = clearDeadChains(applyCaptureEvents(this.chains, state.captureEvents), alive);

      const codes = gridToCodes(state.grid, state.playerOrder);
      const cells = encodeRuns(codes, this.codes);
      this.codes = codes;
      this.broadcastTick(state, {
        type: 'lg.tick',
        tick: state.tick,
        cells,
        players: this.livePlayers(state),
        captures: state.captureEvents,
      });
      if (state.winnerId) this.end('winner');
    } catch (error) {
      console.error(`[LANDGRAB] server | tick_failed | gameId=${this.id}`, error);
      this.end('error');
    }
  }

  private end(reason: EndReason): void {
    const state = this.state;
    if (this.phase !== 'playing' || !state) return;
    this.stopTicking();
    this.phase = 'results';
    const totalCells = state.rowCount * state.colCount;
    this.broadcast({
      type: 'lg.ended',
      reason,
      winnerId: reason === 'winner' ? state.winnerId : null,
      scores: state.playerOrder.map((id) => {
        const { ownedCount, captures } = state.players[id];
        const chainLength = this.chains[id]?.length ?? 0;
        return {
          playerId: id,
          score: computeTotalScore(ownedCount, chainLength, totalCells, state.playerOrder.length),
          ownedCount,
          captures,
        };
      }),
    });
    this.broadcastInfo();
    this.scheduleAutoRun(this.autoRun?.restartDelayMs, () => this.openLobby());
  }

  /** Back to an empty lobby. Everyone stays connected, and joins again to play. */
  private openLobby(): void {
    this.phase = 'lobby';
    this.state = null;
    this.roster = [];
    for (const connection of this.connections.values()) connection.playerId = null;
    this.broadcastInfo();
  }

  private stopTicking(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  private scheduleAutoRun(delayMs: number | undefined, action: () => void): void {
    if (delayMs === undefined || this.autoRunTimer) return;
    this.autoRunTimer = setTimeout(() => {
      this.autoRunTimer = null;
      action();
    }, delayMs);
  }

  private hasPeople(): boolean {
    return [...this.connections.values()].some((connection) => connection.playerId !== null);
  }

  /** The lowest place nobody has, or null when the game is full. */
  private freePlace(): number | null {
    for (let place = 0; place < PLAYERS_PER_GAME; place++) {
      if (!this.roster.some((player) => player.id === playerIdOf(place))) return place;
    }
    return null;
  }

  private livePlayers(state: GameState): LivePlayer[] {
    return state.playerOrder.map((id) => {
      const { head, facing, alive, ownedCount } = state.players[id];
      return { id, head, facing, alive, ownedCount, ackSeq: this.lastSeq.get(id) ?? 0 };
    });
  }

  private snapshot(state: GameState): ServerMessage {
    return {
      type: 'lg.snapshot',
      tick: state.tick,
      rowCount: state.rowCount,
      colCount: state.colCount,
      playerOrder: state.playerOrder,
      cells: encodeRuns(this.codes),
      players: this.livePlayers(state),
      chains: this.chains,
    };
  }

  /** A tick is only useful after every earlier one, so a slow client skips ahead by snapshot. */
  private broadcastTick(state: GameState, message: ServerMessage): void {
    const text = JSON.stringify(message);
    for (const [client, connection] of this.connections) {
      if (client.bufferedAmount > MAX_BUFFERED_BYTES && client.bufferedAmount <= DISCONNECT_BUFFERED_BYTES) {
        connection.missedTicks = true;
      } else if (connection.missedTicks) {
        connection.missedTicks = false;
        this.send(client, this.snapshot(state));
      } else {
        this.deliver(client, text);
      }
    }
  }

  private broadcastInfo(): void {
    this.broadcast({ type: 'lg.game', game: this.info() });
  }

  private broadcast(message: ServerMessage): void {
    const text = JSON.stringify(message);
    for (const client of this.connections.keys()) this.deliver(client, text);
  }

  private send(client: GameClient, message: ServerMessage): void {
    this.deliver(client, JSON.stringify(message));
  }

  /** Every message goes out through here, so no client's queue can grow without limit. */
  private deliver(client: GameClient, text: string): void {
    const connection = this.connections.get(client);
    if (!connection || connection.dropped) return;
    if (client.bufferedAmount > DISCONNECT_BUFFERED_BYTES) {
      this.drop(client, connection, 'not_reading');
    } else {
      client.send(text);
    }
  }

  /** Its place is freed by `disconnect`, not here: that broadcasts, and may be mid-broadcast now. */
  private drop(client: GameClient, connection: Connection, reason: string): void {
    connection.dropped = true;
    console.warn(`[LANDGRAB] server | client_dropped | gameId=${this.id} reason=${reason}`);
    client.terminate();
  }
}

function playerIdOf(place: number): string {
  return `p${place + 1}`;
}
