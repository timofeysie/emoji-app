import type { BadgeStateService } from '../badge-state.service';
import type { GameDataRepository, GameDetail } from '../persistence/game-data.repository';
import { advancesByItself, revealMsOf, ROUND_REVEAL_MS, ROUND_START_COUNTDOWN_MS, RoundFlowService } from './round-flow.service';

const GAME_ID = '6650f00000000000000000f0';

function detail(overrides: Partial<GameDetail> = {}): GameDetail {
  return {
    id: GAME_ID,
    title: 'Leitner: Player 7F3A · ch. 27',
    state: 'active',
    kind: 'leitner-solo',
    leitner: { playerId: '507f1f77bcf86cd7994390aa', book: 'korean-language-book', chapter: '27', scope: 'chapter' },
    origin: null,
    exportError: null,
    exportAttemptedAt: null,
    // As getGameDetail reports it: Leitner games always advance.
    autoAdvance: true,
    revealSeconds: 5,
    onlyOneCorrect: false,
    keepTrying: false,
    createdAt: '2026-10-24T09:00:00.000Z',
    startedAt: '2026-10-24T09:00:00.000Z',
    endedAt: null,
    pause: null,
    questions: [],
    boundPairs: [],
    ...overrides,
  };
}

describe('RoundFlowService', () => {
  const repository = {
    getGameDetail: jest.fn(),
    openNextUnplayedQuestion: jest.fn(),
    getStationNamesByGameId: jest.fn(),
  };
  const badges = { broadcastDashboard: jest.fn(), sendToPairNames: jest.fn() };
  let flow: RoundFlowService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-24T09:00:00Z'));
    jest.resetAllMocks();
    repository.getGameDetail.mockResolvedValue(detail());
    repository.openNextUnplayedQuestion.mockResolvedValue('q1');
    repository.getStationNamesByGameId.mockResolvedValue(['green']);
    flow = new RoundFlowService(
      repository as unknown as GameDataRepository,
      badges as unknown as BadgeStateService,
    );
  });

  afterEach(() => {
    flow.onModuleDestroy();
    jest.useRealTimers();
  });

  const events = (type: string) =>
    badges.broadcastDashboard.mock.calls.map(([event]) => event).filter((event) => event.type === type);

  it('counts down into the first round when the game starts', async () => {
    flow.onGameState(detail(), 'active');

    expect(events('question.countdown')).toEqual([
      expect.objectContaining({ gameId: GAME_ID, reason: 'start', opensInMs: ROUND_START_COUNTDOWN_MS }),
    ]);
    expect(flow.countdown(GAME_ID, Date.now() + 2_000)).toMatchObject({ reason: 'start', opensInMs: 3_000 });
    expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(ROUND_START_COUNTDOWN_MS);

    expect(repository.openNextUnplayedQuestion).toHaveBeenCalledWith(GAME_ID);
    expect(events('question.opened')).toEqual([expect.objectContaining({ gameId: GAME_ID, questionId: 'q1' })]);
    expect(badges.sendToPairNames).toHaveBeenCalledWith(['green'], expect.objectContaining({ type: 'question.opened' }));
    expect(flow.countdown(GAME_ID)).toBeNull();
  });

  it('opens the next round when the reveal ends, but not after the final round', async () => {
    flow.onQuestionClosed(detail(), false);
    expect(flow.countdown(GAME_ID)).toMatchObject({ reason: 'next', opensInMs: ROUND_REVEAL_MS });
    await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS - 1);
    expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(repository.openNextUnplayedQuestion).toHaveBeenCalledTimes(1);

    // No auto-end registered: the final round leaves the game to the referee.
    flow.onQuestionClosed(detail(), true);
    expect(flow.countdown(GAME_ID)).toBeNull();
    await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS);
    expect(repository.openNextUnplayedQuestion).toHaveBeenCalledTimes(1);
  });

  it("sends each countdown to the game's stations, so the badge counts down", async () => {
    flow.onQuestionClosed(detail(), false);
    await jest.advanceTimersByTimeAsync(0);

    expect(badges.sendToPairNames).toHaveBeenCalledWith(
      ['green'],
      expect.objectContaining({ type: 'question.countdown', gameId: GAME_ID, reason: 'next', opensInMs: ROUND_REVEAL_MS }),
    );
  });

  it("ends the game when the final round's reveal ends", async () => {
    const autoEnd = jest.fn().mockResolvedValue(undefined);
    flow.setAutoEnd(autoEnd);

    flow.onQuestionClosed(detail(), true);
    // Not a round countdown: nothing for the play view or the badge to count.
    expect(flow.countdown(GAME_ID)).toBeNull();
    expect(events('question.countdown')).toEqual([]);
    await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS - 1);
    expect(autoEnd).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);

    expect(autoEnd).toHaveBeenCalledWith(GAME_ID);
    expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();
  });

  it('ends a game resumed after its final round instead of counting down to nothing', async () => {
    const autoEnd = jest.fn().mockResolvedValue(undefined);
    flow.setAutoEnd(autoEnd);
    const played = (id: string) =>
      ({ id, state: 'closed', closedAt: '2026-10-24T09:05:00.000Z' }) as GameDetail['questions'][number];
    const finished = detail({ questions: [played('q1'), played('q2')] });
    repository.getGameDetail.mockResolvedValue(finished);

    flow.onQuestionClosed(detail(), true);
    flow.onGameState(finished, 'paused');
    flow.onGameState(finished, 'active');
    expect(flow.countdown(GAME_ID)).toBeNull();
    await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS);

    expect(autoEnd).toHaveBeenCalledWith(GAME_ID);
    expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();
  });

  it('does not end a game the referee paused or ended during the final reveal', async () => {
    const autoEnd = jest.fn().mockResolvedValue(undefined);
    flow.setAutoEnd(autoEnd);

    flow.onQuestionClosed(detail(), true);
    flow.onGameState(detail(), 'paused');
    await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS);
    expect(autoEnd).not.toHaveBeenCalled();

    // The timer fired, but the game had already left active.
    flow.onQuestionClosed(detail(), true);
    repository.getGameDetail.mockResolvedValue(detail({ state: 'completed' }));
    await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS);
    expect(autoEnd).not.toHaveBeenCalled();
  });

  it('leaves class games to the referee unless their rounds open by themselves', () => {
    const classGame = detail({ kind: 'class', leitner: null, autoAdvance: false });
    flow.onGameState(classGame, 'active');
    flow.onQuestionClosed(classGame, false);
    expect(flow.countdown(GAME_ID)).toBeNull();
    expect(badges.broadcastDashboard).not.toHaveBeenCalled();
  });

  it('decides from the kind and the setting: Leitner games always, class games when asked, older games never', () => {
    expect(advancesByItself({ kind: 'leitner-solo' })).toBe(true);
    expect(advancesByItself({ kind: 'leitner-solo', autoAdvance: false })).toBe(true);
    expect(advancesByItself({ kind: 'class', autoAdvance: true })).toBe(true);
    expect(advancesByItself({ kind: 'class', autoAdvance: false })).toBe(false);
    // Stored before Improvement 3: no field, no kind.
    expect(advancesByItself({})).toBe(false);
    expect(revealMsOf({})).toBe(ROUND_REVEAL_MS);
    expect(revealMsOf({ revealSeconds: 8 })).toBe(8_000);
  });

  describe('a class game whose rounds open by themselves', () => {
    const classGame = (overrides: Partial<GameDetail> = {}) =>
      detail({ kind: 'class', leitner: null, autoAdvance: true, title: 'Story quiz', ...overrides });

    beforeEach(() => repository.getGameDetail.mockResolvedValue(classGame()));

    it('counts down into round 1, opens each next round after the reveal, and ends after the last one', async () => {
      const autoEnd = jest.fn().mockResolvedValue(undefined);
      flow.setAutoEnd(autoEnd);

      flow.onGameState(classGame(), 'active');
      expect(flow.countdown(GAME_ID)).toMatchObject({ reason: 'start', opensInMs: ROUND_START_COUNTDOWN_MS });
      await jest.advanceTimersByTimeAsync(ROUND_START_COUNTDOWN_MS);
      expect(repository.openNextUnplayedQuestion).toHaveBeenCalledTimes(1);

      flow.onQuestionClosed(classGame(), false);
      await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS);
      expect(repository.openNextUnplayedQuestion).toHaveBeenCalledTimes(2);

      flow.onQuestionClosed(classGame(), true);
      await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS);
      expect(autoEnd).toHaveBeenCalledWith(GAME_ID);
    });

    it('waits its own reveal time before the next round and the end, but starts after the usual countdown', async () => {
      const autoEnd = jest.fn().mockResolvedValue(undefined);
      flow.setAutoEnd(autoEnd);

      flow.onGameState(classGame({ revealSeconds: 8 }), 'active');
      expect(events('question.countdown')).toEqual([expect.objectContaining({ reason: 'start', opensInMs: ROUND_START_COUNTDOWN_MS })]);
      flow.cancel(GAME_ID);

      flow.onQuestionClosed(classGame({ revealSeconds: 8 }), false);
      expect(events('question.countdown')[1]).toMatchObject({ reason: 'next', opensInMs: 8_000 });
      await jest.advanceTimersByTimeAsync(7_999);
      expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(repository.openNextUnplayedQuestion).toHaveBeenCalledTimes(1);

      flow.onQuestionClosed(classGame({ revealSeconds: 8 }), true);
      await jest.advanceTimersByTimeAsync(7_999);
      expect(autoEnd).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(autoEnd).toHaveBeenCalledWith(GAME_ID);
    });

    it('opens nothing when the referee switched it off while the game was paused', async () => {
      flow.onQuestionClosed(classGame(), false);
      flow.onGameState(classGame({ state: 'paused' }), 'paused');
      // Switched off, then Resume.
      repository.getGameDetail.mockResolvedValue(classGame({ autoAdvance: false }));
      flow.onGameState(classGame({ autoAdvance: false }), 'active');
      await jest.advanceTimersByTimeAsync(ROUND_START_COUNTDOWN_MS + ROUND_REVEAL_MS);
      expect(flow.countdown(GAME_ID)).toBeNull();
      expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();
    });

    it('stops a timer already running when the stored game no longer advances by itself', async () => {
      flow.onQuestionClosed(classGame(), false);
      repository.getGameDetail.mockResolvedValue(classGame({ autoAdvance: false }));
      await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS);
      expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();
    });
  });

  it('stops on pause, end or cancel, and does not count down over an open round', async () => {
    for (const state of ['paused', 'completed', 'cancelled']) {
      flow.onGameState(detail(), 'active');
      flow.onGameState(detail(), state);
      expect(flow.countdown(GAME_ID)).toBeNull();
    }
    await jest.advanceTimersByTimeAsync(ROUND_START_COUNTDOWN_MS);
    expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();

    const open = { id: 'q1', state: 'open' } as GameDetail['questions'][number];
    flow.onGameState(detail({ questions: [open] }), 'active');
    expect(flow.countdown(GAME_ID)).toBeNull();
  });

  it('does not open a round if the game left active before the timer fired', async () => {
    flow.onQuestionClosed(detail(), false);
    repository.getGameDetail.mockResolvedValue(detail({ state: 'paused' }));
    await jest.advanceTimersByTimeAsync(ROUND_REVEAL_MS);
    expect(repository.openNextUnplayedQuestion).not.toHaveBeenCalled();
  });
});
