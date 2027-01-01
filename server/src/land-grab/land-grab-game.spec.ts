import * as core from '@emoji-app/land-grab-core';
import { applyRuns, serverMessageSchema, type ServerMessage } from '@emoji-app/land-grab-protocol';
import {
  DISCONNECT_BUFFERED_BYTES,
  LandGrabGame,
  MAX_BUFFERED_BYTES,
  MESSAGE_BURST,
  MESSAGES_PER_SECOND,
  type AutoRun,
} from './land-grab-game';

const { TICK_MS } = core;

class FakeClient {
  bufferedAmount = 0;
  messages: ServerMessage[] = [];
  terminate = jest.fn();

  send(text: string): void {
    this.messages.push(serverMessageSchema.parse(JSON.parse(text)));
  }

  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.messages.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }

  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> {
    const found = this.all(type).at(-1);
    if (!found) throw new Error(`No ${type} received`);
    return found;
  }
}

let game: LandGrabGame;

function newGame(autoRun?: AutoRun): LandGrabGame {
  game = new LandGrabGame({ id: 'g1', name: 'Test', autoRun });
  return game;
}

function connected(): FakeClient {
  const client = new FakeClient();
  game.connect(client);
  return client;
}

function joined(name = 'Ada'): FakeClient {
  const client = connected();
  expect(game.join(client, name, null)).toBeNull();
  return client;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  game.dispose();
  jest.useRealTimers();
});

describe('LandGrabGame lobby', () => {
  it('welcomes a connection without giving it a place', () => {
    newGame();
    const client = connected();
    expect(client.last('lg.welcome')).toMatchObject({ tickMs: TICK_MS, game: { phase: 'lobby', players: [] } });
  });

  it('gives each person their own id and color, and frees the place when they leave', () => {
    newGame();
    const ada = joined('Ada');
    const bo = joined('Bo');
    expect(ada.last('lg.joined').playerId).toBe('p1');
    expect(bo.last('lg.joined').playerId).toBe('p2');
    game.disconnect(ada);
    expect(bo.last('lg.game').game.players.map((p) => p.name)).toEqual(['Bo']);
    expect(joined('Cy').last('lg.joined').playerId).toBe('p1');
  });

  it('refuses a second join, a ninth player, and joining a running round', () => {
    newGame();
    const first = joined();
    expect(game.join(first, 'Again', null)).toBe('already_joined');
    for (let i = 0; i < 7; i++) joined(`P${i}`);
    const late = connected();
    expect(game.join(late, 'Late', null)).toBe('game_full');
    game.start();
    expect(game.join(late, 'Late', null)).toBe('not_open');
  });

  it('needs a person to start', () => {
    newGame();
    connected();
    expect(game.start()).toBe(false);
  });
});

describe('LandGrabGame round', () => {
  it('fills up with bots on a 40×60 board', () => {
    newGame();
    const ada = joined();
    expect(game.start()).toBe(true);
    const { players } = ada.last('lg.game').game;
    expect(players).toHaveLength(8);
    expect(players.filter((p) => p.isBot)).toHaveLength(7);
    expect(new Set(players.map((p) => p.color)).size).toBe(8);
    expect(ada.last('lg.snapshot')).toMatchObject({ tick: 0, rowCount: 40, colCount: 60 });
  });

  it('ticks at TICK_MS, and the ticks add up to the same board a late snapshot shows', () => {
    newGame();
    const ada = joined();
    game.start();
    const codes: number[] = new Array(2400).fill(0);
    applyRuns(codes, ada.last('lg.snapshot').cells);
    jest.advanceTimersByTime(TICK_MS * 30);
    const ticks = ada.all('lg.tick');
    expect(ticks.map((t) => t.tick)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    for (const tick of ticks) applyRuns(codes, tick.cells);

    const watcher = connected();
    const late: number[] = new Array(2400).fill(-1);
    applyRuns(late, watcher.last('lg.snapshot').cells);
    expect(codes).toEqual(late);
  });

  it('steers on the next tick, and drops repeated or old inputs', () => {
    newGame();
    const ada = joined();
    game.start();
    const me = () => ada.last('lg.tick').players.find((p) => p.id === 'p1');
    const home = ada.last('lg.snapshot').players[0].head;

    jest.advanceTimersByTime(TICK_MS);
    expect(me()).toMatchObject({ head: home, ackSeq: 0 }); // still until the first input

    game.input(ada, 2, 'left');
    game.input(ada, 2, 'right');
    game.input(ada, 1, 'right');
    jest.advanceTimersByTime(TICK_MS);
    expect(me()).toMatchObject({ head: { row: home.row, col: home.col - 1 }, facing: 'left', ackSeq: 2 });
  });

  it('ignores input from someone without a place', () => {
    newGame();
    const ada = joined();
    const watcher = connected();
    game.start();
    game.input(watcher, 1, 'left');
    jest.advanceTimersByTime(TICK_MS);
    expect(ada.last('lg.tick').players.every((p) => p.ackSeq === 0)).toBe(true);
  });

  it('hands a boat to a bot when its person goes, and ends once nobody is left', () => {
    newGame();
    const ada = joined('Ada');
    const bo = joined('Bo');
    game.start();
    game.disconnect(ada);
    expect(bo.last('lg.game').game.players[0]).toMatchObject({ name: 'Ada', isBot: true });
    jest.advanceTimersByTime(TICK_MS * 2);
    expect(bo.all('lg.tick')).toHaveLength(2);

    game.leave(bo);
    expect(bo.last('lg.ended')).toMatchObject({ reason: 'no_people', winnerId: null });
    expect(bo.last('lg.ended').scores).toHaveLength(8);
    jest.advanceTimersByTime(TICK_MS * 5);
    expect(bo.all('lg.tick')).toHaveLength(2);
  });

  it('announces the winner', () => {
    const step = core.stepGame;
    newGame();
    const ada = joined();
    game.start();
    const spy = jest.spyOn(corejs(), 'stepGame').mockImplementation((s) => ({ ...step(s), winnerId: 'p3' }));
    jest.advanceTimersByTime(TICK_MS);
    expect(spy).toHaveBeenCalled();
    expect(ada.last('lg.ended')).toMatchObject({ reason: 'winner', winnerId: 'p3' });
    expect(ada.last('lg.game').game.phase).toBe('results');
  });

  it('ends the round instead of crashing the server when a tick throws', () => {
    newGame();
    const ada = joined();
    game.start();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(corejs(), 'stepGame').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => jest.advanceTimersByTime(TICK_MS)).not.toThrow();
    expect(ada.last('lg.ended')).toMatchObject({ reason: 'error', winnerId: null });
  });

  it('skips ticks for a slow client, then sends one snapshot', () => {
    newGame();
    const ada = joined();
    game.start();
    ada.bufferedAmount = MAX_BUFFERED_BYTES + 1;
    jest.advanceTimersByTime(TICK_MS * 3);
    expect(ada.all('lg.tick')).toHaveLength(0);
    ada.bufferedAmount = 0;
    jest.advanceTimersByTime(TICK_MS * 2);
    expect(ada.last('lg.snapshot').tick).toBe(4);
    expect(ada.all('lg.tick').map((t) => t.tick)).toEqual([5]);
  });
});

describe('LandGrabGame limits', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => undefined));

  it('cuts off a client that stops reading, once, and keeps serving the others', () => {
    newGame();
    const stalled = joined('Stalled');
    const ada = joined('Ada');
    const before = stalled.messages.length;

    stalled.bufferedAmount = DISCONNECT_BUFFERED_BYTES;
    const bo = joined('Bo');
    expect(stalled.terminate).not.toHaveBeenCalled();
    expect(stalled.messages).toHaveLength(before + 1);

    stalled.bufferedAmount += 1;
    game.leave(bo);
    game.leave(ada);
    expect(stalled.terminate).toHaveBeenCalledTimes(1);
    expect(stalled.messages).toHaveLength(before + 1);
    expect(ada.terminate).not.toHaveBeenCalled();

    game.disconnect(stalled);
    expect(ada.last('lg.game').game.players).toEqual([]);
  });

  it('cuts off a stalled client on a tick too', () => {
    newGame();
    const ada = joined();
    game.start();
    ada.bufferedAmount = DISCONNECT_BUFFERED_BYTES + 1;
    jest.advanceTimersByTime(TICK_MS);
    expect(ada.terminate).toHaveBeenCalledTimes(1);
  });

  it('cuts off only the client that sends too much', () => {
    newGame();
    const ada = connected();
    const bo = connected();
    for (let i = 0; i < MESSAGE_BURST; i++) expect(game.allowMessage(ada)).toBe(true);
    expect(game.allowMessage(ada)).toBe(false);
    expect(ada.terminate).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(10_000);
    expect(game.allowMessage(ada)).toBe(false); // for good, not until it refills
    expect(game.allowMessage(bo)).toBe(true);
  });

  it('allows a steady stream at the limit', () => {
    newGame();
    const ada = connected();
    for (let second = 0; second < 10; second++) {
      for (let i = 0; i < MESSAGES_PER_SECOND; i++) expect(game.allowMessage(ada)).toBe(true);
      jest.advanceTimersByTime(1_000);
    }
    expect(ada.terminate).not.toHaveBeenCalled();
  });
});

describe('LandGrabGame autoRun', () => {
  it('starts after the first join, and reopens the lobby after the round', () => {
    newGame({ startDelayMs: 5_000, restartDelayMs: 10_000 });
    const ada = joined();
    jest.advanceTimersByTime(4_999);
    expect(ada.last('lg.game').game.phase).toBe('lobby');
    jest.advanceTimersByTime(1);
    expect(ada.last('lg.game').game.phase).toBe('playing');
    game.leave(ada);
    jest.advanceTimersByTime(10_000);
    expect(ada.last('lg.game').game).toMatchObject({ phase: 'lobby', players: [] });
    expect(game.join(ada, 'Ada', null)).toBeNull();
  });
});

/** The module object the game itself reads `stepGame` from. */
function corejs(): { stepGame: typeof core.stepGame } {
  return jest.requireActual('../../../packages/land-grab-core/dist/simulation');
}
