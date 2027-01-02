import type { BadgeStateService } from './badge-state.service';
import type { RoundFlowService } from './games/round-flow.service';
import type { GameDataRepository, GameDetail } from './persistence/game-data.repository';
import { QuestionCloser } from './question-closer';

const GAME_ID = '6650f00000000000000000f0';

function game(overrides: Partial<GameDetail>): GameDetail {
  return {
    id: GAME_ID,
    title: 'Story quiz',
    state: 'active',
    kind: 'class',
    leitner: null,
    origin: null,
    exportError: null,
    exportAttemptedAt: null,
    autoAdvance: false,
    revealSeconds: 5,
    onlyOneCorrect: false,
    keepTrying: false,
    createdAt: '2026-11-29T09:00:00.000Z',
    startedAt: '2026-11-29T09:00:00.000Z',
    endedAt: null,
    pause: null,
    questions: [
      { id: 'q1', sequence: 1, state: 'closed' },
      { id: 'q2', sequence: 2, state: 'draft' },
    ] as GameDetail['questions'],
    boundPairs: [],
    ...overrides,
  };
}

/** `question.closed` tells the badges whether the next round opens by itself (Improvement 3). */
describe('QuestionCloser', () => {
  const repository = {
    setQuestionState: jest.fn(),
    resetPairReadiness: jest.fn(),
    getStationNamesByGameId: jest.fn(),
    getGameDetail: jest.fn(),
    computeQuestionResult: jest.fn(),
  };
  const badges = { broadcastDashboard: jest.fn(), sendToPairNames: jest.fn() };
  const roundFlow = { onQuestionClosed: jest.fn() };
  const closer = new QuestionCloser(
    repository as unknown as GameDataRepository,
    badges as unknown as BadgeStateService,
    roundFlow as unknown as RoundFlowService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    repository.getStationNamesByGameId.mockResolvedValue(['green']);
    repository.computeQuestionResult.mockResolvedValue({ gameId: GAME_ID, questionId: 'q1', correctSlotLabel: 'A', results: [] });
  });

  async function closedEvent(detail: GameDetail): Promise<Record<string, unknown>> {
    repository.getGameDetail.mockResolvedValue(detail);
    await closer.closeAndNotify(GAME_ID, 'q1', 'all_pairs_answered');
    expect(roundFlow.onQuestionClosed).toHaveBeenCalledWith(detail, false);
    return badges.sendToPairNames.mock.calls.map(([, event]) => event).find((event) => event.type === 'question.closed');
  }

  it('sends autoNext for a class game whose rounds open by themselves, and for Leitner games', async () => {
    expect(await closedEvent(game({ autoAdvance: true }))).toMatchObject({ autoNext: true, isFinalRound: false });
    expect(await closedEvent(game({ kind: 'leitner-solo', autoAdvance: true }))).toMatchObject({ autoNext: true });
  });

  it('leaves autoNext out for a class game the referee paces, so the badge asks ready or wait', async () => {
    expect(await closedEvent(game({ autoAdvance: false }))).not.toHaveProperty('autoNext');
  });
});

/** docs/real-time-game/only-one-correct-answer-option.md, D5–D6. */
describe('QuestionCloser — only one correct', () => {
  const repository = {
    setQuestionState: jest.fn(),
    resetPairReadiness: jest.fn(),
    getStationNamesByGameId: jest.fn(),
    getGameDetail: jest.fn(),
    computeQuestionResult: jest.fn(),
  };
  const badges = { broadcastDashboard: jest.fn(), sendToPairNames: jest.fn() };
  const roundFlow = { onQuestionClosed: jest.fn() };
  const closer = new QuestionCloser(
    repository as unknown as GameDataRepository,
    badges as unknown as BadgeStateService,
    roundFlow as unknown as RoundFlowService,
  );
  const won = {
    gameId: GAME_ID,
    questionId: 'q1',
    correctSlotLabel: 'A',
    wonBy: 'green',
    results: [
      { pairName: 'green', stationName: 'green', badgeName: 'green', slotLabel: 'A', isCorrect: true },
      { pairName: 'white', stationName: 'white', badgeName: 'white', slotLabel: null, isCorrect: false, tooSlow: true },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    repository.getStationNamesByGameId.mockResolvedValue(['green', 'white']);
    repository.computeQuestionResult.mockResolvedValue(won);
  });

  function sent(type: string): Record<string, unknown> {
    return badges.sendToPairNames.mock.calls.map(([, event]) => event).find((event) => event.type === type);
  }

  it('says why the round closed and who won, on question.closed and question.result', async () => {
    const detail = game({ onlyOneCorrect: true, autoAdvance: true });
    repository.getGameDetail.mockResolvedValue(detail);

    await closer.closeAndNotify(GAME_ID, 'q1', 'first_correct');

    expect(sent('question.closed')).toMatchObject({ reason: 'first_correct', wonBy: 'green', autoNext: true });
    expect(sent('question.result')).toMatchObject({ wonBy: 'green', results: won.results });
    // The next round still opens by itself after the reveal.
    expect(roundFlow.onQuestionClosed).toHaveBeenCalledWith(detail, false);
  });

  it('sends the reason without a winner when no one won', async () => {
    repository.getGameDetail.mockResolvedValue(game({}));
    repository.computeQuestionResult.mockResolvedValue({ ...won, wonBy: undefined, results: [] });

    await closer.closeAndNotify(GAME_ID, 'q1', 'referee');

    expect(sent('question.closed')).toMatchObject({ reason: 'referee' });
    expect(sent('question.closed')).not.toHaveProperty('wonBy');
  });
});
