import { ClientSession } from 'mongoose';
import {
  AlreadyAnsweredError,
  BadgeNotInGameError,
  GameDataRepository,
  GameNotActiveError,
  mergePauseFaults,
  QuestionNotOpenError,
  RoundAlreadyWonError,
  roundSettingsOf,
  type HardwareFault,
} from './game-data.repository';
import { MongoService } from './mongo.service';

type LeanQuery<T> = { lean: jest.Mock<Promise<T>, []> };

function createLeanQuery<T>(value: T): LeanQuery<T> {
  return {
    lean: jest.fn().mockResolvedValue(value),
  };
}

function createSession(): ClientSession {
  return {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    abortTransaction: jest.fn().mockResolvedValue(undefined),
    endSession: jest.fn().mockResolvedValue(undefined),
  } as unknown as ClientSession;
}

describe('GameDataRepository', () => {
  const session = createSession();
  const models = {
    Game: {
      create: jest.fn(),
      findById: jest.fn(),
      updateOne: jest.fn(),
      deleteOne: jest.fn(),
      db: {
        startSession: jest.fn().mockResolvedValue(session),
      },
    },
    GameParticipant: {
      updateOne: jest.fn(),
      deleteMany: jest.fn(),
    },
    Question: {
      create: jest.fn(),
      find: jest.fn(),
      findOne: jest.fn(),
      countDocuments: jest.fn(),
      updateMany: jest.fn(),
      updateOne: jest.fn(),
      deleteMany: jest.fn(),
    },
    AnswerOption: {
      insertMany: jest.fn(),
      findOne: jest.fn(),
      find: jest.fn(),
      deleteMany: jest.fn(),
    },
    PlayerBinding: {
      deleteMany: jest.fn(),
    },
    Guess: {
      create: jest.fn(),
      find: jest.fn(),
      exists: jest.fn(),
      deleteMany: jest.fn(),
    },
    GuessAttempt: {
      create: jest.fn(),
      find: jest.fn(),
      deleteMany: jest.fn(),
    },
    PairBinding: {
      find: jest.fn(),
      findOne: jest.fn(),
      updateOne: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      deleteOne: jest.fn(),
    },
    GameNfcCardGroupAssignment: {
      findOne: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    NfcCard: {
      findOne: jest.fn(),
      insertMany: jest.fn(),
    },
    NfcCardGroup: {
      create: jest.fn(),
    },
  };
  const mongoService = {
    getModels: jest.fn().mockReturnValue(models),
  } as unknown as MongoService;
  const repository = new GameDataRepository(mongoService);

  beforeEach(() => {
    jest.clearAllMocks();
    (mongoService.getModels as jest.Mock).mockReturnValue(models);
    models.Game.db.startSession.mockResolvedValue(session);
    // No round won and no wrong tries unless a test says so.
    models.Question.findOne.mockReturnValue(createLeanQuery(null));
    models.GuessAttempt.find.mockReturnValue(createLeanQuery([]));
  });

  it('creates a game and returns its id', async () => {
    models.Game.create.mockResolvedValue({ _id: { toString: () => '507f1f77bcf86cd799439020' } });

    const gameId = await repository.createGame({
      title: 'Game from test',
      createdByUserId: '507f1f77bcf86cd799439021',
    });

    expect(models.Game.create).toHaveBeenCalled();
    expect(gameId).toBe('507f1f77bcf86cd799439020');
  });

  it('submits guess in happy path', async () => {
    models.Game.findById.mockReturnValue(
      createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'active' }),
    );
    models.Question.findOne.mockReturnValue(
      createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1' }),
    );
    models.GameNfcCardGroupAssignment.findOne.mockReturnValue(
      createLeanQuery({ _id: 'a1', groupId: 'grp1' }),
    );
    models.NfcCard.findOne.mockReturnValue(
      createLeanQuery({
        _id: 'c1',
        slotLabel: 'A',
        status: 'active',
        displayName: 'R12 - Monkey',
      }),
    );
    models.AnswerOption.findOne.mockReturnValue(
      createLeanQuery({
        _id: { toString: () => '507f1f77bcf86cd799439022' },
        slotLabel: 'A',
        isCorrect: true,
      }),
    );
    models.Guess.create.mockResolvedValue([
      { _id: { toString: () => '507f1f77bcf86cd799439023' } },
    ]);

    const result = await repository.submitGuess({
      gameId: '507f1f77bcf86cd799439024',
      questionId: '507f1f77bcf86cd799439025',
      guesserUserId: '507f1f77bcf86cd799439026',
      cardUid: 'CARD-UID-A-001',
    });

    expect(result).toEqual({
      guessId: '507f1f77bcf86cd799439023',
      answerOptionId: '507f1f77bcf86cd799439022',
      slotLabel: 'A',
      isCorrect: true,
      cardLabel: 'monkey',
      gameTitle: 'Demo Night',
    });
    expect((session.commitTransaction as jest.Mock)).toHaveBeenCalled();
  });

  it('throws when question is not open', async () => {
    models.Game.findById.mockReturnValue(
      createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'active' }),
    );
    models.Question.findOne.mockReturnValue(
      createLeanQuery({ _id: 'q1', state: 'closed', gameId: 'g1' }),
    );

    await expect(
      repository.submitGuess({
        gameId: '507f1f77bcf86cd799439024',
        questionId: '507f1f77bcf86cd799439025',
        guesserUserId: '507f1f77bcf86cd799439026',
        cardUid: 'CARD-UID-A-001',
      }),
    ).rejects.toThrow('Question is not open for submissions.');

    expect((session.abortTransaction as jest.Mock)).toHaveBeenCalled();
  });

  it('returns isCorrect false when no card group and no slotLabel (unknown card)', async () => {
    models.Game.findById.mockReturnValue(
      createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'active' }),
    );
    models.Question.findOne.mockReturnValue(
      createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1' }),
    );
    models.GameNfcCardGroupAssignment.findOne.mockReturnValue(createLeanQuery(null));

    const result = await repository.submitGuess({
      gameId: '507f1f77bcf86cd799439024',
      questionId: '507f1f77bcf86cd799439025',
      guesserUserId: '507f1f77bcf86cd799439026',
      cardUid: 'CARD-UID-A-001',
    });

    expect(result).toEqual({
      guessId: '',
      answerOptionId: '',
      slotLabel: '?',
      isCorrect: false,
      cardLabel: '?',
      gameTitle: 'Demo Night',
    });
  });

  /** docs/real-time-game/only-one-correct-answer-option.md */
  describe('only one correct and keep trying', () => {
    const GAME = '507f1f77bcf86cd799439024';
    const QUESTION = '507f1f77bcf86cd799439025';
    const scan = { gameId: GAME, questionId: QUESTION, pairName: 'green', cardUid: 'C1', slotLabel: 'A' as const };

    function round(game: Record<string, unknown>, question: Record<string, unknown> = {}, option = { slotLabel: 'A', isCorrect: true }) {
      models.Game.findById.mockReturnValue(createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'active', ...game }));
      models.Question.findOne.mockReturnValue(createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1', ...question }));
      models.GameNfcCardGroupAssignment.findOne.mockReturnValue(createLeanQuery(null));
      models.PairBinding.findOne.mockReturnValue(createLeanQuery(null));
      models.AnswerOption.findOne.mockReturnValue(
        createLeanQuery({ _id: { toString: () => '507f1f77bcf86cd799439022' }, ...option }),
      );
      models.Guess.create.mockResolvedValue([{ _id: { toString: () => '507f1f77bcf86cd799439023' } }]);
      models.GuessAttempt.create.mockResolvedValue([{ _id: { toString: () => '507f1f77bcf86cd799439027' } }]);
    }

    it('reads missing settings as off: games made before the options keep the old rule', () => {
      expect(roundSettingsOf({})).toMatchObject({ onlyOneCorrect: false, keepTrying: false });
      expect(roundSettingsOf({ onlyOneCorrect: true, keepTrying: true })).toMatchObject({ onlyOneCorrect: true, keepTrying: true });
    });

    it('gives new games "only one correct" unless asked otherwise', async () => {
      models.Game.create.mockResolvedValue({ _id: { toString: () => 'g1' } });
      await repository.createGame({ title: 'Quiz', createdByUserId: '507f1f77bcf86cd799439021' });
      expect(models.Game.create).toHaveBeenLastCalledWith(expect.objectContaining({ onlyOneCorrect: true }));
      expect(models.Game.create.mock.calls[0][0]).not.toHaveProperty('keepTrying');

      await repository.createGame({ title: 'Quiz', createdByUserId: '507f1f77bcf86cd799439021', onlyOneCorrect: false, keepTrying: true });
      expect(models.Game.create).toHaveBeenLastCalledWith(expect.objectContaining({ onlyOneCorrect: false, keepTrying: true }));
    });

    it('claims the round for the first correct scan', async () => {
      round({ onlyOneCorrect: true });
      models.Question.updateOne.mockResolvedValue({ modifiedCount: 1 });

      const result = await repository.submitGuess(scan);

      expect(result).toMatchObject({ isCorrect: true, wonRound: true });
      expect(models.Question.updateOne).toHaveBeenCalledWith(
        { _id: 'q1', state: 'open', wonBy: { $exists: false } },
        { $set: { wonBy: { pairName: 'green', guessId: expect.anything(), at: expect.any(Date) } } },
        { session },
      );
    });

    it('refuses a correct scan that loses the claim, rolling its guess back', async () => {
      round({ onlyOneCorrect: true });
      models.Question.updateOne.mockResolvedValue({ modifiedCount: 0 });
      models.Question.findOne
        .mockReturnValueOnce(createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1' }))
        .mockReturnValueOnce(createLeanQuery({ wonBy: { pairName: 'white' } }));

      await expect(repository.submitGuess(scan)).rejects.toEqual(new RoundAlreadyWonError('white'));
      expect(session.abortTransaction).toHaveBeenCalled();
    });

    it('refuses any scan once the round is won, before storing anything', async () => {
      round({ onlyOneCorrect: true }, { wonBy: { pairName: 'white' } }, { slotLabel: 'B', isCorrect: false });

      await expect(repository.submitGuess({ ...scan, slotLabel: 'B' })).rejects.toBeInstanceOf(RoundAlreadyWonError);
      expect(models.Guess.create).not.toHaveBeenCalled();
    });

    it('runs once more after a write conflict, and then finds the round won', async () => {
      round({ onlyOneCorrect: true });
      const conflict = Object.assign(new Error('WriteConflict'), { errorLabels: ['TransientTransactionError'] });
      models.Question.updateOne.mockRejectedValueOnce(conflict);
      models.Question.findOne
        .mockReturnValueOnce(createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1' }))
        .mockReturnValueOnce(createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1', wonBy: { pairName: 'white' } }));

      await expect(repository.submitGuess(scan)).rejects.toEqual(new RoundAlreadyWonError('white'));
      expect(models.Game.findById).toHaveBeenCalledTimes(2);
    });

    it('lets several badges be correct when the option is off', async () => {
      round({ onlyOneCorrect: false });

      const result = await repository.submitGuess(scan);

      expect(result.isCorrect).toBe(true);
      expect(result).not.toHaveProperty('wonRound');
      expect(models.Question.updateOne).not.toHaveBeenCalled();
    });

    it('refuses a scan for a closed round with QuestionNotOpenError', async () => {
      round({}, { state: 'closed' });
      await expect(repository.submitGuess(scan)).rejects.toBeInstanceOf(QuestionNotOpenError);
    });

    it('stores a wrong scan as a try when keep trying is on, so the badge can scan again', async () => {
      round({ keepTrying: true }, {}, { slotLabel: 'B', isCorrect: false });

      const result = await repository.submitGuess({ ...scan, slotLabel: 'B' });

      expect(result).toMatchObject({ guessId: '', attemptId: '507f1f77bcf86cd799439027', isCorrect: false, canRetry: true });
      expect(models.Guess.create).not.toHaveBeenCalled();
      expect(models.GuessAttempt.create).toHaveBeenCalledWith(
        [expect.objectContaining({ pairName: 'green', slotLabel: 'B', cardUid: 'C1' })],
        { session },
      );
    });

    it('stores a correct scan as the answer when keep trying is on', async () => {
      round({ keepTrying: true });

      const result = await repository.submitGuess(scan);

      expect(result).toMatchObject({ guessId: '507f1f77bcf86cd799439023', isCorrect: true });
      expect(models.GuessAttempt.create).not.toHaveBeenCalled();
    });

    it('uses up the answer on a wrong scan when keep trying is off', async () => {
      round({}, {}, { slotLabel: 'B', isCorrect: false });

      const result = await repository.submitGuess({ ...scan, slotLabel: 'B' });

      expect(result.guessId).toBe('507f1f77bcf86cd799439023');
      expect(result).not.toHaveProperty('canRetry');
    });

    it('marks badges that never scanned too slow when the round was won; badges that tried stay wrong', async () => {
      models.AnswerOption.findOne.mockReturnValue(createLeanQuery({ slotLabel: 'A', isCorrect: true }));
      models.PairBinding.find.mockReturnValue(
        createLeanQuery([
          { pairName: 'green', joined: true },
          { pairName: 'white', joined: true },
          { pairName: 'red', joined: true },
        ]),
      );
      models.Guess.find.mockReturnValue(createLeanQuery([{ pairName: 'green', slotLabel: 'A' }]));
      models.GuessAttempt.find.mockReturnValue(
        createLeanQuery([
          { pairName: 'white', slotLabel: 'C', createdAt: new Date('2026-12-27T10:00:02Z') },
          { pairName: 'white', slotLabel: 'B', createdAt: new Date('2026-12-27T10:00:01Z') },
        ]),
      );
      models.Question.findOne.mockReturnValue(createLeanQuery({ wonBy: { pairName: 'green' } }));

      const result = await repository.computeQuestionResult(GAME, QUESTION);

      expect(result.wonBy).toBe('green');
      expect(result.results).toEqual([
        { pairName: 'green', stationName: 'green', badgeName: 'green', slotLabel: 'A', isCorrect: true },
        // Its last try, wrong.
        { pairName: 'white', stationName: 'white', badgeName: 'white', slotLabel: 'C', isCorrect: false },
        { pairName: 'red', stationName: 'red', badgeName: 'red', slotLabel: null, isCorrect: false, tooSlow: true },
      ]);
    });

    it('marks no one too slow when no one won', async () => {
      models.AnswerOption.findOne.mockReturnValue(createLeanQuery({ slotLabel: 'A', isCorrect: true }));
      models.PairBinding.find.mockReturnValue(createLeanQuery([{ pairName: 'red', joined: true }]));
      models.Guess.find.mockReturnValue(createLeanQuery([]));

      const result = await repository.computeQuestionResult(GAME, QUESTION);

      expect(result).not.toHaveProperty('wonBy');
      expect(result.results).toEqual([
        { pairName: 'red', stationName: 'red', badgeName: 'red', slotLabel: null, isCorrect: false },
      ]);
    });
  });

  it('computes question results for every joined player, skipping bound badges that never joined', async () => {
    models.AnswerOption.findOne.mockReturnValue(
      createLeanQuery({ slotLabel: 'B', isCorrect: true }),
    );
    models.Guess.find.mockReturnValue(
      createLeanQuery([
        { pairName: 'green', slotLabel: 'B' },
        { pairName: 'white', slotLabel: 'A' },
      ]),
    );
    models.PairBinding.find.mockReturnValue(
      createLeanQuery([
        { pairName: 'green', joined: true },
        { pairName: 'white', stationName: 'white', joined: true },
        { pairName: 'white-2', stationName: 'white', joined: true },
        // Bound with its station but switched off: not shown as "no answer".
        { pairName: 'black', stationName: 'white', joined: false },
      ]),
    );

    const result = await repository.computeQuestionResult(
      '507f1f77bcf86cd799439024',
      '507f1f77bcf86cd799439025',
    );

    expect(result).toEqual({
      gameId: '507f1f77bcf86cd799439024',
      questionId: '507f1f77bcf86cd799439025',
      correctSlotLabel: 'B',
      results: [
        { pairName: 'green', stationName: 'green', badgeName: 'green', slotLabel: 'B', isCorrect: true },
        { pairName: 'white', stationName: 'white', badgeName: 'white', slotLabel: 'A', isCorrect: false },
        { pairName: 'white-2', stationName: 'white', badgeName: 'white-2', slotLabel: null, isCorrect: false },
      ],
    });
  });

  it('charts only joined players (and anyone who guessed)', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ _id: { toString: () => 'g1' }, title: 'Demo Night' }));
    models.Question.find.mockReturnValue({
      sort: () => createLeanQuery([{ _id: { toString: () => 'q1' }, sequence: 1 }]),
    });
    models.PairBinding.find.mockReturnValue(
      createLeanQuery([
        { pairName: 'power-cable', stationName: 'power-cable', joined: true },
        { pairName: 'black', stationName: 'power-cable', joined: false },
      ]),
    );
    models.GameNfcCardGroupAssignment.findOne.mockReturnValue(createLeanQuery(null));
    models.Guess.find.mockReturnValue(
      createLeanQuery([{ questionId: { toString: () => 'q1' }, pairName: 'power-cable', slotLabel: 'A' }]),
    );
    models.AnswerOption.find.mockReturnValue(
      createLeanQuery([{ questionId: { toString: () => 'q1' }, slotLabel: 'A', isCorrect: true }]),
    );

    const chart = await repository.getGameGuessChart('507f1f77bcf86cd799439024');

    expect(chart.pairs).toEqual(['power-cable']);
    expect(chart.questions[0].byPair).toEqual({
      'power-cable': expect.objectContaining({ slotLabel: 'A', isCorrect: true }),
    });
  });

  it('stores the scanning badge as the player and the relay as the station', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'active' }));
    models.PairBinding.findOne.mockReturnValue(
      createLeanQuery({ pairName: 'white-2', stationName: 'white' }),
    );
    models.Question.findOne.mockReturnValue(
      createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1' }),
    );
    models.GameNfcCardGroupAssignment.findOne.mockReturnValue(createLeanQuery(null));
    models.AnswerOption.findOne.mockReturnValue(
      createLeanQuery({
        _id: { toString: () => '507f1f77bcf86cd799439022' },
        slotLabel: 'B',
        isCorrect: true,
      }),
    );
    models.Guess.create.mockResolvedValue([
      { _id: { toString: () => '507f1f77bcf86cd799439023' } },
    ]);

    await repository.submitGuess({
      gameId: '507f1f77bcf86cd799439024',
      questionId: '507f1f77bcf86cd799439025',
      pairName: 'white',
      badgeName: 'white-2',
      cardUid: 'DB:93:B7:08',
      slotLabel: 'B',
    });

    expect(models.PairBinding.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ pairName: 'white-2', stationName: 'white' }),
      undefined,
      expect.anything(),
    );
    expect(models.Guess.create).toHaveBeenCalledWith(
      [expect.objectContaining({ pairName: 'white-2', stationName: 'white', badgeName: 'white-2' })],
      expect.anything(),
    );
  });

  it('rejects a guess while the game is paused, before storing anything', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'paused' }));
    models.Question.findOne.mockReturnValue(createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1' }));

    await expect(
      repository.submitGuess({
        gameId: '507f1f77bcf86cd799439024',
        questionId: '507f1f77bcf86cd799439025',
        pairName: 'white',
        badgeName: 'white',
        cardUid: 'DB:93:B7:08',
        slotLabel: 'B',
      }),
    ).rejects.toThrow(GameNotActiveError);
    expect(models.Guess.create).not.toHaveBeenCalled();
  });

  it('rejects a guess from a badge that is not bound to the station', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'active' }));
    models.PairBinding.findOne.mockReturnValue(createLeanQuery(null));

    await expect(
      repository.submitGuess({
        gameId: '507f1f77bcf86cd799439024',
        questionId: '507f1f77bcf86cd799439025',
        pairName: 'white',
        badgeName: 'red-2',
        cardUid: 'DB:93:B7:08',
        slotLabel: 'B',
      }),
    ).rejects.toThrow("Badge 'red-2' is not bound to station 'white'");
    expect(models.Guess.create).not.toHaveBeenCalled();
  });

  it('keys a Mode 1 guess by pairName without a binding lookup', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'active' }));
    models.Question.findOne.mockReturnValue(
      createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1' }),
    );
    models.GameNfcCardGroupAssignment.findOne.mockReturnValue(createLeanQuery(null));
    models.AnswerOption.findOne.mockReturnValue(
      createLeanQuery({
        _id: { toString: () => '507f1f77bcf86cd799439022' },
        slotLabel: 'A',
        isCorrect: true,
      }),
    );
    models.Guess.create.mockResolvedValue([
      { _id: { toString: () => '507f1f77bcf86cd799439023' } },
    ]);
    models.PairBinding.findOne.mockReturnValue(createLeanQuery(null));

    await repository.submitGuess({
      gameId: '507f1f77bcf86cd799439024',
      questionId: '507f1f77bcf86cd799439025',
      pairName: 'white',
      cardUid: '5B:6F:B8:08',
      slotLabel: 'A',
    });

    // Only the swap check (replacesBadgeNames), never the badge-on-station check.
    expect(models.PairBinding.findOne).not.toHaveBeenCalledWith(
      expect.objectContaining({ stationName: expect.anything() }),
      undefined,
      expect.anything(),
    );
    expect(models.Guess.create).toHaveBeenCalledWith(
      [expect.objectContaining({ pairName: 'white', stationName: 'white' })],
      expect.anything(),
    );
  });

  it('binds one player per roster badge and drops badges that left the roster', async () => {
    models.PairBinding.deleteMany.mockResolvedValue({ deletedCount: 1 });
    models.PairBinding.updateOne.mockResolvedValue({ matchedCount: 1 });

    const bound = await repository.bindStation({
      stationName: 'white',
      badgeNames: ['white', 'white-2', 'white'],
      gameId: '507f1f77bcf86cd799439024',
    });

    expect(bound).toEqual(['white', 'white-2']);
    expect(models.PairBinding.deleteMany).toHaveBeenCalledWith({
      $or: [{ stationName: 'white' }, { stationName: null, pairName: 'white' }],
      pairName: { $nin: ['white', 'white-2'] },
    });
    expect(models.PairBinding.updateOne).toHaveBeenCalledTimes(2);
    expect(models.PairBinding.updateOne).toHaveBeenCalledWith(
      { pairName: 'white-2' },
      expect.objectContaining({
        $set: expect.objectContaining({ stationName: 'white', joined: false }),
      }),
      { upsert: true },
    );
  });

  it('marks only the listed station badges joined', async () => {
    models.PairBinding.find.mockReturnValue(createLeanQuery([{ pairName: 'white-2' }]));
    models.PairBinding.updateMany.mockResolvedValue({ matchedCount: 1 });

    const joined = await repository.markJoined({
      gameId: '507f1f77bcf86cd799439024',
      stationName: 'white',
      badgeNames: ['white-2'],
    });

    expect(joined).toEqual(['white-2']);
    expect(models.PairBinding.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ pairName: { $in: ['white-2'] } }),
      { $set: expect.objectContaining({ joined: true }) },
    );
  });

  it('auto-closes only on joined players, ignoring bound badges that never joined', async () => {
    models.PairBinding.find.mockReturnValue(
      createLeanQuery([{ pairName: 'white' }, { pairName: 'white-2' }]),
    );
    models.Guess.find.mockReturnValue(
      createLeanQuery([{ pairName: 'white' }, { pairName: 'white-2' }]),
    );

    await expect(
      repository.haveAllJoinedPlayersGuessed(
        '507f1f77bcf86cd799439024',
        '507f1f77bcf86cd799439025',
      ),
    ).resolves.toBe(true);
    expect(models.PairBinding.find).toHaveBeenCalledWith(
      expect.objectContaining({ joined: true }),
      { pairName: 1, replacesBadgeNames: 1 },
    );
  });

  it('waits while a joined badge has not guessed', async () => {
    models.PairBinding.find.mockReturnValue(
      createLeanQuery([{ pairName: 'white' }, { pairName: 'white-2' }]),
    );
    models.Guess.find.mockReturnValue(createLeanQuery([{ pairName: 'white' }]));

    await expect(
      repository.haveAllJoinedPlayersGuessed(
        '507f1f77bcf86cd799439024',
        '507f1f77bcf86cd799439025',
      ),
    ).resolves.toBe(false);
  });

  it('lists each station once, treating legacy bindings as their own station', async () => {
    models.PairBinding.find.mockReturnValue(
      createLeanQuery([
        { pairName: 'green' },
        { pairName: 'white', stationName: 'white' },
        { pairName: 'white-2', stationName: 'white' },
      ]),
    );

    await expect(
      repository.getStationNamesByGameId('507f1f77bcf86cd799439024'),
    ).resolves.toEqual(['green', 'white']);
  });

  it('returns game scores scoped to startedAt', async () => {
    const startedAt = new Date('2026-07-19T00:00:00.000Z');
    models.Game.findById.mockReturnValue(createLeanQuery({ startedAt }));
    models.Question.countDocuments.mockResolvedValue(4);
    models.Guess.find.mockReturnValue(
      createLeanQuery([
        {
          pairName: 'green',
          answerOptionId: { toString: () => '507f1f77bcf86cd799439030' },
        },
        {
          pairName: 'white',
          answerOptionId: { toString: () => '507f1f77bcf86cd799439031' },
        },
      ]),
    );
    models.AnswerOption.find.mockReturnValue(
      createLeanQuery([
        { _id: { toString: () => '507f1f77bcf86cd799439030' }, isCorrect: true },
        { _id: { toString: () => '507f1f77bcf86cd799439031' }, isCorrect: false },
      ]),
    );
    models.PairBinding.find.mockReturnValue(
      createLeanQuery([{ pairName: 'green' }, { pairName: 'white', stationName: 'black' }]),
    );

    const result = await repository.getGameScores('507f1f77bcf86cd799439024');

    expect(models.Guess.find).toHaveBeenCalledWith(
      expect.objectContaining({
        createdAt: { $gte: startedAt },
      }),
    );
    expect(result).toEqual({
      gameId: '507f1f77bcf86cd799439024',
      scores: [
        { pairName: 'green', stationName: 'green', badgeName: 'green', correct: 1, total: 4 },
        { pairName: 'white', stationName: 'black', badgeName: 'white', correct: 0, total: 4 },
      ],
    });
  });

  it('keeps a removed badge that guessed in scores and results', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({}));
    models.Question.countDocuments.mockResolvedValue(2);
    models.Guess.find.mockReturnValue(
      createLeanQuery([
        {
          pairName: 'black',
          stationName: 'power-cable',
          slotLabel: 'A',
          answerOptionId: { toString: () => '507f1f77bcf86cd799439030' },
        },
      ]),
    );
    models.AnswerOption.find.mockReturnValue(
      createLeanQuery([{ _id: { toString: () => '507f1f77bcf86cd799439030' }, isCorrect: true }]),
    );
    models.AnswerOption.findOne.mockReturnValue(createLeanQuery({ slotLabel: 'A', isCorrect: true }));
    models.PairBinding.find.mockReturnValue(
      createLeanQuery([{ pairName: 'power-cable', stationName: 'power-cable', joined: true }]),
    );

    const scores = await repository.getGameScores('507f1f77bcf86cd799439024');
    const result = await repository.computeQuestionResult(
      '507f1f77bcf86cd799439024',
      '507f1f77bcf86cd799439025',
    );

    expect(scores.scores).toEqual([
      { pairName: 'black', stationName: 'power-cable', badgeName: 'black', correct: 1, total: 2 },
      { pairName: 'power-cable', stationName: 'power-cable', badgeName: 'power-cable', correct: 0, total: 2 },
    ]);
    expect(result.results.map((r) => r.badgeName)).toEqual(['power-cable', 'black']);
  });

  describe('badge swap (docs/hardware/hardware-failures.md 4.6)', () => {
    const gameId = '507f1f77bcf86cd799439024';
    const correctId = { toString: () => '507f1f77bcf86cd799439030' };
    const wrongId = { toString: () => '507f1f77bcf86cd799439031' };

    it("keeps a swapped player's score: guesses on the broken badge count for the spare", async () => {
      models.Game.findById.mockReturnValue(createLeanQuery({}));
      models.Question.countDocuments.mockResolvedValue(3);
      models.Guess.find.mockReturnValue(
        createLeanQuery([
          { pairName: 'purple', stationName: 'white', answerOptionId: correctId },
          { pairName: 'purple', stationName: 'white', answerOptionId: wrongId },
          { pairName: 'spare-1', stationName: 'black', answerOptionId: correctId },
          { pairName: 'green', stationName: 'white', answerOptionId: correctId },
        ]),
      );
      models.AnswerOption.find.mockReturnValue(createLeanQuery([{ _id: correctId, isCorrect: true }]));
      models.PairBinding.find.mockReturnValue(
        createLeanQuery([
          { pairName: 'spare-1', stationName: 'black', replacesBadgeNames: ['purple'] },
          { pairName: 'green', stationName: 'white' },
          // Put back by a roster sync: not a second player.
          { pairName: 'purple', stationName: 'white' },
        ]),
      );

      const { scores } = await repository.getGameScores(gameId);

      expect(scores).toEqual([
        { pairName: 'spare-1', stationName: 'black', badgeName: 'spare-1', correct: 2, total: 3 },
        { pairName: 'green', stationName: 'white', badgeName: 'green', correct: 1, total: 3 },
      ]);
    });

    it('counts an answer on the broken badge as the spare having answered the round', async () => {
      models.PairBinding.find.mockReturnValue(
        createLeanQuery([{ pairName: 'spare-1', joined: true, replacesBadgeNames: ['purple'] }]),
      );
      models.Guess.find.mockReturnValue(createLeanQuery([{ pairName: 'purple' }]));

      await expect(repository.haveAllJoinedPlayersGuessed(gameId, '507f1f77bcf86cd799439025')).resolves.toBe(true);
      expect(models.Guess.find).toHaveBeenCalledWith(
        expect.objectContaining({ pairName: { $in: ['spare-1', 'purple'] } }),
        { pairName: 1 },
      );
    });

    it('refuses a second answer for the round from the spare', async () => {
      models.Game.findById.mockReturnValue(createLeanQuery({ _id: 'g1', title: 'Demo Night', state: 'active' }));
      models.Question.findOne.mockReturnValue(createLeanQuery({ _id: 'q1', state: 'open', gameId: 'g1' }));
      models.GameNfcCardGroupAssignment.findOne.mockReturnValue(createLeanQuery(null));
      models.AnswerOption.findOne.mockReturnValue(createLeanQuery({ _id: correctId, slotLabel: 'A', isCorrect: true }));
      models.PairBinding.findOne.mockReturnValue(createLeanQuery({ replacesBadgeNames: ['purple'] }));
      models.Guess.exists.mockReturnValue({ session: jest.fn().mockResolvedValue({ _id: 'guess-1' }) });

      await expect(
        repository.submitGuess({
          gameId,
          questionId: '507f1f77bcf86cd799439025',
          pairName: 'spare-1',
          cardUid: '5B:6F:B8:08',
          slotLabel: 'A',
        }),
      ).rejects.toThrow(AlreadyAnsweredError);
      expect(models.Guess.create).not.toHaveBeenCalled();
    });

    it("gives the spare the broken badge's place and removes the broken badge", async () => {
      models.PairBinding.findOne.mockReturnValue(
        createLeanQuery({
          _id: 'b1',
          pairName: 'spare-0',
          stationName: 'white',
          joined: true,
          readyForNextQuestion: true,
          replacesBadgeNames: ['purple'],
        }),
      );

      const result = await repository.swapBadge({
        gameId,
        fromBadgeName: 'spare-0',
        toBadgeName: 'spare-1',
        toStationName: 'black',
      });

      expect(result).toEqual({ fromStationName: 'white' });
      expect(models.PairBinding.updateOne).toHaveBeenCalledWith(
        { pairName: 'spare-1' },
        {
          $set: expect.objectContaining({
            stationName: 'black',
            joined: true,
            readyForNextQuestion: true,
            replacesBadgeNames: ['purple', 'spare-0'],
          }),
          $setOnInsert: { pairName: 'spare-1' },
        },
        expect.objectContaining({ upsert: true }),
      );
      expect(models.PairBinding.deleteOne).toHaveBeenCalledWith({ _id: 'b1' }, expect.anything());
    });

    it('refuses to swap a badge that is not in the game', async () => {
      models.PairBinding.findOne.mockReturnValue(createLeanQuery(null));

      await expect(
        repository.swapBadge({ gameId, fromBadgeName: 'purple', toBadgeName: 'spare-1', toStationName: 'black' }),
      ).rejects.toThrow(BadgeNotInGameError);
      expect(models.PairBinding.updateOne).not.toHaveBeenCalled();
    });

    it('marks open faults on the badge as swapped in the paused game', async () => {
      models.Game.findById.mockReturnValue(
        createLeanQuery({
          _id: 'g1',
          state: 'paused',
          pause: {
            reason: 'hardware',
            at: new Date('2026-12-27T09:00:01Z'),
            faults: [
              { kind: 'nfc-failed', stationName: 'white', badgeName: 'purple', detectedAt: new Date('2026-12-27T09:00:00Z') },
            ],
          },
        }),
      );

      const pause = await repository.resolvePauseFaults(gameId, 'purple', 'swap', 'spare-1');

      expect(pause?.faults).toEqual([
        expect.objectContaining({ badgeName: 'purple', resolvedBy: 'swap', swappedTo: 'spare-1', recoveredAt: null }),
      ]);
      expect(models.Game.updateOne).toHaveBeenCalledWith(
        { _id: 'g1', state: 'paused' },
        { $set: { 'pause.faults': [expect.objectContaining({ resolvedBy: 'swap', swappedTo: 'spare-1' })] } },
      );
    });
  });

  describe('syncStationRoster', () => {
    const gameId = '507f1f77bcf86cd799439024';

    it('binds new roster badges and unbinds badges that left, keeping existing players', async () => {
      models.PairBinding.find
        .mockReturnValueOnce(
          createLeanQuery([
            { pairName: 'power-cable', stationName: 'power-cable', gameId, joined: true },
            { pairName: 'white-2', stationName: 'power-cable', gameId, joined: false },
          ]),
        )
        .mockReturnValueOnce(createLeanQuery([]));
      models.Game.findById.mockReturnValue(createLeanQuery({ state: 'lobby' }));

      const changes = await repository.syncStationRoster({
        stationName: 'power-cable',
        badgeNames: ['power-cable', 'black'],
      });

      expect(changes).toEqual([
        { gameId, stationName: 'power-cable', added: ['black'], removed: ['white-2'], skipped: [] },
      ]);
      expect(models.PairBinding.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({ pairName: { $in: ['white-2'] } }),
      );
      expect(models.PairBinding.updateOne).toHaveBeenCalledTimes(1);
      expect(models.PairBinding.updateOne).toHaveBeenCalledWith(
        { pairName: 'black' },
        expect.objectContaining({
          $set: expect.objectContaining({ stationName: 'power-cable', joined: false }),
        }),
        { upsert: true },
      );
    });

    it('skips a roster name bound to another station', async () => {
      models.PairBinding.find
        .mockReturnValueOnce(createLeanQuery([{ pairName: 'white', stationName: 'white', gameId }]))
        .mockReturnValueOnce(
          createLeanQuery([{ pairName: 'black', stationName: 'power-cable', gameId }]),
        );
      models.Game.findById.mockReturnValue(createLeanQuery({ state: 'active' }));

      const changes = await repository.syncStationRoster({
        stationName: 'white',
        badgeNames: ['white', 'black'],
      });

      expect(changes).toEqual([
        { gameId, stationName: 'white', added: [], removed: [], skipped: ['black'] },
      ]);
      expect(models.PairBinding.updateOne).not.toHaveBeenCalled();
    });

    it('leaves finished games alone', async () => {
      models.PairBinding.find.mockReturnValueOnce(
        createLeanQuery([{ pairName: 'white', stationName: 'white', gameId }]),
      );
      models.Game.findById.mockReturnValue(createLeanQuery({ state: 'completed' }));

      await expect(
        repository.syncStationRoster({ stationName: 'white', badgeNames: ['white-2'] }),
      ).resolves.toEqual([]);
      expect(models.PairBinding.deleteMany).not.toHaveBeenCalled();
    });
  });

  it("unbinds only that station's players for the game", async () => {
    models.PairBinding.find.mockReturnValue(
      createLeanQuery([{ pairName: 'power-cable' }, { pairName: 'black' }]),
    );

    const removed = await repository.unbindStation({
      gameId: '507f1f77bcf86cd799439024',
      stationName: 'power-cable',
    });

    expect(removed).toEqual(['power-cable', 'black']);
    expect(models.PairBinding.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: [
          { stationName: 'power-cable' },
          { stationName: null, pairName: 'power-cable' },
        ],
      }),
    );
  });

  it('clears every binding on Play Again', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ state: 'completed' }));

    await repository.setGameState({ gameId: '507f1f77bcf86cd799439024', state: 'ready' });

    expect(models.PairBinding.deleteMany).toHaveBeenCalledWith({
      gameId: expect.anything(),
    });
    expect(models.PairBinding.updateMany).not.toHaveBeenCalled();
    expect(models.Guess.deleteMany).toHaveBeenCalled();
    expect(models.GuessAttempt.deleteMany).toHaveBeenCalledWith({ gameId: expect.anything() });
    // A won round opens fresh on the next run.
    expect(models.Question.updateMany).toHaveBeenCalledWith(expect.anything(), {
      $set: { state: 'closed' },
      $unset: { openedAt: '', closedAt: '', wonBy: '' },
    });
  });

  it('keeps startedAt on Resume, so guesses from before the pause still score', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ state: 'paused' }));

    const result = await repository.setGameState({ gameId: '507f1f77bcf86cd799439024', state: 'active' });

    expect(result).toEqual({ gameId: '507f1f77bcf86cd799439024', state: 'active', previousState: 'paused' });
    expect(models.Game.updateOne).toHaveBeenCalledWith(expect.anything(), { $set: { state: 'active', pause: null } });
  });

  it('sets startedAt on Start Game', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ state: 'lobby' }));

    await repository.setGameState({ gameId: '507f1f77bcf86cd799439024', state: 'active' });

    expect(models.Game.updateOne).toHaveBeenCalledWith(expect.anything(), {
      $set: { state: 'active', pause: null, startedAt: expect.any(Date) },
    });
  });

  it('refuses Play Again / Restart for a Leitner game (single-use, L8)', async () => {
    models.Game.findById.mockReturnValue(createLeanQuery({ state: 'completed', kind: 'leitner-solo' }));

    await expect(
      repository.setGameState({ gameId: '507f1f77bcf86cd799439024', state: 'ready' }),
    ).rejects.toThrow(/single-use/);
    expect(models.Guess.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes a game and everything stored for it (L10)', async () => {
    models.Question.find.mockReturnValue(createLeanQuery([{ _id: 'q1' }, { _id: 'q2' }]));

    await repository.deleteGame('507f1f77bcf86cd799439024');

    expect(models.AnswerOption.deleteMany).toHaveBeenCalledWith({ questionId: { $in: ['q1', 'q2'] } });
    for (const model of [models.Guess, models.GuessAttempt, models.Question, models.GameParticipant, models.GameNfcCardGroupAssignment, models.PairBinding, models.PlayerBinding]) {
      expect(model.deleteMany).toHaveBeenCalledWith({ gameId: expect.anything() });
    }
    expect(models.Game.deleteOne).toHaveBeenCalledWith({ _id: expect.anything() });
  });

  describe('pause reason (docs/hardware/hardware-failures.md 4.3)', () => {
    const fault: HardwareFault = {
      kind: 'nfc-failed',
      stationName: 'white',
      badgeName: 'purple',
      detail: 'EIO',
      detectedAt: '2026-12-27T09:00:00.000Z',
    };

    it('stores a hardware pause with its faults', async () => {
      models.Game.findById.mockReturnValue(createLeanQuery({ state: 'active' }));

      await repository.setGameState({
        gameId: '507f1f77bcf86cd799439024',
        state: 'paused',
        pause: { reason: 'hardware', faults: [fault] },
      });

      expect(models.Game.updateOne).toHaveBeenCalledWith(expect.anything(), {
        $set: {
          state: 'paused',
          pause: {
            reason: 'hardware',
            at: expect.any(Date),
            faults: [
              {
                kind: 'nfc-failed',
                stationName: 'white',
                badgeName: 'purple',
                detail: 'EIO',
                detectedAt: new Date(fault.detectedAt),
                recoveredAt: null,
              },
            ],
          },
        },
      });
    });

    it('stores a referee pause when no reason is given', async () => {
      models.Game.findById.mockReturnValue(createLeanQuery({ state: 'active' }));

      await repository.setGameState({ gameId: '507f1f77bcf86cd799439024', state: 'paused' });

      expect(models.Game.updateOne).toHaveBeenCalledWith(expect.anything(), {
        $set: { state: 'paused', pause: { reason: 'referee', at: expect.any(Date), faults: [] } },
      });
    });

    it('marks a stored fault recovered when it is no longer live, and never resumes', async () => {
      models.Game.findById.mockReturnValue(
        createLeanQuery({
          _id: 'g1',
          state: 'paused',
          pause: {
            reason: 'hardware',
            at: new Date('2026-12-27T09:00:01Z'),
            faults: [{ ...fault, detectedAt: new Date(fault.detectedAt), recoveredAt: null }],
          },
        }),
      );

      const pause = await repository.updatePauseFaults('507f1f77bcf86cd799439024', [], new Date('2026-12-27T09:01:00Z'));

      expect(pause?.faults).toEqual([{ ...fault, recoveredAt: '2026-12-27T09:01:00.000Z' }]);
      expect(models.Game.updateOne).toHaveBeenCalledWith(
        { _id: 'g1', state: 'paused' },
        { $set: { pause: expect.objectContaining({ reason: 'hardware' }) } },
      );
      expect(models.Game.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ $set: expect.objectContaining({ state: expect.anything() }) }),
      );
    });

    it('leaves a game that is not paused alone', async () => {
      models.Game.findById.mockReturnValue(createLeanQuery({ _id: 'g1', state: 'active' }));

      expect(await repository.updatePauseFaults('507f1f77bcf86cd799439024', [fault])).toBeNull();
      expect(models.Game.updateOne).not.toHaveBeenCalled();
    });

    it('merges faults: adds new ones, marks fixed ones, reopens one that comes back', () => {
      const now = '2026-12-27T09:02:00.000Z';
      const lost: HardwareFault = { kind: 'badge-lost', stationName: 'white', badgeName: 'spare', detectedAt: now };
      const fixed = { ...fault, recoveredAt: '2026-12-27T09:01:00.000Z' };

      expect(mergePauseFaults([{ ...fault, recoveredAt: null }], [fault], now)).toBeNull();
      expect(mergePauseFaults([fixed], [fault, lost], now)).toEqual([
        { ...fault, recoveredAt: null },
        { ...lost, recoveredAt: null },
      ]);
      expect(mergePauseFaults([{ ...fault, recoveredAt: null, resolvedBy: 'swap' }], [], now)).toBeNull();
    });
  });
});
