import {
  answeredAttemptStatementId,
  answeredStatementId,
  assessedStatementId,
  buildActor,
  buildAnsweredStatement,
  buildGameStatements,
  buildScoredStatement,
  gameActivityId,
  gameRegistration,
  questionActivityId,
  scoredStatementId,
  UnattributedBadgeError,
  XAPI_BASE_IRI,
  XAPI_HOMEPAGE,
  type BuildGameStatementsInput,
} from './statement-builder';
import { playerLabel } from '../persistence/player.repository';
import { foldTracks, observationsFromStatements } from '../learning/leitner';

const GAME_ID = '6650f00000000000000000f0';
const QUESTION_ID = '6650a00000000000000000a0';
const GUESS_ID = '6650b00000000000000000b0';
const PLAYER_ID = '6650c00000000000000000c0';
const EXTERNAL_ID = '7f3a2c1e-5b8d-4e6a-9c0f-1d2e3f4a5b6c';

function iso(value: string): Date {
  return new Date(value);
}

describe('identifiers', () => {
  it('builds activity ids from the locked base IRI', () => {
    expect(gameActivityId(GAME_ID)).toBe(`${XAPI_BASE_IRI}/games/${GAME_ID}`);
    expect(questionActivityId(GAME_ID, QUESTION_ID)).toBe(
      `${XAPI_BASE_IRI}/games/${GAME_ID}/questions/${QUESTION_ID}`,
    );
  });

  it('derives stable UUID v5s, so re-generating for the same ids is idempotent', () => {
    expect(gameRegistration(GAME_ID)).toBe(gameRegistration(GAME_ID));
    expect(answeredStatementId(GAME_ID, GUESS_ID)).toBe(answeredStatementId(GAME_ID, GUESS_ID));
    expect(scoredStatementId(GAME_ID, PLAYER_ID)).toBe(scoredStatementId(GAME_ID, PLAYER_ID));
  });

  it('gives different guesses in the same game different statement ids', () => {
    expect(answeredStatementId(GAME_ID, GUESS_ID)).not.toBe(answeredStatementId(GAME_ID, 'other'));
  });

  it('looks like a UUID', () => {
    expect(gameRegistration(GAME_ID)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe('buildActor', () => {
  it('identifies the player only by account + externalId, with a non-identifying label', () => {
    expect(buildActor(EXTERNAL_ID)).toEqual({
      objectType: 'Agent',
      name: playerLabel(EXTERNAL_ID),
      account: { homePage: XAPI_HOMEPAGE, name: EXTERNAL_ID },
    });
  });

  it('never includes a first name or email', () => {
    const actor = buildActor(EXTERNAL_ID);
    expect(JSON.stringify(actor)).not.toMatch(/mia|mbox|email/i);
  });
});

describe('buildAnsweredStatement', () => {
  const question = {
    id: QUESTION_ID,
    text: '사과 is what?',
    openedAt: iso('2026-10-05T09:14:00.000Z'),
    answerOptions: [
      { slotLabel: 'A', text: 'Banana', isCorrect: false },
      { slotLabel: 'B', text: 'Apple', isCorrect: true },
      { slotLabel: 'C', text: 'Pear', isCorrect: false },
    ],
  };

  it('matches the LRS.md worked example shape for a wrong guess', () => {
    const guess = {
      id: GUESS_ID,
      questionId: QUESTION_ID,
      badgeName: 'badge-red',
      stationName: 'station-1',
      slotLabel: 'A',
      createdAt: iso('2026-10-05T09:14:03.120Z'),
    };

    const statement = buildAnsweredStatement({
      gameId: GAME_ID,
      guess,
      question,
      externalId: EXTERNAL_ID,
    });

    expect(statement).toEqual({
      id: answeredStatementId(GAME_ID, GUESS_ID),
      actor: buildActor(EXTERNAL_ID),
      verb: { id: 'http://adlnet.gov/expapi/verbs/answered', display: { 'en-US': 'answered' } },
      object: {
        objectType: 'Activity',
        id: questionActivityId(GAME_ID, QUESTION_ID),
        definition: {
          type: 'http://adlnet.gov/expapi/activities/cmi.interaction',
          name: { 'en-US': '사과 is what?' },
          interactionType: 'choice',
          correctResponsesPattern: ['B'],
          choices: [
            { id: 'A', description: { 'en-US': 'Banana' } },
            { id: 'B', description: { 'en-US': 'Apple' } },
            { id: 'C', description: { 'en-US': 'Pear' } },
          ],
        },
      },
      result: { response: 'A', success: false, duration: 'PT3.1S' },
      timestamp: '2026-10-05T09:14:03.120Z',
      context: {
        registration: gameRegistration(GAME_ID),
        contextActivities: { parent: [{ id: gameActivityId(GAME_ID) }] },
        extensions: {
          [`${XAPI_BASE_IRI}/ext/game-id`]: GAME_ID,
          [`${XAPI_BASE_IRI}/ext/station-name`]: 'station-1',
          [`${XAPI_BASE_IRI}/ext/badge-name`]: 'badge-red',
        },
      },
    });
  });

  it('marks success true for the correct slot', () => {
    const guess = {
      id: GUESS_ID,
      questionId: QUESTION_ID,
      badgeName: 'badge-red',
      slotLabel: 'B',
      createdAt: iso('2026-10-05T09:14:03.120Z'),
    };
    const statement = buildAnsweredStatement({ gameId: GAME_ID, guess, question, externalId: EXTERNAL_ID });
    expect(statement.result.success).toBe(true);
  });

  it('omits result.duration when the question has no openedAt', () => {
    const guess = {
      id: GUESS_ID,
      questionId: QUESTION_ID,
      badgeName: 'badge-red',
      slotLabel: 'B',
      createdAt: iso('2026-10-05T09:14:03.120Z'),
    };
    const statement = buildAnsweredStatement({
      gameId: GAME_ID,
      guess,
      question: { ...question, openedAt: null },
      externalId: EXTERNAL_ID,
    });
    expect(statement.result.duration).toBeUndefined();
  });

  it('falls back station-name extension to the badge name when no station is recorded', () => {
    const guess = {
      id: GUESS_ID,
      questionId: QUESTION_ID,
      badgeName: 'pair-1',
      slotLabel: 'B',
      createdAt: iso('2026-10-05T09:14:03.120Z'),
    };
    const statement = buildAnsweredStatement({ gameId: GAME_ID, guess, question, externalId: EXTERNAL_ID });
    expect(statement.context.extensions[`${XAPI_BASE_IRI}/ext/station-name`]).toBe('pair-1');
  });

  it('throws if the guess chose a slot the question has no option for', () => {
    const guess = {
      id: GUESS_ID,
      questionId: QUESTION_ID,
      badgeName: 'badge-red',
      slotLabel: 'Z',
      createdAt: iso('2026-10-05T09:14:03.120Z'),
    };
    expect(() =>
      buildAnsweredStatement({ gameId: GAME_ID, guess, question, externalId: EXTERNAL_ID }),
    ).toThrow(/no answer option/);
  });
});

describe('buildScoredStatement', () => {
  it('matches the LRS.md field table', () => {
    const statement = buildScoredStatement({
      gameId: GAME_ID,
      gameTitle: 'Korean Vocab Night',
      score: { badgeName: 'badge-red', correct: 7, total: 10 },
      playerId: PLAYER_ID,
      externalId: EXTERNAL_ID,
      startedAt: iso('2026-10-05T09:00:00.000Z'),
      endedAt: iso('2026-10-05T09:20:00.000Z'),
    });

    expect(statement).toEqual({
      id: scoredStatementId(GAME_ID, PLAYER_ID),
      actor: buildActor(EXTERNAL_ID),
      verb: { id: 'http://adlnet.gov/expapi/verbs/scored', display: { 'en-US': 'scored' } },
      object: {
        objectType: 'Activity',
        id: gameActivityId(GAME_ID),
        definition: {
          type: 'http://adlnet.gov/expapi/activities/assessment',
          name: { 'en-US': 'Korean Vocab Night' },
        },
      },
      result: {
        score: { raw: 7, min: 0, max: 10, scaled: 0.7 },
        duration: 'PT1200S',
      },
      timestamp: '2026-10-05T09:20:00.000Z',
      context: { registration: gameRegistration(GAME_ID) },
    });
  });

  it('scales to 0 rather than dividing by zero when there are no questions', () => {
    const statement = buildScoredStatement({
      gameId: GAME_ID,
      gameTitle: 'Empty Game',
      score: { badgeName: 'badge-red', correct: 0, total: 0 },
      playerId: PLAYER_ID,
      externalId: EXTERNAL_ID,
      startedAt: iso('2026-10-05T09:00:00.000Z'),
      endedAt: iso('2026-10-05T09:00:05.000Z'),
    });
    expect(statement.result.score.scaled).toBe(0);
  });
});

describe('buildGameStatements', () => {
  const baseInput: BuildGameStatementsInput = {
    game: {
      id: GAME_ID,
      title: 'Korean Vocab Night',
      startedAt: iso('2026-10-05T09:00:00.000Z'),
      endedAt: iso('2026-10-05T09:20:00.000Z'),
    },
    questions: [
      {
        id: QUESTION_ID,
        text: '사과 is what?',
        openedAt: iso('2026-10-05T09:14:00.000Z'),
        answerOptions: [
          { slotLabel: 'A', text: 'Banana', isCorrect: false },
          { slotLabel: 'B', text: 'Apple', isCorrect: true },
        ],
      },
    ],
    guesses: [
      {
        id: GUESS_ID,
        questionId: QUESTION_ID,
        badgeName: 'badge-red',
        stationName: 'station-1',
        slotLabel: 'B',
        createdAt: iso('2026-10-05T09:14:03.000Z'),
      },
    ],
    scores: [{ badgeName: 'badge-red', correct: 1, total: 1 }],
    playerBindings: [
      {
        badgeName: 'badge-red',
        playerId: PLAYER_ID,
        assignedAt: iso('2026-10-05T08:55:00.000Z'),
        unassignedAt: null,
      },
    ],
    players: [{ id: PLAYER_ID, externalId: EXTERNAL_ID }],
  };

  it('builds one answered statement per guess, then one scored statement per score row', () => {
    const statements = buildGameStatements(baseInput);
    expect(statements.map((s) => s.verb.id)).toEqual([
      'http://adlnet.gov/expapi/verbs/answered',
      'http://adlnet.gov/expapi/verbs/scored',
    ]);
    expect(statements[0].actor.account.name).toBe(EXTERNAL_ID);
    expect(statements[1].actor.account.name).toBe(EXTERNAL_ID);
  });

  it('is idempotent: building the same input twice gives byte-identical statements', () => {
    expect(buildGameStatements(baseInput)).toEqual(buildGameStatements(baseInput));
  });

  it('attributes a guess to whoever held the badge at the time it was made, across a swap', () => {
    const playerTwoId = '6650c00000000000000000c1';
    const externalIdTwo = 'aaaaaaaa-5b8d-4e6a-9c0f-1d2e3f4a5b6c';
    const input: BuildGameStatementsInput = {
      ...baseInput,
      guesses: [
        { ...baseInput.guesses[0], createdAt: iso('2026-10-05T09:05:00.000Z') },
      ],
      playerBindings: [
        {
          badgeName: 'badge-red',
          playerId: PLAYER_ID,
          assignedAt: iso('2026-10-05T08:55:00.000Z'),
          unassignedAt: iso('2026-10-05T09:10:00.000Z'),
        },
        {
          badgeName: 'badge-red',
          playerId: playerTwoId,
          assignedAt: iso('2026-10-05T09:10:00.000Z'),
          unassignedAt: null,
        },
      ],
      players: [
        { id: PLAYER_ID, externalId: EXTERNAL_ID },
        { id: playerTwoId, externalId: externalIdTwo },
      ],
    };

    const [answered, scored] = buildGameStatements(input);
    // Guess made at 09:05, before the swap at 09:10 — belongs to player one.
    expect(answered.actor.account.name).toBe(EXTERNAL_ID);
    // Score aggregates the whole game and is attributed as of game end — player two.
    expect(scored.actor.account.name).toBe(externalIdTwo);
  });

  it('throws UnattributedBadgeError for a guess whose badge has no covering binding', () => {
    const input: BuildGameStatementsInput = { ...baseInput, playerBindings: [] };
    expect(() => buildGameStatements(input)).toThrow(UnattributedBadgeError);
  });

  it('throws UnattributedBadgeError for a score row whose badge guessed but has no covering binding', () => {
    // The guess at 09:14 is covered; the player was unassigned before the 09:20 end.
    const input: BuildGameStatementsInput = {
      ...baseInput,
      playerBindings: [
        { ...baseInput.playerBindings[0], unassignedAt: iso('2026-10-05T09:18:00.000Z') },
      ],
    };
    expect(() => buildGameStatements(input)).toThrow(UnattributedBadgeError);
  });

  it('skips the score of a badge that never guessed and has no player', () => {
    // e.g. a station badge that was bound but didn't join.
    const input: BuildGameStatementsInput = {
      ...baseInput,
      scores: [...baseInput.scores, { badgeName: 'badge-blue', correct: 0, total: 1 }],
    };
    const statements = buildGameStatements(input);
    expect(statements.map((s) => s.verb.id)).toEqual([
      'http://adlnet.gov/expapi/verbs/answered',
      'http://adlnet.gov/expapi/verbs/scored',
    ]);
    expect(statements.every((s) => s.actor.account.name === EXTERNAL_ID)).toBe(true);
  });

  it('still scores a badge that never guessed when it has a player', () => {
    const otherPlayerId = '6650c00000000000000000c2';
    const input: BuildGameStatementsInput = {
      ...baseInput,
      scores: [...baseInput.scores, { badgeName: 'badge-blue', correct: 0, total: 1 }],
      playerBindings: [
        ...baseInput.playerBindings,
        { badgeName: 'badge-blue', playerId: otherPlayerId, assignedAt: iso('2026-10-05T08:55:00.000Z') },
      ],
      players: [...baseInput.players, { id: otherPlayerId, externalId: 'bbbbbbbb-5b8d-4e6a-9c0f-1d2e3f4a5b6c' }],
    };
    expect(buildGameStatements(input)).toHaveLength(3);
  });
});

describe('Leitner learning tags (leitner-method.md → Statement changes; learning-objects.md → A1–A3)', () => {
  const learning = {
    learningObjectId: 'ko/expression/보여 주다/to-show',
    book: 'korean-language-book',
    sourceRef: 'ch27/vocabulary/5',
    aspect: 'writing',
    target: '보여 주다',
    native: 'to show',
  };
  const LO_IRI = `${XAPI_BASE_IRI}/lo/ko/expression/%EB%B3%B4%EC%97%AC%20%EC%A3%BC%EB%8B%A4/to-show`;
  const provenance = [
    {
      id: `${XAPI_BASE_IRI}/content/korean-language-book/ch27`,
      definition: { type: `${XAPI_BASE_IRI}/activity-types/chapter` },
    },
    {
      id: `${XAPI_BASE_IRI}/content/korean-language-book`,
      definition: { type: `${XAPI_BASE_IRI}/activity-types/book` },
    },
  ];
  const question = {
    id: QUESTION_ID,
    text: 'to show',
    openedAt: iso('2026-10-05T09:14:00.000Z'),
    answerOptions: [
      { slotLabel: 'A', text: '보여 주다', isCorrect: true },
      { slotLabel: 'B', text: '보여 추다', isCorrect: false },
    ],
  };
  const guess = {
    id: GUESS_ID,
    questionId: QUESTION_ID,
    badgeName: 'badge-red',
    stationName: 'station-1',
    slotLabel: 'A',
    createdAt: iso('2026-10-05T09:14:03.000Z'),
  };
  const build = (q: object, gameKind?: 'class' | 'leitner-solo') =>
    buildAnsweredStatement({ gameId: GAME_ID, guess, question: q as typeof question, externalId: EXTERNAL_ID, gameKind });
  const buildGame = (
    q: object,
    kind: 'class' | 'leitner-solo' = 'leitner-solo',
    guesses: (typeof guess)[] = [guess],
  ) =>
    buildGameStatements({
      game: {
        id: GAME_ID,
        title: 'Ch. 27 review',
        kind,
        startedAt: iso('2026-10-05T09:00:00.000Z'),
        endedAt: iso('2026-10-05T09:20:00.000Z'),
      },
      questions: [q as typeof question],
      guesses,
      scores: [{ badgeName: 'badge-red', correct: 1, total: 1 }],
      playerBindings: [
        { badgeName: 'badge-red', playerId: PLAYER_ID, assignedAt: iso('2026-10-05T08:55:00.000Z'), unassignedAt: null },
      ],
      players: [{ id: PLAYER_ID, externalId: EXTERNAL_ID }],
    });

  describe('answered', () => {
    it('groups by the language-scoped learning object, typed by kind, then chapter and book', () => {
      const statement = build({ ...question, learning }, 'leitner-solo');
      expect(statement.context.contextActivities).toEqual({
        parent: [{ id: gameActivityId(GAME_ID) }],
        grouping: [
          {
            id: LO_IRI,
            definition: {
              type: `${XAPI_BASE_IRI}/activity-types/expression`,
              name: { ko: '보여 주다', 'en-US': 'to show' },
            },
          },
          ...provenance,
        ],
      });
    });

    it('types a single word as a lexeme sense', () => {
      const statement = build({ ...question, learning: { ...learning, learningObjectId: 'ko/lexeme/시험/test' } });
      expect(statement.context.contextActivities.grouping?.[0]).toMatchObject({
        id: `${XAPI_BASE_IRI}/lo/ko/lexeme/%EC%8B%9C%ED%97%98/test`,
        definition: { type: `${XAPI_BASE_IRI}/activity-types/lexeme-sense` },
      });
    });

    it('adds a book-qualified source-ref, aspect and game-kind after the existing extensions', () => {
      expect(build({ ...question, learning }, 'leitner-solo').context.extensions).toEqual({
        [`${XAPI_BASE_IRI}/ext/game-id`]: GAME_ID,
        [`${XAPI_BASE_IRI}/ext/station-name`]: 'station-1',
        [`${XAPI_BASE_IRI}/ext/badge-name`]: 'badge-red',
        [`${XAPI_BASE_IRI}/ext/source-ref`]: 'korean-language-book/ch27/vocabulary/5',
        [`${XAPI_BASE_IRI}/ext/aspect`]: 'writing',
        [`${XAPI_BASE_IRI}/ext/game-kind`]: 'leitner-solo',
      });
    });

    it('defaults game-kind to class', () => {
      expect(build({ ...question, learning }).context.extensions[`${XAPI_BASE_IRI}/ext/game-kind`]).toBe('class');
    });

    it('leaves untagged questions byte-for-byte unchanged, whatever the game kind (no 409 on re-export)', () => {
      const untagged = build(question);
      expect(untagged.context.contextActivities).not.toHaveProperty('grouping');
      expect(JSON.stringify(build({ ...question, learning: null }, 'leitner-solo'))).toBe(JSON.stringify(untagged));
      expect(JSON.stringify(build({ ...question, learning: undefined }))).toBe(JSON.stringify(untagged));
    });

    it('throws rather than emit a statement from a malformed stored tag', () => {
      expect(() => build({ ...question, learning: { ...learning, sourceRef: 'nope' } })).toThrow(/Malformed learning tag/);
    });
  });

  describe('assessed (A2)', () => {
    it('follows each tagged answered statement, before the scored statements', () => {
      expect(buildGame({ ...question, learning }).map((s) => s.verb.id)).toEqual([
        'http://adlnet.gov/expapi/verbs/answered',
        `${XAPI_BASE_IRI}/verbs/assessed`,
        'http://adlnet.gov/expapi/verbs/scored',
      ]);
    });

    it('is about the learning object, pointing back at the answer it was scored from', () => {
      const [answered, assessed] = buildGame({ ...question, learning });
      expect(assessed).toEqual({
        id: assessedStatementId(GAME_ID, GUESS_ID, LO_IRI, 'writing', 'choice-whole@1'),
        actor: answered.actor,
        verb: { id: `${XAPI_BASE_IRI}/verbs/assessed`, display: { 'en-US': 'was assessed on' } },
        object: {
          objectType: 'Activity',
          id: LO_IRI,
          definition: {
            type: `${XAPI_BASE_IRI}/activity-types/expression`,
            name: { ko: '보여 주다', 'en-US': 'to show' },
          },
        },
        result: { success: true },
        timestamp: '2026-10-05T09:14:03.000Z',
        context: {
          registration: gameRegistration(GAME_ID),
          statement: { objectType: 'StatementRef', id: answeredStatementId(GAME_ID, GUESS_ID) },
          contextActivities: { parent: [{ id: questionActivityId(GAME_ID, QUESTION_ID) }], grouping: provenance },
          extensions: {
            [`${XAPI_BASE_IRI}/ext/game-id`]: GAME_ID,
            [`${XAPI_BASE_IRI}/ext/aspect`]: 'writing',
            [`${XAPI_BASE_IRI}/ext/role`]: 'whole',
            [`${XAPI_BASE_IRI}/ext/strength`]: 'direct',
            [`${XAPI_BASE_IRI}/ext/source-ref`]: 'korean-language-book/ch27/vocabulary/5',
            [`${XAPI_BASE_IRI}/ext/game-kind`]: 'leitner-solo',
            [`${XAPI_BASE_IRI}/ext/scorer`]: 'choice-whole@1',
          },
        },
      });
    });

    it('records a wrong answer as an unsuccessful observation', () => {
      const [, assessed] = buildGame({ ...question, learning }, 'leitner-solo', [{ ...guess, slotLabel: 'B' }]);
      expect(assessed.result).toEqual({ success: false });
    });

    it('is emitted for tagged class-game questions too (the fold decides what counts)', () => {
      const statements = buildGame({ ...question, learning }, 'class');
      expect(statements[1].verb.id).toBe(`${XAPI_BASE_IRI}/verbs/assessed`);
    });

    it('is not emitted for untagged questions', () => {
      expect(buildGame(question).map((s) => s.verb.id)).toEqual([
        'http://adlnet.gov/expapi/verbs/answered',
        'http://adlnet.gov/expapi/verbs/scored',
      ]);
    });

    it('gets a different id for another scorer version, so re-scoring never collides', () => {
      expect(assessedStatementId(GAME_ID, GUESS_ID, LO_IRI, 'writing', 'choice-whole@1')).not.toBe(
        assessedStatementId(GAME_ID, GUESS_ID, LO_IRI, 'writing', 'choice-whole@2'),
      );
    });
  });

  it('is read back by the Leitner fold as the right track (builder ↔ fold contract)', () => {
    // Round-trip through JSON, as the LRS would store and return it.
    const stored = JSON.parse(JSON.stringify(buildGame({ ...question, learning }))) as unknown[];

    const observations = observationsFromStatements(stored, 'ko');
    expect(observations).toEqual([
      {
        statementId: assessedStatementId(GAME_ID, GUESS_ID, LO_IRI, 'writing', 'choice-whole@1'),
        learningObjectId: 'ko/expression/보여 주다/to-show',
        aspect: 'writing',
        sourceRef: 'korean-language-book/ch27/vocabulary/5',
        success: true,
        timestamp: '2026-10-05T09:14:03.000Z',
      },
    ]);
    expect(foldTracks(observations)[0]).toMatchObject({
      level: 1,
      status: 'active',
      sources: ['korean-language-book/ch27/vocabulary/5'],
    });
  });

  it('is ignored by the fold when it comes from a class game (v1)', () => {
    const stored = JSON.parse(JSON.stringify(buildGame({ ...question, learning }, 'class'))) as unknown[];
    expect(observationsFromStatements(stored, 'ko')).toEqual([]);
  });
});

/** Wrong tries in a keep-trying round (docs/real-time-game/only-one-correct-answer-option.md, D8). */
describe('buildGameStatements — wrong tries', () => {
  const ATTEMPT_1 = '6650d00000000000000000d1';
  const ATTEMPT_2 = '6650d00000000000000000d2';
  const learning = {
    learningObjectId: 'ko/expression/보여 주다/to-show',
    book: 'korean-language-book',
    sourceRef: 'ch27/vocabulary/5',
    aspect: 'writing',
    target: '보여 주다',
    native: 'to show',
  };
  const question = {
    id: QUESTION_ID,
    text: 'to show',
    openedAt: iso('2026-10-05T09:14:00.000Z'),
    answerOptions: [
      { slotLabel: 'A', text: '보여 주다', isCorrect: true },
      { slotLabel: 'B', text: '보여 추다', isCorrect: false },
      { slotLabel: 'C', text: '보아 주다', isCorrect: false },
    ],
    learning,
  };
  const scan = (id: string, slotLabel: string, at: string) => ({
    id,
    questionId: QUESTION_ID,
    badgeName: 'badge-red',
    stationName: 'station-1',
    slotLabel,
    createdAt: iso(at),
  });
  const guess = scan(GUESS_ID, 'A', '2026-10-05T09:14:09.000Z');
  const tries = [scan(ATTEMPT_2, 'C', '2026-10-05T09:14:06.000Z'), scan(ATTEMPT_1, 'B', '2026-10-05T09:14:03.000Z')];
  const build = (attempts = tries, guesses = [guess]) =>
    buildGameStatements({
      game: {
        id: GAME_ID,
        title: 'Story quiz',
        kind: 'class',
        startedAt: iso('2026-10-05T09:00:00.000Z'),
        endedAt: iso('2026-10-05T09:20:00.000Z'),
      },
      questions: [question],
      guesses,
      attempts,
      scores: [{ badgeName: 'badge-red', correct: 1, total: 1 }],
      playerBindings: [
        { badgeName: 'badge-red', playerId: PLAYER_ID, assignedAt: iso('2026-10-05T08:55:00.000Z'), unassignedAt: null },
      ],
      players: [{ id: PLAYER_ID, externalId: EXTERNAL_ID }],
    });
  const answered = (statements: ReturnType<typeof build>) =>
    statements.filter((s) => s.verb.id === 'http://adlnet.gov/expapi/verbs/answered') as Array<
      Extract<ReturnType<typeof build>[number], { result: { response: string } }>
    >;

  it('sends one unsuccessful answered statement per try, in order, numbered, before the answer', () => {
    const rows = answered(build());
    expect(rows.map((s) => [s.id, s.result.response, s.result.success, s.context.extensions[`${XAPI_BASE_IRI}/ext/attempt`]])).toEqual([
      [answeredAttemptStatementId(GAME_ID, ATTEMPT_1), 'B', false, 1],
      [answeredAttemptStatementId(GAME_ID, ATTEMPT_2), 'C', false, 2],
      [answeredStatementId(GAME_ID, GUESS_ID), 'A', true, 3],
    ]);
  });

  it('gives a try an id that can never clash with a guess id', () => {
    expect(answeredAttemptStatementId(GAME_ID, GUESS_ID)).not.toBe(answeredStatementId(GAME_ID, GUESS_ID));
  });

  it('assesses the round once, from the first scan: tries then a right answer is one failure', () => {
    const assessed = build().filter((s) => s.verb.id === `${XAPI_BASE_IRI}/verbs/assessed`);
    expect(assessed).toHaveLength(1);
    expect(assessed[0]).toMatchObject({
      result: { success: false },
      context: { statement: { objectType: 'StatementRef', id: answeredAttemptStatementId(GAME_ID, ATTEMPT_1) } },
    });
  });

  it('leaves rounds without tries as they were: no attempt number', () => {
    const [only] = answered(build([]));
    expect(only.id).toBe(answeredStatementId(GAME_ID, GUESS_ID));
    expect(only.context.extensions).not.toHaveProperty(`${XAPI_BASE_IRI}/ext/attempt`);
  });

  it('sends the tries of a badge that never found the answer', () => {
    expect(answered(build(tries, [])).map((s) => s.result.success)).toEqual([false, false]);
  });

  it('is idempotent with tries', () => {
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
  });
});
