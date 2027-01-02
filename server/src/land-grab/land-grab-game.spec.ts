import * as core from '@emoji-app/land-grab-core';
import { applyRuns, serverMessageSchema, type ServerMessage } from '@emoji-app/land-grab-protocol';
import {
  DISCONNECT_BUFFERED_BYTES,
  LandGrabGame,
  MAX_BUFFERED_BYTES,
  MESSAGE_BURST,
  MESSAGES_PER_SECOND,
} from './land-grab-game';

const { COUNTDOWN_MS, IDLE_START_MS, RECONNECT_MS, TICK_MS } = core;

class FakeClient {
  bufferedAmount = 0;
  messages: ServerMessage[] = [];
  terminate = jest.fn();
  close = jest.fn();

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

/** A game that is open for joining. */
function newGame(): LandGrabGame {
  game = new LandGrabGame({ id: 'g1', name: 'Test' });
  game.open();
  return game;
}

/** Start, and sit through the countdown. */
function startRound(): void {
  expect(game.start()).toBe(true);
  jest.advanceTimersByTime(COUNTDOWN_MS);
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
    startRound();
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
    startRound();
    const { players } = ada.last('lg.game').game;
    expect(players).toHaveLength(8);
    expect(players.filter((p) => p.isBot)).toHaveLength(7);
    expect(new Set(players.map((p) => p.color)).size).toBe(8);
    expect(ada.last('lg.snapshot')).toMatchObject({ tick: 0, rowCount: 40, colCount: 60 });
  });

  it('ticks at TICK_MS, and the ticks add up to the same board a late snapshot shows', () => {
    newGame();
    const ada = joined();
    startRound();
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
    startRound();
    const me = () => ada.last('lg.tick').players.find((p) => p.id === 'p1');
    const home = ada.last('lg.snapshot').players[0].head;

    jest.advanceTimersByTime(TICK_MS);
    expect(me()).toMatchObject({ head: home, ackSeq: 0 }); // still until the first input

    game.input(ada, 2, 1, 'left');
    game.input(ada, 2, 1, 'right');
    game.input(ada, 1, 1, 'right');
    jest.advanceTimersByTime(TICK_MS);
    expect(me()).toMatchObject({ head: { row: home.row, col: home.col - 1 }, facing: 'left', ackSeq: 2 });
  });

  it('plays an input on the tick it is meant for, and says so only then', () => {
    newGame();
    const ada = joined();
    startRound();
    const me = () => ada.last('lg.tick').players[0];
    const home = ada.last('lg.snapshot').players[0].head;
    game.input(ada, 1, 2, 'left');
    game.input(ada, 2, 4, 'up');
    jest.advanceTimersByTime(TICK_MS);
    expect(me()).toMatchObject({ head: home, started: false, ackSeq: 0 });
    jest.advanceTimersByTime(TICK_MS);
    expect(me()).toMatchObject({ head: { row: home.row, col: home.col - 1 }, started: true, ackSeq: 1 });
    jest.advanceTimersByTime(TICK_MS);
    expect(me()).toMatchObject({ facing: 'left', ackSeq: 1 });
    jest.advanceTimersByTime(TICK_MS);
    expect(me()).toMatchObject({ facing: 'up', ackSeq: 2 });
  });

  it('forgets queued turns when a bot takes over', () => {
    newGame();
    joined('Bo');
    const ada = joined('Ada');
    startRound();
    game.input(ada, 1, 5, 'left');
    const { resumeToken } = ada.last('lg.joined');
    game.disconnect(ada);
    const again = new FakeClient();
    game.connect(again, resumeToken);
    jest.advanceTimersByTime(TICK_MS * 6);
    expect(again.last('lg.tick').players[1].ackSeq).toBe(0);
  });

  it('ignores input from someone without a place', () => {
    newGame();
    const ada = joined();
    const watcher = connected();
    startRound();
    game.input(watcher, 1, 1, 'left');
    jest.advanceTimersByTime(TICK_MS);
    expect(ada.last('lg.tick').players.every((p) => p.ackSeq === 0)).toBe(true);
  });

  it('hands a boat to a bot when its person goes, and ends once nobody is left', () => {
    newGame();
    const ada = joined('Ada');
    const bo = joined('Bo');
    startRound();
    game.leave(ada);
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
    startRound();
    const spy = jest.spyOn(corejs(), 'stepGame').mockImplementation((s) => ({ ...step(s), winnerId: 'p3' }));
    jest.advanceTimersByTime(TICK_MS);
    expect(spy).toHaveBeenCalled();
    expect(ada.last('lg.ended')).toMatchObject({ reason: 'winner', winnerId: 'p3' });
    expect(ada.last('lg.game').game.phase).toBe('results');
  });

  it('ends the round instead of crashing the server when a tick throws', () => {
    newGame();
    const ada = joined();
    startRound();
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
    startRound();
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
    startRound();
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

describe('LandGrabGame referee', () => {
  it('only allows the moves of the current phase', () => {
    game = new LandGrabGame({ id: 'g1', name: 'Test' });
    const phase = () => game.info().phase;
    const ada = connected();
    expect(phase()).toBe('ready');
    expect(game.join(ada, 'Ada', null)).toBe('not_open');
    expect([game.cancel(), game.start(), game.endRound()]).toEqual([false, false, false]);

    expect(game.open()).toBe(true);
    expect([game.open(), game.start(), game.endRound(), game.close()]).toEqual([false, false, false, false]);
    expect(game.join(ada, 'Ada', null)).toBeNull();
    expect(game.cancel()).toBe(true);
    expect(ada.last('lg.game').game).toMatchObject({ phase: 'ready', players: [] });

    game.open();
    game.join(ada, 'Ada', null);
    expect(game.start()).toBe(true);
    expect(phase()).toBe('countdown');
    expect([game.open(), game.cancel(), game.start(), game.endRound(), game.close()]).not.toContain(true);
    jest.advanceTimersByTime(COUNTDOWN_MS);
    expect(phase()).toBe('playing');
    expect([game.open(), game.cancel(), game.start(), game.close()]).not.toContain(true);
    expect(game.endRound()).toBe(true);
    expect(phase()).toBe('results');
  });

  it('counts down, with joining closed', () => {
    newGame();
    const ada = joined();
    game.start();
    expect(ada.last('lg.game').game).toMatchObject({ phase: 'countdown', countdownMs: COUNTDOWN_MS });
    jest.advanceTimersByTime(COUNTDOWN_MS - 1_000);
    const late = connected();
    expect(late.last('lg.welcome').game.countdownMs).toBe(1_000);
    expect(game.join(late, 'Late', null)).toBe('not_open');
    expect(ada.all('lg.snapshot')).toHaveLength(0);
    jest.advanceTimersByTime(1_000);
    expect(ada.last('lg.game').game).toMatchObject({ phase: 'playing', countdownMs: null });
  });

  it('goes back to the lobby if everyone leaves during the countdown', () => {
    newGame();
    const ada = joined();
    game.start();
    game.leave(ada);
    jest.advanceTimersByTime(COUNTDOWN_MS * 2);
    expect(ada.last('lg.game').game).toMatchObject({ phase: 'lobby', players: [] });
  });

  it('ends a round early with scores but no winner, then opens an empty lobby', () => {
    newGame();
    const ada = joined();
    startRound();
    game.endRound();
    expect(ada.last('lg.ended')).toMatchObject({ reason: 'referee', winnerId: null });
    expect(ada.last('lg.ended').scores).toHaveLength(8);
    expect(game.open()).toBe(true);
    expect(ada.last('lg.game').game).toMatchObject({ phase: 'lobby', players: [] });
    expect(game.join(ada, 'Ada', null)).toBeNull();
  });

  it('removes a player from the lobby, who can not just join again', () => {
    newGame();
    const ada = joined('Ada');
    const bo = joined('Bo');
    expect(game.removePlayer('p1')).toBe(true);
    expect(ada.last('lg.rejected').reason).toBe('removed');
    expect(bo.last('lg.game').game.players.map((p) => p.name)).toEqual(['Bo']);
    expect(game.join(ada, 'Ada', null)).toBe('removed');
    expect(game.removePlayer('p1')).toBe(false);
  });

  it('hides the name and avatar of a player removed during a round', () => {
    newGame();
    joined('Ada');
    const bo = connected();
    game.join(bo, 'Bad', new Array(64).fill('#aabbcc'));
    startRound();
    expect(game.removePlayer('p2')).toBe(true);
    expect(bo.last('lg.game').game.players[1]).toMatchObject({ name: 'Bot 2', avatar: null, isBot: true });
    expect(game.removePlayer('p3')).toBe(false); // a bot
  });

  it('tells everyone when it closes', () => {
    newGame();
    const ada = joined();
    game.cancel();
    expect(game.close()).toBe(true);
    expect(ada.last('lg.rejected').reason).toBe('game_closed');
    expect(ada.close).toHaveBeenCalledTimes(1);
  });
});

describe('LandGrabGame reconnect', () => {
  const back = (from: FakeClient): FakeClient => {
    const client = new FakeClient();
    game.connect(client, from.last('lg.joined').resumeToken);
    return client;
  };

  it('steers with a bot while someone is away, then gives the boat back', () => {
    newGame();
    const ada = joined('Ada');
    const watcher = connected();
    startRound();
    game.input(ada, 9, 1, 'left');
    game.disconnect(ada);
    expect(watcher.last('lg.game').game.players[0]).toMatchObject({ name: 'Ada', isBot: true });
    jest.advanceTimersByTime(RECONNECT_MS - 1_000);
    expect(watcher.all('lg.ended')).toHaveLength(0); // the only person may still come back

    const again = back(ada);
    expect(again.messages[0]).toMatchObject({ type: 'lg.welcome', playerId: 'p1' });
    expect(again.messages[1].type).toBe('lg.snapshot');
    expect(watcher.last('lg.game').game.players[0].isBot).toBe(false);
    // A new connection counts its inputs from 1 again.
    game.input(again, 1, 1, 'left');
    jest.advanceTimersByTime(TICK_MS);
    expect(again.last('lg.tick').players[0].ackSeq).toBe(1);
    jest.advanceTimersByTime(RECONNECT_MS);
    expect(game.info().players[0].isBot).toBe(false);
  });

  it('gives up the place after the reconnect time, and ends a round with nobody left', () => {
    newGame();
    const ada = joined();
    const watcher = connected();
    startRound();
    game.disconnect(ada);
    jest.advanceTimersByTime(RECONNECT_MS);
    expect(watcher.last('lg.ended').reason).toBe('no_people');
    expect(back(ada).last('lg.welcome').playerId).toBeUndefined();
  });

  it('does not keep the place of someone who chose to leave', () => {
    newGame();
    const ada = joined('Ada');
    joined('Bo');
    startRound();
    game.leave(ada);
    expect(back(ada).last('lg.welcome').playerId).toBeUndefined();
  });

  it('moves the place from a connection that looks alive, without a second takeover', () => {
    newGame();
    const ada = joined('Ada');
    startRound();
    const again = back(ada);
    expect(ada.last('lg.rejected').reason).toBe('replaced');
    expect(ada.close).toHaveBeenCalled();
    game.disconnect(ada);
    expect(again.last('lg.welcome').game.players[0].isBot).toBe(false);
    jest.advanceTimersByTime(RECONNECT_MS);
    expect(game.info().players[0].isBot).toBe(false);
  });

  it('can be used by someone who dropped out during the countdown', () => {
    newGame();
    const ada = joined('Ada');
    game.start();
    game.disconnect(ada);
    jest.advanceTimersByTime(COUNTDOWN_MS + TICK_MS * 3);
    expect(game.info()).toMatchObject({ phase: 'playing', players: [{ name: 'Ada', isBot: true }, {}, {}, {}, {}, {}, {}, {}] });
    expect(back(ada).last('lg.welcome')).toMatchObject({ playerId: 'p1', game: { players: [{ isBot: false }, {}, {}, {}, {}, {}, {}, {}] } });
  });

  it('never shows a token to anyone else', () => {
    newGame();
    const ada = joined();
    const watcher = connected();
    startRound();
    jest.advanceTimersByTime(TICK_MS * 3);
    expect(JSON.stringify(watcher.messages)).not.toContain(ada.last('lg.joined').resumeToken);
  });

  it('shows the final board and scores to people who connect during the results', () => {
    newGame();
    const ada = joined();
    startRound();
    jest.advanceTimersByTime(TICK_MS * 3);
    game.endRound();
    const late = connected();
    expect(late.messages.map((m) => m.type)).toEqual(['lg.welcome', 'lg.snapshot', 'lg.ended']);
    expect(late.last('lg.ended')).toEqual(ada.last('lg.ended'));
  });

  it('sends the final board to a client that was behind', () => {
    newGame();
    const ada = joined();
    startRound();
    ada.bufferedAmount = MAX_BUFFERED_BYTES + 1;
    jest.advanceTimersByTime(TICK_MS * 3);
    game.endRound();
    expect(ada.last('lg.snapshot').tick).toBe(3);
  });
});

describe('LandGrabGame idle players', () => {
  it('sets off a boat whose person never steers', () => {
    newGame();
    const ada = joined('Ada');
    joined('Bo');
    startRound();
    // Nothing else moves, so no bot can sink them first.
    jest.spyOn(corejs(), 'stepGame').mockImplementation((state) => ({ ...state, tick: state.tick + 1 }));
    const steer = jest.spyOn(corejs(), 'setPlayerFacing');
    game.input(ada, 1, 1, 'left');
    jest.advanceTimersByTime(IDLE_START_MS);
    expect(steer).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(TICK_MS * 20);
    expect(steer).toHaveBeenCalledTimes(2);
    expect(steer).toHaveBeenLastCalledWith(expect.anything(), 'p2', 'up');
  });
});

/** The module object the game itself reads `stepGame` from. */
function corejs(): Pick<typeof core, 'stepGame' | 'setPlayerFacing'> {
  return jest.requireActual('../../../packages/land-grab-core/dist/simulation');
}
