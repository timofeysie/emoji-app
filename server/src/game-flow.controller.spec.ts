import type { Response } from 'express';
import { GameFlowController } from './game-flow.controller';
import { GameDataRepository, GameNotActiveError, QuestionNotOpenError, RoundAlreadyWonError } from './persistence/game-data.repository';
import { BadgeStateService } from './badge-state.service';
import { NfcCardService } from './nfc-card.service';
import { GameExportService } from './xapi/game-export.service';
import type { RoundFlowService } from './games/round-flow.service';
import type { HardwareAutoPause, HardwareWatchService } from './games/hardware-watch.service';
import type { HardwareFault } from './persistence/game-data.repository';
import type { RefereeRequest } from './referee.guard';

// The real guard loads `auth.ts` (ESM-only `jose`); handlers are called directly here.
jest.mock('./referee.guard', () => ({
  RefereeGuard: class {},
  refereeUserIdOf: (req: { refereeUserId?: string }) => req.refereeUserId,
}));

type ResponseMock = Pick<Response, 'status' | 'json'> & {
  status: jest.Mock;
  json: jest.Mock;
};

function createResponseMock(): ResponseMock {
  const response = {
    status: jest.fn(),
    json: jest.fn(),
  } as unknown as ResponseMock;
  response.status.mockReturnValue(response);
  return response;
}

describe('GameFlowController', () => {
  const repository: jest.Mocked<GameDataRepository> = {
    createGame: jest.fn(),
    addParticipant: jest.fn(),
    createQuestionWithOptions: jest.fn(),
    setQuestionState: jest.fn(),
    setGameState: jest.fn(),
    createNfcCardGroup: jest.fn(),
    ensureNfcCardGroup: jest.fn(),
    assignNfcCardGroupToGame: jest.fn(),
    getActiveNfcCardGroupForGame: jest.fn(),
    getCardSlotCheck: jest.fn(),
    openNextQuestionForGame: jest.fn(),
    submitGuess: jest.fn(),
    bindPair: jest.fn(),
    getBinding: jest.fn(),
    markJoined: jest.fn(),
    setPairReadyForNextQuestion: jest.fn(),
    resetPairReadiness: jest.fn(),
    getStationNamesByGameId: jest.fn(),
    computeQuestionResult: jest.fn(),
    getGameScores: jest.fn(),
    getGameDetail: jest.fn(),
    getGameGuessChart: jest.fn(),
    haveAllJoinedPlayersGuessed: jest.fn(),
    markJoinedByGuess: jest.fn(),
    answerStatus: jest.fn(),
    syncStationRoster: jest.fn(),
    getOpenQuestionId: jest.fn(),
    recordExportFailure: jest.fn(),
    updateRoundSettings: jest.fn(),
  } as unknown as jest.Mocked<GameDataRepository>;

  const badgeStateService: jest.Mocked<
    Pick<BadgeStateService, 'broadcastDashboard' | 'sendToPairNames' | 'getStationRoster'>
  > = {
    broadcastDashboard: jest.fn(),
    sendToPairNames: jest.fn(),
    getStationRoster: jest.fn(),
  };

  const nfcCardService = new NfcCardService();

  const gameExportService: jest.Mocked<Pick<GameExportService, 'exportGame' | 'getFinished'>> = {
    exportGame: jest.fn(),
    getFinished: jest.fn(),
  };

  const controller = new GameFlowController(
    repository,
    badgeStateService as unknown as BadgeStateService,
    nfcCardService,
    gameExportService as unknown as GameExportService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    repository.getCardSlotCheck.mockResolvedValue({ groupSlots: null, missing: [] });
    repository.getGameDetail.mockResolvedValue({
      id: '507f1f77bcf86cd799439011',
      title: 'Demo Night',
      kind: 'class',
      leitner: null,
      origin: null,
      exportError: null,
      exportAttemptedAt: null,
      autoAdvance: false,
      revealSeconds: 5,
      onlyOneCorrect: false,
      keepTrying: false,
      state: 'lobby',
      createdAt: new Date().toISOString(),
      startedAt: null,
      endedAt: null,
      pause: null,
      questions: [],
      boundPairs: [],
    });
    repository.haveAllJoinedPlayersGuessed.mockResolvedValue(false);
    repository.markJoinedByGuess.mockResolvedValue(false);
    repository.answerStatus.mockResolvedValue({ joined: [], answered: [], notJoined: [] });
    repository.setQuestionState.mockResolvedValue(undefined);
    repository.syncStationRoster.mockResolvedValue([]);
    badgeStateService.getStationRoster.mockReturnValue(null);
    gameExportService.getFinished.mockReturnValue(null);
  });

  describe('GET /api/games/:gameId/play for a deleted game', () => {
    it("answers 410 with a finished Leitner game's results", async () => {
      const finished = {
        gameId: '507f1f77bcf86cd799439011',
        title: 'Leitner: Player 7F3A · ch. 27',
        playerId: '507f1f77bcf86cd7994390aa',
        finishedAt: new Date().toISOString(),
        statementsSent: 3,
        summary: { score: { correct: 1, total: 1 }, changes: [] },
      };
      repository.getGameDetail.mockResolvedValue(null);
      gameExportService.getFinished.mockReturnValue(finished);
      const res = createResponseMock();

      await controller.getGamePlayView('507f1f77bcf86cd799439011', res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(410);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ finished }));
    });

    it('answers 404 for any other missing game', async () => {
      repository.getGameDetail.mockResolvedValue(null);
      const res = createResponseMock();

      await controller.getGamePlayView('507f1f77bcf86cd799439011', res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(404);
    });
  });

  /** What `RefereeGuard` leaves on the request. */
  const REFEREE_USER_ID = '507f1f77bcf86cd799439012';
  const referee = { refereeUserId: REFEREE_USER_ID } as RefereeRequest;

  describe('createQuestion learning tag', () => {
    const question = {
      gameId: '507f1f77bcf86cd799439011',
      createdByUserId: '507f1f77bcf86cd799439012',
      text: '시험',
      sequence: 1,
      mode: 'standard',
      answerOptions: [
        { text: 'test', sequence: 1, slotLabel: 'A', isCorrect: true },
        { text: 'class', sequence: 2, slotLabel: 'B', isCorrect: false },
      ],
    };
    const learning = {
      learningObjectId: 'ko/lexeme/시험/test',
      book: 'korean-language-book',
      sourceRef: 'ch27/vocabulary/1',
      aspect: 'reading',
      target: '시험',
      native: 'test, exam',
    };

    it('passes a valid tag through to the repository', async () => {
      repository.createQuestionWithOptions.mockResolvedValue('q1');
      const res = createResponseMock();

      await controller.createQuestion({ ...question, learning }, res as unknown as Response, referee);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(repository.createQuestionWithOptions).toHaveBeenCalledWith(
        expect.objectContaining({ learning, createdByUserId: REFEREE_USER_ID }),
      );
    });

    it('leaves untagged questions untagged (class games)', async () => {
      repository.createQuestionWithOptions.mockResolvedValue('q1');
      const res = createResponseMock();

      await controller.createQuestion(question, res as unknown as Response, referee);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(repository.createQuestionWithOptions.mock.calls[0][0]).not.toHaveProperty('learning');
    });

    it.each([
      ['a malformed learning object id', { learningObjectId: 'ko/시험/test' }],
      ['an old book-scoped learning object id', { learningObjectId: 'korean-language-book/vocabulary/시험/test' }],
      ['a book that is not a slug', { book: 'Korean Book' }],
      ['a sourceRef that is not a chapter entry', { sourceRef: 'vocabulary/1' }],
      ['an aspect that is not a slug', { aspect: 'Reading Skill' }],
      ['an unknown field', { extra: true }],
    ])('rejects %s', async (_label, change) => {
      const res = createResponseMock();

      await controller.createQuestion({ ...question, learning: { ...learning, ...change } }, res as unknown as Response, referee);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(repository.createQuestionWithOptions).not.toHaveBeenCalled();
    });
  });

  it('returns 400 for invalid game creation payload', async () => {
    const res = createResponseMock();

    await controller.createGame({ title: '' }, res as unknown as Response, referee);

    expect(repository.createGame).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 201 with gameId for valid game creation payload', async () => {
    const res = createResponseMock();
    repository.createGame.mockResolvedValue('507f1f77bcf86cd799439011');

    await controller.createGame(
      {
        title: 'Test Game',
        kind: 'class',
        leitner: null,
        // Ignored: the creator comes from the token.
        createdByUserId: '507f1f77bcf86cd799439099',
      },
      res as unknown as Response,
      referee,
    );

    expect(repository.createGame).toHaveBeenCalledWith({ title: 'Test Game', createdByUserId: REFEREE_USER_ID });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ gameId: '507f1f77bcf86cd799439011' });
  });

  it('creates a game whose rounds open by themselves when asked, within the reveal the badge can show', async () => {
    repository.createGame.mockResolvedValue('507f1f77bcf86cd799439011');
    await controller.createGame({ title: 'Quiz', autoAdvance: true, revealSeconds: 7 }, createResponseMock() as unknown as Response, referee);
    expect(repository.createGame).toHaveBeenCalledWith({ title: 'Quiz', autoAdvance: true, revealSeconds: 7, createdByUserId: REFEREE_USER_ID });

    const res = createResponseMock();
    await controller.createGame({ title: 'Quiz', revealSeconds: 12 }, res as unknown as Response, referee);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('lists only joined players in student play', async () => {
    const res = createResponseMock();
    repository.getGameDetail.mockResolvedValue({
      id: '507f1f77bcf86cd799439011',
      title: 'Demo Night',
      kind: 'class',
      leitner: null,
      origin: null,
      exportError: null,
      exportAttemptedAt: null,
      autoAdvance: false,
      revealSeconds: 5,
      onlyOneCorrect: false,
      keepTrying: false,
      state: 'active',
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      endedAt: null,
      pause: null,
      boundPairs: [
        { pairName: 'power-cable', stationName: 'power-cable', joined: true, readyForNextQuestion: null },
        { pairName: 'black', stationName: 'power-cable', joined: false, readyForNextQuestion: null },
      ],
      questions: [],
    });

    await controller.getGamePlayView('507f1f77bcf86cd799439011', res as unknown as Response);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        boundPairs: [{ pairName: 'power-cable', stationName: 'power-cable', readyForNextQuestion: null }],
      }),
    );
  });

  it('returns only the open question without correct-answer flags for student play', async () => {
    const res = createResponseMock();
    repository.getGameDetail.mockResolvedValue({
      id: '507f1f77bcf86cd799439011',
      title: 'Demo Night',
      kind: 'class',
      leitner: null,
      origin: null,
      exportError: null,
      exportAttemptedAt: null,
      autoAdvance: false,
      revealSeconds: 5,
      onlyOneCorrect: false,
      keepTrying: false,
      state: 'active',
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      endedAt: null,
      pause: null,
      boundPairs: [],
      questions: [
        {
          id: '507f1f77bcf86cd799439015',
          text: 'Visible question',
          sequence: 1,
          mode: 'standard',
          state: 'open',
          guessCount: 0,
          answerOptions: [
            {
              id: '507f1f77bcf86cd799439016',
              slotLabel: 'A',
              text: 'Visible answer',
              isCorrect: true,
              sequence: 1,
            },
          ],
        },
        {
          id: '507f1f77bcf86cd799439017',
          text: 'Future question',
          sequence: 2,
          mode: 'standard',
          state: 'draft',
          guessCount: 0,
          answerOptions: [],
        },
      ],
    });

    await controller.getGamePlayView(
      '507f1f77bcf86cd799439011',
      res as unknown as Response,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      id: '507f1f77bcf86cd799439011',
      title: 'Demo Night',
      state: 'active',
      pause: null,
      kind: 'class',
      boundPairs: [],
      totalRounds: 2,
      nextRoundSequence: null,
      countdown: null,
      currentQuestion: {
        id: '507f1f77bcf86cd799439015',
        text: 'Visible question',
        sequence: 1,
        answerOptions: [
          {
            id: '507f1f77bcf86cd799439016',
            slotLabel: 'A',
            text: 'Visible answer',
            sequence: 1,
          },
        ],
      },
      previousResult: null,
    });
  });

  it('returns the latest completed-round tag scans for student play', async () => {
    const res = createResponseMock();
    repository.getGameDetail.mockResolvedValue({
      id: '507f1f77bcf86cd799439011',
      title: 'Demo Night',
      kind: 'class',
      leitner: null,
      origin: null,
      exportError: null,
      exportAttemptedAt: null,
      autoAdvance: false,
      revealSeconds: 5,
      onlyOneCorrect: false,
      keepTrying: false,
      state: 'active',
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      endedAt: null,
      pause: null,
      boundPairs: [],
      questions: [
        {
          id: '507f1f77bcf86cd799439015',
          text: 'Completed question',
          sequence: 1,
          mode: 'standard',
          state: 'closed',
          guessCount: 1,
          answerOptions: [
            {
              id: '507f1f77bcf86cd799439016',
              slotLabel: 'A',
              text: 'Correct answer',
              isCorrect: true,
              sequence: 1,
            },
          ],
        },
        {
          id: '507f1f77bcf86cd799439017',
          text: 'Hidden next question',
          sequence: 2,
          mode: 'standard',
          state: 'closed',
          guessCount: 0,
          answerOptions: [],
        },
      ],
    });
    repository.getGameGuessChart.mockResolvedValue({
      gameId: '507f1f77bcf86cd799439011',
      title: 'Demo Night',
      pairs: ['green', 'white-2'],
      pairStations: { green: 'green', 'white-2': 'white' },
      questions: [
        {
          questionId: '507f1f77bcf86cd799439015',
          sequence: 1,
          byPair: {
            green: {
              cardLabel: 'Monkey',
              slotLabel: 'A',
              isCorrect: true,
            },
            'white-2': null,
          },
        },
      ],
    });

    await controller.getGamePlayView(
      '507f1f77bcf86cd799439011',
      res as unknown as Response,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        currentQuestion: null,
        nextRoundSequence: 2,
        previousResult: {
          questionId: '507f1f77bcf86cd799439015',
          text: 'Completed question',
          sequence: 1,
          answerOptions: [
            {
              id: '507f1f77bcf86cd799439016',
              slotLabel: 'A',
              text: 'Correct answer',
              sequence: 1,
              isCorrect: true,
            },
          ],
          scans: [
            {
              pairName: 'green',
              stationName: 'green',
              cardLabel: 'Monkey',
              slotLabel: 'A',
              isCorrect: true,
            },
            {
              pairName: 'white-2',
              stationName: 'white',
              cardLabel: null,
              slotLabel: null,
              isCorrect: false,
            },
          ],
        },
      }),
    );
  });

  it('marks the player view complete after the final round closes', async () => {
    const res = createResponseMock();
    repository.getGameDetail.mockResolvedValue({
      id: '507f1f77bcf86cd799439011',
      title: 'Demo Night',
      kind: 'class',
      leitner: null,
      origin: null,
      exportError: null,
      exportAttemptedAt: null,
      autoAdvance: false,
      revealSeconds: 5,
      onlyOneCorrect: false,
      keepTrying: false,
      state: 'active',
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      endedAt: null,
      pause: null,
      boundPairs: [],
      questions: [
        {
          id: '507f1f77bcf86cd799439015',
          text: 'Final question',
          sequence: 1,
          mode: 'standard',
          state: 'closed',
          guessCount: 1,
          answerOptions: [],
        },
      ],
    });
    repository.getGameGuessChart.mockResolvedValue({
      gameId: '507f1f77bcf86cd799439011',
      title: 'Demo Night',
      pairs: [],
      pairStations: {},
      questions: [],
    });

    await controller.getGamePlayView(
      '507f1f77bcf86cd799439011',
      res as unknown as Response,
    );

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        currentQuestion: null,
        nextRoundSequence: null,
        totalRounds: 1,
      }),
    );
  });

  it('returns 400 when player participant is missing playMode', async () => {
    const res = createResponseMock();

    await controller.addParticipant(
      '507f1f77bcf86cd799439013',
      {
        userId: '507f1f77bcf86cd799439014',
        role: 'player',
      },
      res as unknown as Response,
    );

    expect(repository.addParticipant).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('refuses to open a round while another one is open', async () => {
    const res = createResponseMock();
    repository.getOpenQuestionId.mockResolvedValueOnce('507f1f77bcf86cd799439099');

    await controller.setQuestionState(
      '507f1f77bcf86cd799439015',
      { gameId: '507f1f77bcf86cd799439016', state: 'open' },
      res as unknown as Response,
    );

    expect(res.status).toHaveBeenCalledWith(409);
    expect(repository.setQuestionState).not.toHaveBeenCalled();
    expect(badgeStateService.broadcastDashboard).not.toHaveBeenCalled();
  });

  it('returns 200 for valid question state update and emits question.opened', async () => {
    const res = createResponseMock();
    repository.getStationNamesByGameId.mockResolvedValue(['green']);

    await controller.setQuestionState(
      '507f1f77bcf86cd799439015',
      {
        gameId: '507f1f77bcf86cd799439016',
        state: 'open',
      },
      res as unknown as Response,
    );

    expect(repository.setQuestionState).toHaveBeenCalledWith({
      gameId: '507f1f77bcf86cd799439016',
      questionId: '507f1f77bcf86cd799439015',
      state: 'open',
    });
    expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'question.opened',
        questionId: '507f1f77bcf86cd799439015',
      }),
    );
    expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
      ['green'],
      expect.objectContaining({ type: 'question.opened' }),
    );
    expect(repository.computeQuestionResult).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ ok: true });
  });

  it('emits question.closed and question.result when a question is closed', async () => {
    const res = createResponseMock();
    repository.getStationNamesByGameId.mockResolvedValue(['green', 'white']);
    repository.getGameDetail.mockResolvedValue({
      id: '507f1f77bcf86cd799439016',
      title: 'Demo Night',
      kind: 'class',
      leitner: null,
      origin: null,
      exportError: null,
      exportAttemptedAt: null,
      autoAdvance: false,
      revealSeconds: 5,
      onlyOneCorrect: false,
      keepTrying: false,
      state: 'active',
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      endedAt: null,
      pause: null,
      boundPairs: [],
      questions: [
        {
          id: '507f1f77bcf86cd799439015',
          text: 'Round 1',
          sequence: 1,
          mode: 'standard',
          state: 'closed',
          guessCount: 2,
          answerOptions: [],
        },
        {
          id: '507f1f77bcf86cd799439017',
          text: 'Round 2',
          sequence: 2,
          mode: 'standard',
          state: 'draft',
          guessCount: 0,
          answerOptions: [],
        },
      ],
    });
    repository.computeQuestionResult.mockResolvedValue({
      gameId: '507f1f77bcf86cd799439016',
      questionId: '507f1f77bcf86cd799439015',
      correctSlotLabel: 'B',
      results: [
        { pairName: 'green', stationName: 'green', badgeName: 'green', slotLabel: 'B', isCorrect: true },
        { pairName: 'white', stationName: 'white', badgeName: 'white', slotLabel: null, isCorrect: false },
      ],
    });

    await controller.setQuestionState(
      '507f1f77bcf86cd799439015',
      {
        gameId: '507f1f77bcf86cd799439016',
        state: 'closed',
      },
      res as unknown as Response,
    );

    expect(repository.resetPairReadiness).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439016',
    );
    expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'question.closed',
        isFinalRound: false,
      }),
    );
    expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'question.result',
        correctSlotLabel: 'B',
      }),
    );
    expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
      ['green', 'white'],
      expect.objectContaining({ type: 'question.result' }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('maps repository submitGuess errors to 400', async () => {
    const res = createResponseMock();
    repository.submitGuess.mockRejectedValue(new Error('Question is not open for submissions.'));

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        guesserUserId: '507f1f77bcf86cd799439019',
        cardUid: 'CARD-UID-A-001',
      },
      res as unknown as Response,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(repository.submitGuess).toHaveBeenCalled();
  });

  it('maps a guess for a paused game to 409', async () => {
    const res = createResponseMock();
    repository.submitGuess.mockRejectedValue(new GameNotActiveError('paused'));

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        pairName: 'white',
        badgeName: 'white',
        cardUid: 'CARD-UID-A-001',
        slotLabel: 'A',
      },
      res as unknown as Response,
    );

    expect(res.status).toHaveBeenCalledWith(409);
    expect(badgeStateService.broadcastDashboard).not.toHaveBeenCalled();
  });

  it('refuses to open a round while the game is paused', async () => {
    const res = createResponseMock();
    const lobbyGame = await repository.getGameDetail('507f1f77bcf86cd799439016');
    repository.getGameDetail.mockResolvedValue({ ...lobbyGame!, state: 'paused' });

    await controller.setQuestionState(
      '507f1f77bcf86cd799439015',
      { gameId: '507f1f77bcf86cd799439016', state: 'open' },
      res as unknown as Response,
    );

    expect(res.status).toHaveBeenCalledWith(409);
    expect(repository.setQuestionState).not.toHaveBeenCalled();
    expect(badgeStateService.sendToPairNames).not.toHaveBeenCalled();
  });

  it('accepts submitGuess without guesserUserId when pairName is provided', async () => {
    const res = createResponseMock();
    repository.submitGuess.mockResolvedValue({
      guessId: '507f1f77bcf86cd799439020',
      answerOptionId: '507f1f77bcf86cd799439021',
      slotLabel: 'A',
      isCorrect: true,
      cardLabel: 'a',
      gameTitle: 'Demo Night',
    });

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        pairName: 'white',
        cardUid: '5B:6F:B8:08',
      },
      res as unknown as Response,
    );

    expect(repository.submitGuess).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
    expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'nfc.tagged',
        pairName: 'white',
        isCorrect: true,
        cardLabel: 'monkey',
        gameTitle: 'Demo Night',
      }),
    );
    expect(repository.setQuestionState).not.toHaveBeenCalled();
  });

  it('records the scanning badge as the player for a multi-badge scan', async () => {
    const res = createResponseMock();
    repository.submitGuess.mockResolvedValue({
      guessId: '507f1f77bcf86cd799439020',
      answerOptionId: '507f1f77bcf86cd799439021',
      slotLabel: 'B',
      isCorrect: false,
      cardLabel: 'b',
      gameTitle: 'Demo Night',
    });

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        pairName: 'white',
        badgeName: 'white-2',
        cardUid: 'DB:93:B7:08',
        slotLabel: 'B',
      },
      res as unknown as Response,
    );

    expect(repository.submitGuess).toHaveBeenCalledWith(
      expect.objectContaining({ pairName: 'white', badgeName: 'white-2' }),
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'nfc.tagged',
        pairName: 'white',
        stationName: 'white',
        badgeName: 'white-2',
        slotLabel: 'B',
      }),
    );
  });

  it('uses pairName as the player badgeName on nfc.tagged for a Mode 1 scan', async () => {
    const res = createResponseMock();
    repository.submitGuess.mockResolvedValue({
      guessId: '507f1f77bcf86cd799439020',
      answerOptionId: '507f1f77bcf86cd799439021',
      slotLabel: 'A',
      isCorrect: true,
      cardLabel: 'a',
      gameTitle: 'Demo Night',
    });

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        pairName: 'white',
        cardUid: '5B:6F:B8:08',
      },
      res as unknown as Response,
    );

    const event = badgeStateService.broadcastDashboard.mock.calls
      .map(([payload]) => payload as Record<string, unknown>)
      .find((payload) => payload['type'] === 'nfc.tagged');
    expect(event).toEqual(
      expect.objectContaining({ pairName: 'white', stationName: 'white', badgeName: 'white' }),
    );
  });

  it('rejects an empty badgeName', async () => {
    const res = createResponseMock();

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        pairName: 'white',
        badgeName: '',
        cardUid: '5B:6F:B8:08',
      },
      res as unknown as Response,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(repository.submitGuess).not.toHaveBeenCalled();
  });

  it('auto-closes the question when the last bound pair answers', async () => {
    const res = createResponseMock();
    repository.submitGuess.mockResolvedValue({
      guessId: '507f1f77bcf86cd799439020',
      answerOptionId: '507f1f77bcf86cd799439021',
      slotLabel: 'A',
      isCorrect: true,
      cardLabel: 'monkey',
      gameTitle: 'Demo Night',
    });
    repository.haveAllJoinedPlayersGuessed.mockImplementation(async () => {
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ isCorrect: true, cardLabel: 'monkey' }),
      );
      return true;
    });
    repository.getStationNamesByGameId.mockResolvedValue(['white']);
    repository.getGameDetail.mockResolvedValue({
      id: '507f1f77bcf86cd799439017',
      title: 'Demo Night',
      kind: 'class',
      leitner: null,
      origin: null,
      exportError: null,
      exportAttemptedAt: null,
      autoAdvance: false,
      revealSeconds: 5,
      onlyOneCorrect: false,
      keepTrying: false,
      state: 'active',
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      endedAt: null,
      pause: null,
      boundPairs: [],
      questions: [
        {
          id: '507f1f77bcf86cd799439018',
          text: 'Final round',
          sequence: 1,
          mode: 'standard',
          state: 'closed',
          guessCount: 1,
          answerOptions: [],
        },
      ],
    });
    repository.computeQuestionResult.mockResolvedValue({
      gameId: '507f1f77bcf86cd799439017',
      questionId: '507f1f77bcf86cd799439018',
      correctSlotLabel: 'A',
      results: [
        { pairName: 'white', stationName: 'white', badgeName: 'white', slotLabel: 'A', isCorrect: true },
      ],
    });

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        pairName: 'white',
        cardUid: '5B:6F:B8:08',
      },
      res as unknown as Response,
    );

    expect(repository.setQuestionState).toHaveBeenCalledWith({
      gameId: '507f1f77bcf86cd799439017',
      questionId: '507f1f77bcf86cd799439018',
      state: 'closed',
    });
    expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'question.closed',
        isFinalRound: true,
      }),
    );
    expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'question.result' }),
    );
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('counts a badge that answers as joined, so its round can close (its join was never recorded)', async () => {
    const res = createResponseMock();
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    repository.submitGuess.mockResolvedValue({
      guessId: '507f1f77bcf86cd799439020',
      answerOptionId: '507f1f77bcf86cd799439021',
      slotLabel: 'D',
      isCorrect: true,
      cardLabel: 'D',
      gameTitle: 'Leitner',
    });
    repository.markJoinedByGuess.mockResolvedValue(true);

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        pairName: 'power-cable',
        cardUid: '5B:6F:B8:08',
      },
      res as unknown as Response,
    );

    expect(repository.markJoinedByGuess).toHaveBeenCalledWith('507f1f77bcf86cd799439017', 'power-cable');
    expect(repository.markJoinedByGuess.mock.invocationCallOrder[0]).toBeLessThan(
      repository.haveAllJoinedPlayersGuessed.mock.invocationCallOrder[0],
    );
    expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'controller.joined', badgeName: 'power-cable' }),
    );
    // Not closed here (mock says someone is still to answer): the decision is logged.
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('round_waiting'));
    consoleLog.mockRestore();
  });

  it('keeps the successful guess response when automatic closing fails', async () => {
    const res = createResponseMock();
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    repository.submitGuess.mockResolvedValue({
      guessId: '507f1f77bcf86cd799439020',
      answerOptionId: '507f1f77bcf86cd799439021',
      slotLabel: 'A',
      isCorrect: true,
      cardLabel: 'monkey',
      gameTitle: 'Demo Night',
    });
    repository.haveAllJoinedPlayersGuessed.mockResolvedValue(true);
    repository.setQuestionState.mockRejectedValue(new Error('close failed'));

    await controller.submitGuess(
      {
        gameId: '507f1f77bcf86cd799439017',
        questionId: '507f1f77bcf86cd799439018',
        pairName: 'white',
        cardUid: '5B:6F:B8:08',
      },
      res as unknown as Response,
    );

    expect(res.status).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ isCorrect: true, cardLabel: 'monkey' }),
    );
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('auto-close failed'),
      expect.any(Error),
    );
    consoleError.mockRestore();
  });

  describe('POST /api/games/:gameId/settings', () => {
    const GAME = '507f1f77bcf86cd799439011';
    const stored = (overrides: Record<string, unknown> = {}) => ({
      id: GAME,
      title: 'Story quiz',
      kind: 'class',
      state: 'ready',
      autoAdvance: false,
      revealSeconds: 5,
      onlyOneCorrect: false,
      keepTrying: false,
      questions: [],
      boundPairs: [],
      ...overrides,
    });

    async function post(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
      const res = createResponseMock();
      await controller.setRoundSettings(GAME, body, res as unknown as Response);
      return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
    }

    it('turns rounds that open by themselves on, with a reveal time, while the game is not being played', async () => {
      repository.getGameDetail
        .mockResolvedValueOnce(stored() as never)
        .mockResolvedValueOnce(stored({ autoAdvance: true, revealSeconds: 8 }) as never);
      const { status, body } = await post({ autoAdvance: true, revealSeconds: 8 });
      expect(status).toBe(200);
      expect(repository.updateRoundSettings).toHaveBeenCalledWith(GAME, { autoAdvance: true, revealSeconds: 8 });
      expect(body).toEqual({ ok: true, autoAdvance: true, revealSeconds: 8, onlyOneCorrect: false, keepTrying: false });
    });

    it('changes "only one correct" and "keep trying" (only-one-correct-answer-option.md)', async () => {
      repository.getGameDetail
        .mockResolvedValueOnce(stored() as never)
        .mockResolvedValueOnce(stored({ onlyOneCorrect: true, keepTrying: true }) as never);
      const { status, body } = await post({ onlyOneCorrect: true, keepTrying: true });
      expect(status).toBe(200);
      expect(repository.updateRoundSettings).toHaveBeenCalledWith(GAME, { onlyOneCorrect: true, keepTrying: true });
      expect(body).toMatchObject({ onlyOneCorrect: true, keepTrying: true });
    });

    it('refuses "only one correct" and "keep trying" while the game is active, and on a Leitner game', async () => {
      repository.getGameDetail.mockResolvedValue(stored({ state: 'active' }) as never);
      expect((await post({ onlyOneCorrect: false })).status).toBe(409);
      repository.getGameDetail.mockResolvedValue(stored({ kind: 'leitner-solo' }) as never);
      expect((await post({ onlyOneCorrect: true })).status).toBe(400);
      expect((await post({ keepTrying: true })).status).toBe(400);
      expect(repository.updateRoundSettings).not.toHaveBeenCalled();
    });

    it('refuses an active game, autoAdvance on a Leitner game, a reveal the badge cannot show, and an empty body', async () => {
      repository.getGameDetail.mockResolvedValue(stored({ state: 'active' }) as never);
      expect((await post({ autoAdvance: true })).status).toBe(409);

      repository.getGameDetail.mockResolvedValue(stored({ kind: 'leitner-solo', autoAdvance: true }) as never);
      expect((await post({ autoAdvance: false })).status).toBe(400);
      // A Leitner game's reveal can change.
      expect((await post({ revealSeconds: 7 })).status).toBe(200);

      expect((await post({ revealSeconds: 10 })).status).toBe(400);
      expect((await post({})).status).toBe(400);
      expect(repository.updateRoundSettings).toHaveBeenCalledTimes(1);
    });
  });

  /** docs/real-time-game/only-one-correct-answer-option.md, D4–D5. */
  describe('POST /api/guesses — only one correct and keep trying', () => {
    const scan = {
      gameId: '507f1f77bcf86cd799439017',
      questionId: '507f1f77bcf86cd799439018',
      pairName: 'green',
      badgeName: 'green',
      cardUid: '5B:6F:B8:08',
      slotLabel: 'A' as const,
    };
    const correct = {
      guessId: '507f1f77bcf86cd799439020',
      answerOptionId: '507f1f77bcf86cd799439021',
      slotLabel: 'A',
      isCorrect: true,
      cardLabel: 'A',
      gameTitle: 'Demo Night',
    };

    beforeEach(() => {
      repository.getStationNamesByGameId.mockResolvedValue(['green']);
      repository.computeQuestionResult.mockResolvedValue({
        gameId: scan.gameId,
        questionId: scan.questionId,
        correctSlotLabel: 'A',
        wonBy: 'green',
        results: [],
      });
    });

    it('replies 201, then ends the round when the scan won it', async () => {
      const res = createResponseMock();
      repository.submitGuess.mockResolvedValue({ ...correct, wonRound: true });

      await controller.submitGuess(scan, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ wonRound: true }));
      expect(repository.setQuestionState).toHaveBeenCalledWith(
        expect.objectContaining({ questionId: scan.questionId, state: 'closed' }),
      );
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['green'],
        expect.objectContaining({ type: 'question.closed', reason: 'first_correct', wonBy: 'green' }),
      );
      // Won: no need to ask whether everyone answered.
      expect(repository.haveAllJoinedPlayersGuessed).not.toHaveBeenCalled();
    });

    it('refuses a scan for a round another badge won with 409 round_won', async () => {
      const res = createResponseMock();
      repository.submitGuess.mockRejectedValue(new RoundAlreadyWonError('white'));

      await controller.submitGuess(scan, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'round_won', wonBy: 'white' }));
      expect(repository.setQuestionState).not.toHaveBeenCalled();
    });

    it('refuses a scan for a closed round with 409 round_closed', async () => {
      const res = createResponseMock();
      repository.submitGuess.mockRejectedValue(new QuestionNotOpenError());

      await controller.submitGuess(scan, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'round_closed' }));
    });

    it('keeps the round open after a wrong try, and tells the badge it can scan again', async () => {
      const res = createResponseMock();
      repository.submitGuess.mockResolvedValue({
        ...correct,
        guessId: '',
        attemptId: '507f1f77bcf86cd799439022',
        slotLabel: 'B',
        isCorrect: false,
        canRetry: true,
      });
      repository.haveAllJoinedPlayersGuessed.mockResolvedValue(true);

      await controller.submitGuess({ ...scan, slotLabel: 'B' }, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ canRetry: true, isCorrect: false }));
      expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'nfc.tagged', canRetry: true }),
      );
      expect(repository.markJoinedByGuess).toHaveBeenCalledWith(scan.gameId, 'green');
      expect(repository.setQuestionState).not.toHaveBeenCalled();
    });

    it('still closes on all answered when the round was not won', async () => {
      const res = createResponseMock();
      repository.submitGuess.mockResolvedValue({ ...correct, isCorrect: false, slotLabel: 'B' });
      repository.haveAllJoinedPlayersGuessed.mockResolvedValue(true);
      repository.computeQuestionResult.mockResolvedValue({
        gameId: scan.gameId,
        questionId: scan.questionId,
        correctSlotLabel: 'A',
        results: [],
      });

      await controller.submitGuess(scan, res as unknown as Response);

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['green'],
        expect.objectContaining({ type: 'question.closed', reason: 'all_pairs_answered' }),
      );
    });
  });

  describe('POST /api/games/:gameId/state', () => {
    it('returns 400 when gameId is not a valid ObjectId', async () => {
      const res = createResponseMock();

      await controller.setGameState('bad-id', { state: 'lobby' }, res as unknown as Response);

      expect(repository.setGameState).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 400 when state is not a valid lifecycle state', async () => {
      const res = createResponseMock();

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'bogus' },
        res as unknown as Response,
      );

      expect(repository.setGameState).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('transitions game to lobby and emits game.opened to controllers', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({ gameId: '507f1f77bcf86cd799439011', state: 'lobby', previousState: 'ready' });
      repository.getStationNamesByGameId.mockResolvedValue(['white', 'red']);

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'lobby' },
        res as unknown as Response,
      );

      expect(repository.setGameState).toHaveBeenCalledWith({
        gameId: '507f1f77bcf86cd799439011',
        state: 'lobby',
      });
      expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'game.state.changed', state: 'lobby' }),
      );
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white', 'red'],
        expect.objectContaining({ type: 'game.opened' }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('refuses Start when the card group has no card for a slot the questions use', async () => {
      const res = createResponseMock();
      repository.getCardSlotCheck.mockResolvedValue({
        groupSlots: ['A', 'B', 'C', 'D'],
        missing: [{ slotLabel: 'E', questionSequences: [3] }],
      });

      await controller.setGameState('507f1f77bcf86cd799439011', { state: 'active' }, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Question 3 uses E, but this card group has A–D. Attach a group with a card for every slot.',
      });
      expect(repository.setGameState).not.toHaveBeenCalled();
    });

    it('transitions game to active and emits game.started to controllers', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({ gameId: '507f1f77bcf86cd799439011', state: 'active', previousState: 'lobby' });
      repository.getStationNamesByGameId.mockResolvedValue(['white']);
      repository.openNextQuestionForGame.mockResolvedValue('507f1f77bcf86cd799439015');

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'active' },
        res as unknown as Response,
      );

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({ type: 'game.started' }),
      );
      expect(repository.openNextQuestionForGame).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({
          type: 'question.opened',
          questionId: '507f1f77bcf86cd799439015',
        }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('sends game.paused to bound controllers on Pause', async () => {
      repository.setGameState.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        state: 'paused',
        previousState: 'active',
      });
      repository.getStationNamesByGameId.mockResolvedValue(['white']);

      await controller.setGameState('507f1f77bcf86cd799439011', { state: 'paused' }, createResponseMock() as unknown as Response);

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({ type: 'game.paused', gameId: '507f1f77bcf86cd799439011' }),
      );
    });

    it('sends game.resumed on Resume and opens no new round', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        state: 'active',
        previousState: 'paused',
      });
      repository.getStationNamesByGameId.mockResolvedValue(['white']);

      await controller.setGameState('507f1f77bcf86cd799439011', { state: 'active' }, res as unknown as Response);

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({ type: 'game.resumed', gameId: '507f1f77bcf86cd799439011' }),
      );
      expect(badgeStateService.sendToPairNames).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ type: 'game.started' }),
      );
      expect(repository.openNextQuestionForGame).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ ok: true, gameId: '507f1f77bcf86cd799439011', state: 'active' });
    });

    it('counts a Leitner game down into its first round instead of opening it at once', async () => {
      const roundFlow = { onGameState: jest.fn(), countdown: jest.fn(), setAutoEnd: jest.fn() };
      const flowController = new GameFlowController(
        repository,
        badgeStateService as unknown as BadgeStateService,
        nfcCardService,
        gameExportService as unknown as GameExportService,
        roundFlow as unknown as RoundFlowService,
      );
      const leitnerGame = {
        id: '507f1f77bcf86cd799439011',
        title: 'Leitner: Player 7F3A · ch. 27',
        kind: 'leitner-solo' as const,
        leitner: { playerId: '507f1f77bcf86cd7994390aa', book: 'korean-language-book', chapter: '27', scope: 'chapter' as const },
        origin: null,
        exportError: null,
        exportAttemptedAt: null,
        autoAdvance: true,
        revealSeconds: 5,
        onlyOneCorrect: false,
        keepTrying: false,
        state: 'active' as const,
        createdAt: new Date().toISOString(),
        startedAt: null,
        endedAt: null,
        pause: null,
        questions: [],
        boundPairs: [],
      };
      repository.setGameState.mockResolvedValue({ gameId: '507f1f77bcf86cd799439011', state: 'active', previousState: 'lobby' });
      repository.getStationNamesByGameId.mockResolvedValue(['white']);
      repository.getGameDetail.mockResolvedValue(leitnerGame);
      const res = createResponseMock();

      await flowController.setGameState('507f1f77bcf86cd799439011', { state: 'active' }, res as unknown as Response);

      expect(repository.openNextQuestionForGame).not.toHaveBeenCalled();
      expect(roundFlow.onGameState).toHaveBeenCalledWith(leitnerGame, 'active');
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('counts a class game whose rounds open by themselves down into round 1, and opens it at once otherwise', async () => {
      const roundFlow = { onGameState: jest.fn(), countdown: jest.fn(), setAutoEnd: jest.fn() };
      const flowController = new GameFlowController(
        repository,
        badgeStateService as unknown as BadgeStateService,
        nfcCardService,
        gameExportService as unknown as GameExportService,
        roundFlow as unknown as RoundFlowService,
      );
      const classGame = (autoAdvance: boolean) => ({
        id: '507f1f77bcf86cd799439011',
        title: 'Story quiz',
        kind: 'class' as const,
        leitner: null,
        origin: null,
        exportError: null,
        exportAttemptedAt: null,
        autoAdvance,
        revealSeconds: 5,
        onlyOneCorrect: false,
        keepTrying: false,
        state: 'active' as const,
        createdAt: '2026-12-27T09:00:00.000Z',
        startedAt: null,
        endedAt: null,
        pause: null,
        questions: [],
        boundPairs: [],
      });
      repository.setGameState.mockResolvedValue({ gameId: '507f1f77bcf86cd799439011', state: 'active', previousState: 'lobby' });
      repository.getStationNamesByGameId.mockResolvedValue(['white']);

      repository.getGameDetail.mockResolvedValue(classGame(true));
      await flowController.setGameState('507f1f77bcf86cd799439011', { state: 'active' }, createResponseMock() as unknown as Response);
      expect(repository.openNextQuestionForGame).not.toHaveBeenCalled();
      expect(roundFlow.onGameState).toHaveBeenCalledWith(classGame(true), 'active');

      repository.getGameDetail.mockResolvedValue(classGame(false));
      repository.openNextQuestionForGame.mockResolvedValue(null);
      await flowController.setGameState('507f1f77bcf86cd799439011', { state: 'active' }, createResponseMock() as unknown as Response);
      expect(repository.openNextQuestionForGame).toHaveBeenCalledTimes(1);
    });

    it('emits enriched per-pair game.ended when game completes', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        state: 'completed',
        previousState: 'active',
      });
      repository.getStationNamesByGameId.mockResolvedValue(['green', 'white']);
      repository.getGameScores.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        scores: [
          { pairName: 'green', stationName: 'green', badgeName: 'green', correct: 3, total: 4 },
          { pairName: 'white', stationName: 'white', badgeName: 'white', correct: 1, total: 4 },
        ],
      });

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'completed' },
        res as unknown as Response,
      );

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['green'],
        expect.objectContaining({
          type: 'game.ended',
          pairName: 'green',
          isWinner: true,
          rank: 1,
          score: 3,
        }),
      );
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({
          type: 'game.ended',
          pairName: 'white',
          isWinner: false,
          rank: 2,
          score: 1,
        }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('emits isWinner false when all scores are zero', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        state: 'completed',
        previousState: 'active',
      });
      repository.getStationNamesByGameId.mockResolvedValue(['power-cable']);
      repository.getGameScores.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        scores: [
          {
            pairName: 'power-cable',
            stationName: 'power-cable',
            badgeName: 'power-cable',
            correct: 0,
            total: 2,
          },
        ],
      });

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'completed' },
        res as unknown as Response,
      );

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['power-cable'],
        expect.objectContaining({
          type: 'game.ended',
          pairName: 'power-cable',
          isWinner: false,
          rank: 1,
          score: 0,
        }),
      );
    });

    describe('Leitner auto-export on completion', () => {
      const leitnerDetail = {
        id: '507f1f77bcf86cd799439011',
        title: 'Leitner: Player 7F3A · ch. 27',
        kind: 'leitner-solo' as const,
        leitner: { playerId: '507f1f77bcf86cd7994390aa', book: 'korean-language-book', chapter: '27', scope: 'chapter' as const },
        origin: null,
        exportError: null,
        exportAttemptedAt: null,
        autoAdvance: true,
        revealSeconds: 5,
        onlyOneCorrect: false,
        keepTrying: false,
        state: 'completed' as const,
        createdAt: new Date().toISOString(),
        startedAt: null,
        endedAt: null,
        pause: null,
        questions: [],
        boundPairs: [],
      };

      beforeEach(() => {
        repository.setGameState.mockResolvedValue({ gameId: '507f1f77bcf86cd799439011', state: 'completed', previousState: 'active' });
        repository.getStationNamesByGameId.mockResolvedValue([]);
        repository.recordExportFailure.mockResolvedValue(undefined);
      });

      it('exports, reports the summary and announces the deletion', async () => {
        repository.getGameDetail.mockResolvedValue(leitnerDetail);
        const summary = { score: { correct: 1, total: 1 }, changes: [] };
        gameExportService.exportGame.mockResolvedValue({ ok: true, statementsSent: 3, deleted: true, summary });
        const res = createResponseMock();

        await controller.setGameState('507f1f77bcf86cd799439011', { state: 'completed' }, res as unknown as Response);

        expect(gameExportService.exportGame).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({
            state: 'completed',
            leitnerExport: { exported: true, statementsSent: 3, deleted: true, summary },
          }),
        );
        expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'game.deleted',
            gameId: '507f1f77bcf86cd799439011',
            leitnerExport: { exported: true, statementsSent: 3, deleted: true, summary },
          }),
        );
      });

      it('ends and exports the game when the Leitner flow ends it after the final round', async () => {
        const roundFlow = { onGameState: jest.fn(), countdown: jest.fn(), setAutoEnd: jest.fn() };
        new GameFlowController(
          repository,
          badgeStateService as unknown as BadgeStateService,
          nfcCardService,
          gameExportService as unknown as GameExportService,
          roundFlow as unknown as RoundFlowService,
        );
        const autoEnd = roundFlow.setAutoEnd.mock.calls[0][0] as (gameId: string) => Promise<void>;
        repository.getGameDetail.mockResolvedValue(leitnerDetail);
        gameExportService.exportGame.mockResolvedValue({ ok: true, statementsSent: 3, deleted: true, summary: null });

        await autoEnd('507f1f77bcf86cd799439011');

        expect(repository.setGameState).toHaveBeenCalledWith({ gameId: '507f1f77bcf86cd799439011', state: 'completed' });
        expect(roundFlow.onGameState).toHaveBeenCalledWith(leitnerDetail, 'completed');
        expect(gameExportService.exportGame).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
      });

      it('still completes the game when the export fails (pending export)', async () => {
        repository.getGameDetail.mockResolvedValue(leitnerDetail);
        gameExportService.exportGame.mockRejectedValue(new Error('mongo down'));
        const res = createResponseMock();

        await controller.setGameState('507f1f77bcf86cd799439011', { state: 'completed' }, res as unknown as Response);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({ leitnerExport: expect.objectContaining({ exported: false, status: 500 }) }),
        );
        expect(repository.recordExportFailure).toHaveBeenCalled();
      });

      it('leaves class games to manual export', async () => {
        const res = createResponseMock();
        await controller.setGameState('507f1f77bcf86cd799439011', { state: 'completed' }, res as unknown as Response);
        expect(gameExportService.exportGame).not.toHaveBeenCalled();
        expect(res.json.mock.calls[0][0]).not.toHaveProperty('leitnerExport');
      });
    });

    it('ranks badges of one station as separate players', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        state: 'completed',
        previousState: 'active',
      });
      repository.getStationNamesByGameId.mockResolvedValue(['white']);
      repository.getGameScores.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        scores: [
          { pairName: 'white-2', stationName: 'white', badgeName: 'white-2', correct: 2, total: 2 },
          { pairName: 'white', stationName: 'white', badgeName: 'white', correct: 1, total: 2 },
        ],
      });

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'completed' },
        res as unknown as Response,
      );

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledTimes(2);
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({
          type: 'game.ended',
          pairName: 'white',
          stationName: 'white',
          badgeName: 'white-2',
          isWinner: true,
          rank: 1,
          score: 2,
        }),
      );
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({
          type: 'game.ended',
          badgeName: 'white',
          isWinner: false,
          rank: 2,
          score: 1,
        }),
      );
    });

    it('sends station-wide events once per station room', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({ gameId: '507f1f77bcf86cd799439011', state: 'lobby', previousState: 'ready' });
      repository.getStationNamesByGameId.mockResolvedValue(['white']);

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'lobby' },
        res as unknown as Response,
      );

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledTimes(1);
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({ type: 'game.opened' }),
      );
    });

    it('emits game.ready to controllers when draft is opened to ready', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        state: 'ready',
        previousState: 'completed',
      });
      repository.getStationNamesByGameId.mockResolvedValue(['green']);

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'ready' },
        res as unknown as Response,
      );

      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['green'],
        expect.objectContaining({ type: 'game.ready' }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('emits game.ready to controllers on Play Again', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({
        gameId: '507f1f77bcf86cd799439011',
        state: 'ready',
        previousState: 'completed',
      });
      repository.getStationNamesByGameId.mockResolvedValue(['green']);

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'ready' },
        res as unknown as Response,
      );

      expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'game.state.changed', state: 'ready' }),
      );
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['green'],
        expect.objectContaining({ type: 'game.ready' }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('reads stations before Play Again clears bindings, then reports the clear', async () => {
      const res = createResponseMock();
      const order: string[] = [];
      repository.getStationNamesByGameId.mockImplementation(async () => {
        order.push('stations');
        return ['green'];
      });
      repository.setGameState.mockImplementation(async () => {
        order.push('setGameState');
        return { gameId: '507f1f77bcf86cd799439011', state: 'ready', previousState: 'completed' };
      });

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'ready' },
        res as unknown as Response,
      );

      expect(order).toEqual(['stations', 'setGameState']);
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['green'],
        expect.objectContaining({ type: 'game.ready' }),
      );
      expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'game.bindings.changed',
          gameId: '507f1f77bcf86cd799439011',
        }),
      );
    });

    it('re-syncs bound stations from their live roster on Open for Joining', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({ gameId: '507f1f77bcf86cd799439011', state: 'lobby', previousState: 'ready' });
      repository.getStationNamesByGameId.mockResolvedValue(['power-cable', 'orange']);
      badgeStateService.getStationRoster.mockImplementation((name: string) =>
        name === 'power-cable' ? ['power-cable', 'black'] : null,
      );
      repository.syncStationRoster.mockResolvedValue([
        {
          gameId: '507f1f77bcf86cd799439011',
          stationName: 'power-cable',
          added: ['black'],
          removed: [],
          skipped: [],
        },
      ]);

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'lobby' },
        res as unknown as Response,
      );

      expect(repository.syncStationRoster).toHaveBeenCalledTimes(1);
      expect(repository.syncStationRoster).toHaveBeenCalledWith({
        stationName: 'power-cable',
        badgeNames: ['power-cable', 'black'],
      });
      expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'game.bindings.changed',
          stationName: 'power-cable',
          added: ['black'],
        }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('maps repository setGameState errors to 400', async () => {
      const res = createResponseMock();
      repository.setGameState.mockRejectedValue(new Error("Cannot transition game from 'lobby' to 'lobby'."));

      await controller.setGameState(
        '507f1f77bcf86cd799439011',
        { state: 'lobby' },
        res as unknown as Response,
      );

      expect(res.status).toHaveBeenCalledWith(400);
    });
  });

  describe('hardware faults (docs/hardware/hardware-failures.md)', () => {
    const GAME = '507f1f77bcf86cd799439011';
    const fault: HardwareFault = {
      kind: 'nfc-failed',
      stationName: 'white',
      badgeName: 'purple',
      detail: 'EIO',
      detectedAt: '2026-12-27T09:00:00.000Z',
    };
    let autoPause: HardwareAutoPause | null;
    const hardwareWatch = {
      setAutoPause: jest.fn((fn: HardwareAutoPause) => {
        autoPause = fn;
      }),
      getGameHardware: jest.fn(),
      acknowledge: jest.fn(),
      refresh: jest.fn().mockResolvedValue(undefined),
    };
    let hwController: GameFlowController;

    beforeEach(() => {
      autoPause = null;
      hardwareWatch.getGameHardware.mockResolvedValue({ faults: [fault], warnings: [] });
      hwController = new GameFlowController(
        repository,
        badgeStateService as unknown as BadgeStateService,
        nfcCardService,
        gameExportService as unknown as GameExportService,
        undefined,
        hardwareWatch as unknown as HardwareWatchService,
      );
      repository.getStationNamesByGameId.mockResolvedValue(['white']);
    });

    it('refuses Start with a bound badge that has a fault, listing the faults', async () => {
      const res = createResponseMock();

      await hwController.setGameState(GAME, { state: 'active' }, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.any(String), hardwareFaults: [fault] }),
      );
      expect(repository.setGameState).not.toHaveBeenCalled();
    });

    it('starts or resumes anyway with ignoreHardware, and those faults no longer pause it', async () => {
      const res = createResponseMock();
      repository.setGameState.mockResolvedValue({ gameId: GAME, state: 'active', previousState: 'paused' });

      await hwController.setGameState(GAME, { state: 'active', ignoreHardware: true }, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(hardwareWatch.acknowledge).toHaveBeenCalledWith(GAME, [fault]);
      expect(repository.setGameState).toHaveBeenCalledWith({ gameId: GAME, state: 'active' });
    });

    it('starts as usual when no bound badge has a fault', async () => {
      const res = createResponseMock();
      hardwareWatch.getGameHardware.mockResolvedValue({ faults: [], warnings: [] });
      repository.setGameState.mockResolvedValue({ gameId: GAME, state: 'active', previousState: 'lobby' });

      await hwController.setGameState(GAME, { state: 'active' }, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(hardwareWatch.acknowledge).not.toHaveBeenCalled();
    });

    it('auto-pauses with reason hardware and tells the dashboard and the stations why', async () => {
      const pause = { reason: 'hardware' as const, at: '2026-12-27T09:00:01.000Z', faults: [{ ...fault, recoveredAt: null }] };
      repository.setGameState.mockResolvedValue({ gameId: GAME, state: 'paused', previousState: 'active' });
      repository.getGameDetail.mockResolvedValue({
        ...(await repository.getGameDetail(GAME))!,
        state: 'paused',
        pause,
      });

      await autoPause!(GAME, [fault]);

      expect(repository.setGameState).toHaveBeenCalledWith({
        gameId: GAME,
        state: 'paused',
        pause: { reason: 'hardware', faults: [fault] },
      });
      expect(badgeStateService.broadcastDashboard).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'game.state.changed', state: 'paused', pause }),
      );
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({ type: 'game.paused', gameId: GAME, reason: 'hardware' }),
      );
      expect(hardwareWatch.refresh).toHaveBeenCalled();
    });

    it('marks a referee pause as such for the stations', async () => {
      repository.setGameState.mockResolvedValue({ gameId: GAME, state: 'paused', previousState: 'active' });

      await hwController.setGameState(GAME, { state: 'paused' }, createResponseMock() as unknown as Response);

      expect(repository.setGameState).toHaveBeenCalledWith({ gameId: GAME, state: 'paused' });
      expect(badgeStateService.sendToPairNames).toHaveBeenCalledWith(
        ['white'],
        expect.objectContaining({ type: 'game.paused', reason: 'referee' }),
      );
    });

    it('returns the live faults and warnings from GET /games/:id/hardware', async () => {
      const res = createResponseMock();
      const warning = { kind: 'badge-link-dropping', stationName: 'white', badgeName: 'spare', since: fault.detectedAt };
      hardwareWatch.getGameHardware.mockResolvedValue({ faults: [fault], warnings: [warning] });

      await hwController.getGameHardware(GAME, res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ gameId: GAME, faults: [fault], warnings: [warning] });
    });
  });
});
