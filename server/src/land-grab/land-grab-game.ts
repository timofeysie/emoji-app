import { randomUUID } from 'crypto';
import {
  applyCaptureEvents,
  clearDeadChains,
  computeTotalScore,
  COUNTDOWN_MS,
  createInitialGameState,
  IDLE_START_MS,
  MULTIPLAYER_COL_COUNT,
  MULTIPLAYER_ROW_COUNT,
  PLAYER_COLORS,
  PLAYERS_PER_GAME,
  queueInput,
  RECONNECT_MS,
  setPlayerFacing,
  stepGame,
  takeInput,
  TICK_MS,
  type AvatarGrid,
  type BotType,
  type ChainMap,
  type Direction,
  type GameState,
  type QueuedInput,
} from '@emoji-app/land-grab-core';
import {
  encodeRuns,
  gridToCodes,
  type EndReason,
  type GameInfo,
  type GamePhase,
  type GameSummary,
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
  /** Hang up once what is queued has gone out. */
  close(code: number, reason: string): void;
};

export type LandGrabGameOptions = { id: string; name: string };

/** WebSocket close code for "policy violation". Clients don't reconnect after it. */
export const CLOSE_POLICY = 1008;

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
  /** Taken out by the referee, so it can't simply join again. */
  removed: boolean;
  missedTicks: boolean;
  /** Messages it may still send now, as of `allowanceAt`. */
  allowance: number;
  allowanceAt: number;
  /** Cut off, and waiting for its `disconnect`. */
  dropped: boolean;
};

/** A place a person holds. It outlives a lost connection by `RECONNECT_MS`. */
type Seat = {
  resumeToken: string;
  /** Null while the person is away and a bot steers for them. */
  client: GameClient | null;
  awayTimer: NodeJS.Timeout | null;
};

/**
 * One multiplayer game: its connections, its roster and its tick loop. The rules
 * all live in `land-grab-core`; this decides who is playing and who is told what.
 *
 * The phases are `ready` → `lobby` → `countdown` → `playing` → `results`, then
 * `lobby` again. The referee's methods return false when the phase doesn't allow them.
 */
export class LandGrabGame {
  readonly id: string;
  readonly name: string;

  private phase: GamePhase = 'ready';
  private roster: RosterPlayer[] = [];
  /** People's places, by player id. The rest of the roster is bots. */
  private readonly seats = new Map<string, Seat>();
  private readonly connections = new Map<GameClient, Connection>();
  /** The last accepted `lg.input` `seq` of each player. */
  private readonly lastSeq = new Map<string, number>();
  /** Accepted inputs waiting for their tick, by player id. */
  private readonly queues = new Map<string, QueuedInput[]>();
  /** The `seq` of each player's last input that has been played. */
  private readonly playedSeq = new Map<string, number>();

  private state: GameState | null = null;
  /** The board as last sent, to work out what changed. */
  private codes: number[] = [];
  private chains: ChainMap = {};
  /** Ticks each person's boat has sat waiting for a first input. */
  private readonly idleTicks = new Map<string, number>();
  /** The last round's `lg.ended`, for anyone who connects during `results`. */
  private ended: ServerMessage | null = null;

  /** How this round's ticks and inputs have kept time. See `logRound`. */
  private timing = newTiming();

  private tickTimer: NodeJS.Timeout | null = null;
  private countdownTimer: NodeJS.Timeout | null = null;
  private countdownEndsAt = 0;

  constructor(options: LandGrabGameOptions) {
    this.id = options.id;
    this.name = options.name;
  }

  info(): GameInfo {
    const countdownMs =
      this.phase === 'countdown' ? Math.max(0, Math.round(this.countdownEndsAt - performance.now())) : null;
    return { id: this.id, name: this.name, phase: this.phase, players: this.roster, countdownMs };
  }

  summary(): GameSummary {
    return { id: this.id, name: this.name, phase: this.phase, playerCount: this.seats.size };
  }

  /** Start telling a client about this game. A valid `resumeToken` also gives it its place back. */
  connect(client: GameClient, resumeToken?: string): void {
    const playerId = resumeToken === undefined ? null : this.seatWithToken(resumeToken);
    // First, so the news goes to the others and this client starts with `lg.welcome`.
    if (playerId) this.resume(client, playerId);
    this.connections.set(client, {
      playerId,
      removed: false,
      missedTicks: false,
      allowance: MESSAGE_BURST,
      allowanceAt: performance.now(),
      dropped: false,
    });
    this.send(client, {
      type: 'lg.welcome',
      tickMs: TICK_MS,
      game: this.info(),
      ...(playerId && { playerId }),
    });
    if (this.state) this.send(client, this.snapshot(this.state));
    if (this.ended) this.send(client, this.ended);
  }

  /**
   * The client's socket is gone. Its place is free at once in the lobby. Once the
   * countdown has begun, a bot steers and the person has `RECONNECT_MS` to return.
   */
  disconnect(client: GameClient): void {
    const playerId = this.connections.get(client)?.playerId;
    this.connections.delete(client);
    const seat = playerId ? this.seats.get(playerId) : undefined;
    if (!playerId || !seat) return;
    if (this.phase === 'lobby') {
      this.vacate(playerId);
      return;
    }
    seat.client = null;
    seat.awayTimer = setTimeout(() => this.vacate(playerId), RECONNECT_MS);
    if (this.phase === 'countdown' || this.phase === 'playing') {
      this.setBotSteers(playerId, true);
      this.broadcastInfo();
    }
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
    if (connection.removed) return 'removed';
    if (connection.playerId) return 'already_joined';
    if (this.phase !== 'lobby') return 'not_open';
    const place = this.freePlace();
    if (place === null) return 'game_full';

    const playerId = playerIdOf(place);
    const resumeToken = randomUUID();
    connection.playerId = playerId;
    this.seats.set(playerId, { resumeToken, client, awayTimer: null });
    this.roster = [...this.roster, { id: playerId, name, color: PLAYER_COLORS[place], avatar, isBot: false }];
    this.send(client, { type: 'lg.joined', playerId, resumeToken });
    this.broadcastInfo();
    return null;
  }

  /** Give up the place for good. During a round a bot steers on. */
  leave(client: GameClient): void {
    const playerId = this.connections.get(client)?.playerId;
    if (playerId) this.vacate(playerId);
  }

  /**
   * Steer on the tick the client meant it for, or on the next one if that has
   * passed. Old or repeated `seq` values are dropped.
   */
  input(client: GameClient, seq: number, tick: number, direction: Direction): void {
    const playerId = this.connections.get(client)?.playerId;
    if (!playerId || !this.state || this.phase !== 'playing') return;
    if (seq <= (this.lastSeq.get(playerId) ?? 0)) return;
    this.lastSeq.set(playerId, seq);
    const queue = this.queues.get(playerId) ?? [];
    this.queues.set(playerId, queue);
    queueInput(queue, { seq, tick, direction }, this.state.tick);
    if (tick <= this.state.tick) this.timing.lateInputs += 1;
    this.timing.inputs += 1;
  }

  /** Answer a client that is measuring its round trip. */
  pong(client: GameClient, id: number): void {
    this.send(client, { type: 'lg.pong', id });
  }

  // ---- Referee ----

  /** Let people join: the first round, or the next one. Everyone joins again. */
  open(): boolean {
    if (this.phase !== 'ready' && this.phase !== 'results') return false;
    this.clearRound('lobby');
    return true;
  }

  /** Stop letting people join, and empty the lobby. */
  cancel(): boolean {
    if (this.phase !== 'lobby') return false;
    this.clearRound('ready');
    return true;
  }

  /** Begin the countdown to a round. Needs at least one person; bots fill the other places. */
  start(): boolean {
    if (this.phase !== 'lobby' || this.seats.size === 0) return false;
    this.phase = 'countdown';
    this.countdownEndsAt = performance.now() + COUNTDOWN_MS;
    this.countdownTimer = setTimeout(() => this.beginRound(), COUNTDOWN_MS);
    this.broadcastInfo();
    return true;
  }

  /** Stop the round early. No one wins. */
  endRound(): boolean {
    if (this.phase !== 'playing') return false;
    this.end('referee');
    return true;
  }

  /** Take a person out. During a round a bot steers on, without their name and avatar. */
  removePlayer(playerId: string): boolean {
    const seat = this.seats.get(playerId);
    if (!seat || this.phase === 'results') return false;
    if (this.phase === 'playing') {
      this.updateRosterPlayer(playerId, { name: `Bot ${playerId.slice(1)}`, avatar: null });
    }
    const connection = seat.client && this.connections.get(seat.client);
    if (connection) connection.removed = true;
    this.vacate(playerId);
    if (seat.client) this.send(seat.client, { type: 'lg.rejected', reason: 'removed' });
    return true;
  }

  /** Hang up on everyone and stop for good. Only between rounds. */
  close(): boolean {
    if (this.phase !== 'ready' && this.phase !== 'results') return false;
    for (const client of [...this.connections.keys()]) this.refuse(client, 'game_closed');
    this.dispose();
    return true;
  }

  /** Stop every timer. The game can't be used afterwards. */
  dispose(): void {
    this.stopTicking();
    this.stopCountdown();
    this.clearSeats();
  }

  // ---- Rounds ----

  private beginRound(): void {
    this.stopCountdown();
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
      this.roster.map(({ id, name, color, isBot }) => {
        // Someone who is away isn't a bot to the rules: they may be back.
        const isPerson = this.seats.has(id);
        return { id, label: name, color, isBot: !isPerson, autopilot: isPerson && isBot, botType: botTypes.get(id) };
      }),
    );
    this.codes = gridToCodes(this.state.grid, this.state.playerOrder);
    this.chains = {};
    this.lastSeq.clear();
    this.queues.clear();
    this.playedSeq.clear();
    this.idleTicks.clear();
    this.timing = newTiming();
    for (const connection of this.connections.values()) connection.missedTicks = false;

    this.phase = 'playing';
    this.broadcastInfo();
    this.broadcast(this.snapshot(this.state));
    this.timing.lastTickAt = performance.now();
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
  }

  private tick(): void {
    if (!this.state) return;
    const startedAt = performance.now();
    // The badge game runs in this process too: a fault here must not stop it.
    try {
      this.playInputs(this.state);
      this.startIdleBoats(this.state);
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
      this.timeTick(startedAt);
      if (state.winnerId) this.end('winner');
    } catch (error) {
      console.error(`[LANDGRAB] server | tick_failed | gameId=${this.id}`, error);
      this.end('error');
    }
  }

  /** Steer each person's boat with the input meant for the coming tick. */
  private playInputs(state: GameState): void {
    for (const [id, queue] of this.queues) {
      const input = takeInput(queue, state.tick + 1);
      if (!input) continue;
      setPlayerFacing(state, id, input.direction);
      this.playedSeq.set(id, input.seq);
    }
  }

  /** Forget a player's inputs, when someone else takes the helm. */
  private clearInputs(playerId: string): void {
    this.lastSeq.delete(playerId);
    this.queues.delete(playerId);
    this.playedSeq.delete(playerId);
  }

  private timeTick(startedAt: number): void {
    const { timing } = this;
    const workMs = performance.now() - startedAt;
    timing.ticks += 1;
    timing.workMs += workMs;
    timing.maxWorkMs = Math.max(timing.maxWorkMs, workMs);
    timing.maxGapMs = Math.max(timing.maxGapMs, startedAt - timing.lastTickAt);
    timing.lastTickAt = startedAt;
  }

  /** One line per round, to see how the server and the players' connections coped. */
  private logRound(reason: EndReason): void {
    const { ticks, workMs, maxWorkMs, maxGapMs, inputs, lateInputs } = this.timing;
    console.log(
      `[LANDGRAB] server | round_ended | gameId=${this.id} reason=${reason} ticks=${ticks}` +
        ` tickMeanMs=${(workMs / Math.max(1, ticks)).toFixed(2)} tickMaxMs=${maxWorkMs.toFixed(1)}` +
        ` gapMaxMs=${maxGapMs.toFixed(0)} inputs=${inputs} lateInputs=${lateInputs}`,
    );
  }

  /** Nobody sits out a round: a boat with no first input sets off the way it faces. */
  private startIdleBoats(state: GameState): void {
    for (const id of this.seats.keys()) {
      const player = state.players[id];
      const waiting = player.alive && !player.hasStarted;
      const ticks = waiting ? (this.idleTicks.get(id) ?? 0) + 1 : 0;
      this.idleTicks.set(id, ticks);
      if (ticks * TICK_MS > IDLE_START_MS) setPlayerFacing(state, id, player.facing);
    }
  }

  private end(reason: EndReason): void {
    const state = this.state;
    if (this.phase !== 'playing' || !state) return;
    this.stopTicking();
    this.logRound(reason);
    this.phase = 'results';
    // Whoever is behind still gets to see the final board.
    for (const [client, connection] of this.connections) {
      if (connection.missedTicks) this.send(client, this.snapshot(state));
      connection.missedTicks = false;
    }
    const totalCells = state.rowCount * state.colCount;
    this.ended = {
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
    };
    this.broadcast(this.ended);
    this.broadcastInfo();
  }

  /** Forget the last round and everyone's places. Everyone stays connected, and joins again to play. */
  private clearRound(phase: 'ready' | 'lobby'): void {
    this.phase = phase;
    this.state = null;
    this.ended = null;
    this.roster = [];
    this.clearSeats();
    for (const connection of this.connections.values()) connection.playerId = null;
    this.broadcastInfo();
  }

  private stopTicking(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  private stopCountdown(): void {
    if (this.countdownTimer) clearTimeout(this.countdownTimer);
    this.countdownTimer = null;
  }

  // ---- Places ----

  private seatWithToken(resumeToken: string): string | null {
    for (const [playerId, seat] of this.seats) {
      if (seat.resumeToken === resumeToken) return playerId;
    }
    return null;
  }

  /** Put a returning person back in their place. */
  private resume(client: GameClient, playerId: string): void {
    const seat = this.seats.get(playerId)!;
    // Their old socket may not have noticed yet that it's dead.
    const old = seat.client;
    if (seat.awayTimer) clearTimeout(seat.awayTimer);
    seat.awayTimer = null;
    seat.client = client;
    this.clearInputs(playerId);
    if (old) this.refuse(old, 'replaced');
    if (this.phase === 'countdown' || this.phase === 'playing') {
      this.setBotSteers(playerId, false);
      this.broadcastInfo();
    }
  }

  /** Free a person's place for good. */
  private vacate(playerId: string): void {
    const seat = this.seats.get(playerId);
    if (!seat) return;
    if (seat.awayTimer) clearTimeout(seat.awayTimer);
    this.seats.delete(playerId);
    const connection = seat.client && this.connections.get(seat.client);
    if (connection) connection.playerId = null;

    if (this.phase === 'playing') {
      this.setBotSteers(playerId, true);
      this.broadcastInfo();
      if (this.seats.size === 0) this.end('no_people');
    } else if (this.phase === 'lobby' || this.phase === 'countdown') {
      this.roster = this.roster.filter((player) => player.id !== playerId);
      if (this.phase === 'countdown' && this.seats.size === 0) {
        this.stopCountdown();
        this.phase = 'lobby';
      }
      this.broadcastInfo();
    }
  }

  private clearSeats(): void {
    for (const { awayTimer } of this.seats.values()) if (awayTimer) clearTimeout(awayTimer);
    this.seats.clear();
  }

  private setBotSteers(playerId: string, isBot: boolean): void {
    const player = this.state?.players[playerId];
    if (player) player.autopilot = isBot;
    // A turn still queued would fight the bot.
    if (isBot) this.clearInputs(playerId);
    this.updateRosterPlayer(playerId, { isBot });
  }

  private updateRosterPlayer(playerId: string, change: Partial<RosterPlayer>): void {
    this.roster = this.roster.map((player) => (player.id === playerId ? { ...player, ...change } : player));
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
      const { head, facing, alive, ownedCount, hasStarted } = state.players[id];
      return { id, head, facing, alive, ownedCount, started: hasStarted, ackSeq: this.playedSeq.get(id) ?? 0 };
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

  /** Say why, then hang up. The client is forgotten now, so its `disconnect` changes nothing. */
  private refuse(client: GameClient, reason: RejectReason): void {
    this.send(client, { type: 'lg.rejected', reason });
    this.connections.delete(client);
    client.close(CLOSE_POLICY, reason);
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

function newTiming() {
  return { ticks: 0, workMs: 0, maxWorkMs: 0, maxGapMs: 0, lastTickAt: 0, inputs: 0, lateInputs: 0 };
}

function playerIdOf(place: number): string {
  return `p${place + 1}`;
}
