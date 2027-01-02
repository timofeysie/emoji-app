import {
  Connection,
  HydratedDocument,
  InferSchemaType,
  Model,
  Schema,
  Types,
} from 'mongoose';
import { vocabularyKindValues } from '../learning/learning-object';
import {
  assignmentReasonValues,
  badgeStatusValues,
  bookVisibilityValues,
  contentDraftStatusValues,
  contentDraftTypeValues,
  contentSourceFormatValues,
  faultResolutionValues,
  hardwareFaultKindValues,
  gameKindValues,
  gameOriginKindValues,
  gameNfcCardGroupAssignmentStatusValues,
  gameStateValues,
  leitnerPickReasonValues,
  leitnerScopeValues,
  nfcCardGroupStatusValues,
  nfcCardStatusValues,
  participantRoleValues,
  participantStatusValues,
  pauseReasonValues,
  playModeValues,
  playerBindingReasonValues,
  questionModeValues,
  questionStateValues,
  REVEAL_SECONDS,
  slotLabelValues,
} from './domain-types';

const objectId = Schema.Types.ObjectId;

const userSchema = new Schema(
  {
    displayName: { type: String, required: true, trim: true },
    authProviderId: { type: String, required: true, immutable: true },
    /**
     * The player this user practises as in YALLA (security.md D14); its
     * `externalId` is their LRS actor. The player still never logs in.
     */
    playerId: { type: objectId, ref: 'Player', default: null },
    preferences: {
      /** YALLA input per aspect (docs/yalla/implementation-plan.md §6); unset = defaults. */
      yallaFormat: {
        type: {
          reading: { type: String, enum: ['onscreen-choice', 'keyboard'], required: true },
          writing: { type: String, enum: ['onscreen-choice', 'keyboard'], required: true },
        },
        default: null,
        _id: false,
      },
    },
  },
  { timestamps: true, collection: 'users' },
);
userSchema.index({ authProviderId: 1 }, { unique: true });
// One user per player, so two logins never write one learner's evidence.
userSchema.index(
  { playerId: 1 },
  { unique: true, partialFilterExpression: { playerId: { $type: 'objectId' } }, name: 'uniq_user_per_player' },
);

const badgeSchema = new Schema(
  {
    externalBadgeId: { type: String, required: true, immutable: true },
    label: { type: String, required: true, trim: true },
    status: { type: String, required: true, enum: badgeStatusValues, default: 'active' },
  },
  { timestamps: true, collection: 'badges' },
);
badgeSchema.index({ externalBadgeId: 1 }, { unique: true });

/** The plan a solo Leitner game was made from (docs/xAPI/leitner-method.md, Step 3). */
const leitnerPlanSchema = new Schema(
  {
    playerId: { type: objectId, ref: 'Player', required: true },
    book: { type: String, required: true },
    chapter: { type: String, required: true },
    scope: { type: String, required: true, enum: leitnerScopeValues },
    aspects: { type: [String], required: true },
    seed: { type: Number, required: true },
    plannedAt: { type: Date, required: true },
    picks: [
      new Schema(
        {
          learningObjectId: { type: String, required: true },
          aspect: { type: String, required: true },
          sourceRef: { type: String, required: true },
          reason: { type: String, required: true, enum: leitnerPickReasonValues },
        },
        { _id: false },
      ),
    ],
  },
  { _id: false },
);

/**
 * Where a game came from when it wasn't made by hand: an accepted content
 * draft (docs/hashbrown/creating-games-with-hashbrown.md → Server).
 */
const gameOriginSchema = new Schema(
  {
    kind: { type: String, required: true, enum: gameOriginKindValues },
    contentSourceId: { type: objectId, ref: 'ContentSource', default: null },
    draftId: { type: objectId, ref: 'ContentDraft', required: true },
    /** Duplicate or remix of another game. Credited by title only (G12). */
    remixedFromGameId: { type: objectId, ref: 'Game', default: null },
  },
  { _id: false },
);

/** One hardware fault kept on a paused game, so the referee still sees it after the badge recovers. */
const pauseFaultSchema = new Schema(
  {
    kind: { type: String, required: true, enum: hardwareFaultKindValues },
    stationName: { type: String, required: true },
    badgeName: { type: String, required: true },
    detail: { type: String },
    detectedAt: { type: Date, required: true },
    recoveredAt: { type: Date, default: null },
    resolvedBy: { type: String, enum: faultResolutionValues },
    /** With `resolvedBy: 'swap'`: the spare badge the player moved to. */
    swappedTo: { type: String },
  },
  { _id: false },
);

/** Why a game is paused (hardware-failures.md 4.3). Cleared when it leaves `paused`. */
const gamePauseSchema = new Schema(
  {
    reason: { type: String, required: true, enum: pauseReasonValues },
    at: { type: Date, required: true },
    faults: { type: [pauseFaultSchema], default: [] },
  },
  { _id: false },
);

const gameSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    state: { type: String, required: true, enum: gameStateValues, default: 'draft' },
    /** Missing on games made before this field: read as `class`. */
    kind: { type: String, enum: gameKindValues, default: 'class', immutable: true },
    leitner: { type: leitnerPlanSchema, default: undefined, immutable: true },
    /** Rounds open by themselves (Improvement 3, R1). Missing: off. Leitner games always do. */
    autoAdvance: { type: Boolean },
    /** The answer reveal before the next round opens by itself (R9). Missing: `REVEAL_SECONDS.default`. */
    revealSeconds: { type: Number, min: REVEAL_SECONDS.min, max: REVEAL_SECONDS.max },
    /**
     * The first correct scan wins the round and ends it
     * (docs/real-time-game/only-one-correct-answer-option.md, D1). New games
     * get `true`; missing (games made before it) reads as off.
     */
    onlyOneCorrect: { type: Boolean },
    /** A wrong scan doesn't use up the badge's answer (D2). Missing: off. */
    keepTrying: { type: Boolean },
    /** Missing: made by hand. */
    origin: { type: gameOriginSchema, default: undefined, immutable: true },
    createdByUserId: { type: objectId, ref: 'User', required: true, immutable: true },
    startedAt: { type: Date },
    endedAt: { type: Date },
    /** Last failed xAPI export (Leitner games: kept as pending export until it succeeds). */
    exportError: { type: String },
    exportAttemptedAt: { type: Date },
    /** Set while `paused`; missing on games paused before hardware alerts (read as a referee pause). */
    pause: { type: gamePauseSchema, default: null },
  },
  { timestamps: true, collection: 'games' },
);
gameSchema.index({ state: 1, createdAt: -1 });
gameSchema.index({ 'leitner.playerId': 1 }, { partialFilterExpression: { kind: 'leitner-solo' } });

const gameParticipantSchema = new Schema(
  {
    gameId: { type: objectId, ref: 'Game', required: true, immutable: true },
    userId: { type: objectId, ref: 'User', required: true, immutable: true },
    role: { type: String, required: true, enum: participantRoleValues },
    playMode: { type: String, enum: playModeValues },
    joinedAt: { type: Date, required: true, default: () => new Date(), immutable: true },
    leftAt: { type: Date },
    status: { type: String, required: true, enum: participantStatusValues, default: 'active' },
  },
  { collection: 'gameParticipants' },
);
gameParticipantSchema.index({ gameId: 1, userId: 1 }, { unique: true });
gameParticipantSchema.index({ gameId: 1, role: 1, status: 1 });

const playerBadgeAssignmentSchema = new Schema(
  {
    gameId: { type: objectId, ref: 'Game', required: true, immutable: true },
    userId: { type: objectId, ref: 'User', required: true, immutable: true },
    badgeId: { type: objectId, ref: 'Badge', required: true, immutable: true },
    assignedAt: { type: Date, required: true, default: () => new Date(), immutable: true },
    unassignedAt: { type: Date, default: null },
    reason: { type: String, required: true, enum: assignmentReasonValues },
  },
  { collection: 'playerBadgeAssignments' },
);
playerBadgeAssignmentSchema.index({ gameId: 1, userId: 1, assignedAt: -1 });
playerBadgeAssignmentSchema.index(
  { gameId: 1, userId: 1 },
  {
    unique: true,
    partialFilterExpression: { unassignedAt: null },
    name: 'uniq_active_assignment_per_player',
  },
);
playerBadgeAssignmentSchema.index(
  { gameId: 1, badgeId: 1 },
  {
    unique: true,
    partialFilterExpression: { unassignedAt: null },
    name: 'uniq_active_assignment_per_badge',
  },
);

/**
 * A person the referee plays with (security.md D4). Never logs in; no email.
 * `externalId` is the only identifier that leaves our database (xAPI actor, D3).
 */
const playerSchema = new Schema(
  {
    /** First name, nickname or badge name the referee recognises; no surnames. */
    firstName: { type: String, required: true, trim: true },
    /** Random UUID v4; never the Mongo `_id`. */
    externalId: { type: String, required: true, immutable: true },
    /**
     * Badge the player was last bound to, in any game. Kept here because a
     * Leitner game's bindings are deleted with it; it presets the next one.
     */
    lastBadgeName: { type: String, default: null },
  },
  { timestamps: true, collection: 'players' },
);
playerSchema.index({ externalId: 1 }, { unique: true });

/**
 * Referee-made binding of a badge (the game's player key, `Guess.pairName`) to
 * a `Player` (security.md D2). Time-ranged: changes end the old row and add a
 * new one, so a guess belongs to whoever held the badge when it was made.
 */
const playerBindingSchema = new Schema(
  {
    gameId: { type: objectId, ref: 'Game', required: true, immutable: true },
    badgeName: { type: String, required: true, immutable: true },
    playerId: { type: objectId, ref: 'Player', required: true, immutable: true },
    assignedAt: { type: Date, required: true, default: () => new Date(), immutable: true },
    unassignedAt: { type: Date, default: null },
    reason: { type: String, required: true, enum: playerBindingReasonValues },
  },
  { collection: 'playerBindings' },
);
playerBindingSchema.index({ gameId: 1, badgeName: 1, assignedAt: 1 });
playerBindingSchema.index(
  { gameId: 1, badgeName: 1 },
  {
    unique: true,
    partialFilterExpression: { unassignedAt: null },
    name: 'uniq_active_binding_per_badge',
  },
);
playerBindingSchema.index(
  { gameId: 1, playerId: 1 },
  {
    unique: true,
    partialFilterExpression: { unassignedAt: null },
    name: 'uniq_active_binding_per_player',
  },
);

/**
 * What a question tests, for Leitner tracking and xAPI `grouping`
 * (docs/xAPI/leitner-method.md → Statement changes). All or nothing: an
 * untagged question exports exactly as before.
 */
const questionLearningSchema = new Schema(
  {
    /** Language-scoped: `ko/lexeme/시험/test`. */
    learningObjectId: { type: String, required: true },
    /** The book it was taught from: `korean-language-book`. */
    book: { type: String, required: true },
    /** Where in that book: `ch27/vocabulary/1`. */
    sourceRef: { type: String, required: true },
    /** `reading`, `writing`, … */
    aspect: { type: String, required: true },
    /** Korean, e.g. `시험`. */
    target: { type: String, required: true },
    /** English as the source gives it, e.g. `test, exam`. */
    native: { type: String, required: true },
  },
  { _id: false },
);

const questionWonBySchema = new Schema(
  {
    pairName: { type: String, required: true },
    guessId: { type: objectId, ref: 'Guess', required: true },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const questionSchema = new Schema(
  {
    gameId: { type: objectId, ref: 'Game', required: true, immutable: true },
    text: { type: String, required: true },
    sequence: { type: Number, required: true, immutable: true },
    mode: { type: String, required: true, enum: questionModeValues },
    state: { type: String, required: true, enum: questionStateValues, default: 'draft' },
    openedAt: { type: Date },
    closedAt: { type: Date },
    learning: { type: questionLearningSchema, default: undefined, immutable: true },
    /** The badge whose correct scan won this round (`onlyOneCorrect`, D3). Cleared on Play Again. */
    wonBy: { type: questionWonBySchema, default: undefined },
    createdByUserId: { type: objectId, ref: 'User', required: true, immutable: true },
  },
  { timestamps: true, collection: 'questions' },
);
questionSchema.index({ gameId: 1, sequence: 1 }, { unique: true });
questionSchema.index({ gameId: 1, state: 1, sequence: 1 });

const answerOptionSchema = new Schema(
  {
    questionId: { type: objectId, ref: 'Question', required: true, immutable: true },
    text: { type: String, required: true },
    sequence: { type: Number, required: true, immutable: true },
    slotLabel: { type: String, required: true, enum: slotLabelValues, immutable: true },
    isCorrect: { type: Boolean, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'answerOptions' },
);
answerOptionSchema.index({ questionId: 1, sequence: 1 }, { unique: true });
answerOptionSchema.index({ questionId: 1, slotLabel: 1 }, { unique: true });

const nfcCardGroupSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String },
    status: { type: String, required: true, enum: nfcCardGroupStatusValues, default: 'active' },
  },
  { timestamps: true, collection: 'nfcCardGroups' },
);

const nfcCardSchema = new Schema(
  {
    cardUid: { type: String, required: true, immutable: true },
    groupId: { type: objectId, ref: 'NfcCardGroup', required: true, immutable: true },
    slotLabel: { type: String, required: true, enum: slotLabelValues },
    displayName: { type: String, required: true, trim: true },
    status: { type: String, required: true, enum: nfcCardStatusValues, default: 'active' },
  },
  { timestamps: true, collection: 'nfcCards' },
);
nfcCardSchema.index({ cardUid: 1 }, { unique: true });
nfcCardSchema.index({ groupId: 1, slotLabel: 1 }, { unique: true });
nfcCardSchema.index({ groupId: 1, status: 1 });

const gameNfcCardGroupAssignmentSchema = new Schema(
  {
    gameId: { type: objectId, ref: 'Game', required: true, immutable: true },
    groupId: { type: objectId, ref: 'NfcCardGroup', required: true, immutable: true },
    assignedAt: { type: Date, required: true, default: () => new Date(), immutable: true },
    assignedByUserId: { type: objectId, ref: 'User', required: true, immutable: true },
    status: {
      type: String,
      required: true,
      enum: gameNfcCardGroupAssignmentStatusValues,
      default: 'active',
    },
    unassignedAt: { type: Date },
    reason: { type: String },
  },
  { collection: 'gameNfcCardGroupAssignments' },
);
gameNfcCardGroupAssignmentSchema.index({ gameId: 1, status: 1, assignedAt: -1 });
gameNfcCardGroupAssignmentSchema.index(
  { gameId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'active' },
    name: 'uniq_active_nfc_group_per_game',
  },
);

const guessSchema = new Schema(
  {
    gameId: { type: objectId, ref: 'Game', required: true, immutable: true },
    questionId: { type: objectId, ref: 'Question', required: true, immutable: true },
    answerOptionId: { type: objectId, ref: 'AnswerOption', required: true, immutable: true },
    guesserUserId: { type: objectId, ref: 'User', immutable: true },
    /** Player key: the badge name (Mode 1: the pair name). */
    pairName: { type: String },
    /** Controller station that relayed the guess; absent on Mode 1 / legacy rows. */
    stationName: { type: String },
    badgeId: { type: objectId, ref: 'Badge' },
    badgeName: { type: String },
    cardUid: { type: String },
    slotLabel: { type: String, enum: slotLabelValues },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'guesses' },
);
// Partial unique index: only enforce uniqueness when guesserUserId is present
guessSchema.index(
  { questionId: 1, guesserUserId: 1 },
  { unique: true, partialFilterExpression: { guesserUserId: { $exists: true } }, name: 'uniq_guess_per_user' },
);
// Separate index for pair-based guesses
guessSchema.index(
  { questionId: 1, pairName: 1 },
  { unique: true, partialFilterExpression: { pairName: { $exists: true } }, name: 'uniq_guess_per_pair' },
);
guessSchema.index({ gameId: 1, questionId: 1, createdAt: -1 });
guessSchema.index({ questionId: 1, createdAt: -1 });

/**
 * A wrong scan in a `keepTrying` game (docs/real-time-game/only-one-correct-answer-option.md, D2).
 * Append-only: a badge can have many per round. `Guess` stays the badge's one
 * answer, so results, scores and charts read it unchanged.
 */
const guessAttemptSchema = new Schema(
  {
    gameId: { type: objectId, ref: 'Game', required: true, immutable: true },
    questionId: { type: objectId, ref: 'Question', required: true, immutable: true },
    /** Player key: the badge name (Mode 1: the pair name). */
    pairName: { type: String, required: true, immutable: true },
    stationName: { type: String, immutable: true },
    badgeName: { type: String, immutable: true },
    cardUid: { type: String, immutable: true },
    slotLabel: { type: String, enum: slotLabelValues, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'guessAttempts' },
);
guessAttemptSchema.index({ gameId: 1, questionId: 1, pairName: 1, createdAt: 1 });

const pairBindingSchema = new Schema(
  {
    /** Player key: the badge name (Mode 1: the pair name). */
    pairName: { type: String, required: true },
    /** Controller station that owns this badge; absent on legacy rows (= pairName). */
    stationName: { type: String },
    gameId: { type: objectId, ref: 'Game', default: null },
    controllerId: { type: String },
    joined: { type: Boolean, required: true, default: false },
    readyForNextQuestion: { type: Boolean, default: null },
    /**
     * Badges this one took over in this game by a badge swap (hardware-failures.md 4.6),
     * oldest first: their guesses count as this badge's, so the player's score carries on.
     */
    replacesBadgeNames: { type: [String], default: undefined },
    updatedAt: { type: Date, default: () => new Date() },
  },
  { collection: 'pairBindings' },
);
pairBindingSchema.index({ pairName: 1 }, { unique: true });
pairBindingSchema.index({ gameId: 1 });
pairBindingSchema.index({ gameId: 1, stationName: 1 });

const languagePairSchema = new Schema(
  {
    /** The language being learned, e.g. `ko`. */
    target: { type: String, required: true },
    /** The learner's language, e.g. `en`. */
    native: { type: String, required: true },
  },
  { _id: false },
);

/**
 * Text a user pasted for the AI to draft from (G13). Never edited: a changed
 * paste is a new source. Others can read it once a draft using it is shared
 * or a game made from it is accepted (G12, G14).
 */
const contentSourceSchema = new Schema(
  {
    ownerUserId: { type: objectId, ref: 'User', required: true, immutable: true },
    format: { type: String, required: true, enum: contentSourceFormatValues, immutable: true },
    language: { type: languagePairSchema, required: true, immutable: true },
    title: { type: String, default: '', trim: true },
    raw: { type: String, required: true, immutable: true },
    /** SHA-256 of `raw`, so pasting the same text again reuses the source. */
    checksum: { type: String, required: true, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'contentSources' },
);
contentSourceSchema.index({ ownerUserId: 1, checksum: 1 }, { unique: true });

const draftProblemSchema = new Schema(
  {
    path: { type: String, required: true },
    message: { type: String, required: true },
  },
  { _id: false },
);

/** A chapter of a book: `{ book: 'rabbit-stories-3f9a', chapter: '1' }`. */
const chapterRefSchema = new Schema(
  {
    book: { type: String, required: true },
    chapter: { type: String, required: true },
    /** The chapter's revision when it was copied or opened for editing. */
    revision: { type: Number, default: null },
  },
  { _id: false },
);

/**
 * Something the AI (or a person) is drafting, before it becomes playable
 * (G1). `payload` is validated by the server's draft schema for `type`, and
 * `problems` lists what still stops it being accepted.
 */
const contentDraftSchema = new Schema(
  {
    ownerUserId: { type: objectId, ref: 'User', required: true, immutable: true },
    type: { type: String, required: true, enum: contentDraftTypeValues, immutable: true },
    sourceId: { type: objectId, ref: 'ContentSource', default: null },
    title: { type: String, default: '', trim: true },
    payload: { type: Schema.Types.Mixed, default: null },
    settings: {
      type: new Schema(
        {
          mix: { type: String, required: true },
          questionCount: { type: Number, required: true },
          optionsPerQuestion: { type: Number, required: true },
          /** Copied onto the game at Create game (Improvement 3, R4). */
          autoAdvance: { type: Boolean, default: false },
          revealSeconds: { type: Number, default: REVEAL_SECONDS.default },
          /** Copied onto the game at Create game (only-one-correct-answer-option.md, D1–D2). */
          onlyOneCorrect: { type: Boolean, default: true },
          keepTrying: { type: Boolean, default: false },
        },
        { _id: false },
      ),
      required: true,
    },
    problems: { type: [draftProblemSchema], default: [] },
    status: { type: String, required: true, enum: contentDraftStatusValues, default: 'draft' },
    /** Listed in every signed-in user's Shared drafts (G14). */
    shared: { type: Boolean, required: true, default: false },
    lastEditedByUserId: { type: objectId, ref: 'User', required: true },
    /** Game drafts: the game made on accept. */
    resultGameId: { type: objectId, ref: 'Game', default: null },
    /** Duplicated from this game: recorded on the game made from it. */
    remixedFromGameId: { type: objectId, ref: 'Game', default: null },
    /** Chapter drafts: the chapter made (or changed) on publish. */
    resultChapter: { type: chapterRefSchema, default: null },
    /** Chapter drafts: a remix of this chapter (G12). Copied to the published chapter. */
    remixedFromChapter: { type: chapterRefSchema, default: null },
    /** Chapter drafts: changes this published chapter of the owner's, which stays frozen (G8). */
    editsChapter: { type: chapterRefSchema, default: null },
    /** Bumped by every write; a write against an older one is refused. */
    revision: { type: Number, required: true, default: 1 },
  },
  { timestamps: true, collection: 'contentDrafts' },
);
contentDraftSchema.index({ ownerUserId: 1, updatedAt: -1 });
contentDraftSchema.index({ shared: 1, updatedAt: -1 }, { partialFilterExpression: { shared: true } });

/**
 * A user's library book (docs/hashbrown/creating-games-with-hashbrown.md →
 * Feature 2). Built-in books stay in `book-catalogue.ts`. The slug is in
 * LRS IRIs, so it never changes once made (G9).
 */
const bookSchema = new Schema(
  {
    slug: { type: String, required: true, immutable: true },
    title: { type: String, required: true, trim: true },
    language: { type: languagePairSchema, required: true, immutable: true },
    ownerUserId: { type: objectId, ref: 'User', required: true, immutable: true },
    /** `open`: every signed-in user sees it (G12). `org` / `private` come with organisations. */
    visibility: { type: String, required: true, enum: bookVisibilityValues, default: 'open' },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'books' },
);
bookSchema.index({ slug: 1 }, { unique: true });

/**
 * A published chapter of a user book: `content` is `kogs.chapter.v1`,
 * `senseIds[i]` is vocabulary entry i's learning object, and `patternIds[i]`
 * the grammar-pattern entries book pattern i teaches (H4c; empty for
 * chapters published before). Vocabulary can be
 * appended and corrected, never reordered or removed (G8), because
 * `sourceRef` (`ch1/vocabulary/3`) goes to the LRS.
 */
const chapterSchema = new Schema(
  {
    bookSlug: { type: String, required: true, immutable: true },
    chapter: { type: String, required: true, immutable: true },
    content: { type: Schema.Types.Mixed, required: true },
    senseIds: { type: [String], required: true },
    patternIds: { type: [[String]], default: [] },
    sourceId: { type: objectId, ref: 'ContentSource', default: null },
    remixedFrom: { type: chapterRefSchema, default: null },
    publishedAt: { type: Date, required: true },
    publishedByUserId: { type: objectId, ref: 'User', required: true },
    revision: { type: Number, required: true, default: 1 },
    /** Hidden from listings; still readable by link, because statements point at it. */
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'chapters' },
);
chapterSchema.index({ bookSlug: 1, chapter: 1 }, { unique: true });

/**
 * Senses users added (G7): a DB layer over the committed `ko-senses.json`,
 * still language-scoped (A1). The id `language/kind/word/sense` is in LRS
 * IRIs once used, so a row is never renamed or deleted.
 */
const senseSchema = new Schema(
  {
    language: { type: String, required: true, immutable: true },
    /** `normaliseWord(target)`. */
    word: { type: String, required: true, immutable: true },
    sense: { type: String, required: true, immutable: true },
    kind: { type: String, required: true, enum: vocabularyKindValues, immutable: true },
    gloss: { type: String, required: true },
    /** Book-qualified entries that teach it: `rabbit-stories-3f9a/ch1/vocabulary/3`. */
    sources: { type: [String], default: [] },
    createdByUserId: { type: objectId, ref: 'User', required: true, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'senses' },
);
senseSchema.index({ language: 1, word: 1, sense: 1 }, { unique: true });

/**
 * Grammar patterns users added (docs/yalla/grammar-learning-objects.md, H4c):
 * a DB layer over the committed `ko-patterns.json`. The id
 * `language/grammar-pattern/form/meaning` is in LRS IRIs once used, so a row
 * is never renamed or deleted. `spellings` grows as books link to it.
 */
const patternSchema = new Schema(
  {
    language: { type: String, required: true, immutable: true },
    /** Romanised key of the headword: `a-eo-jida`. */
    form: { type: String, required: true, immutable: true },
    meaning: { type: String, required: true, immutable: true },
    headword: { type: String, required: true, immutable: true },
    gloss: { type: String, required: true },
    spellings: { type: [String], default: [] },
    /** Book-qualified book patterns that teach it: `rabbit-stories-3f9a/ch1/patterns/0`. */
    sources: { type: [String], default: [] },
    createdByUserId: { type: objectId, ref: 'User', required: true, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'patterns' },
);
patternSchema.index({ language: 1, form: 1, meaning: 1 }, { unique: true });

export type User = InferSchemaType<typeof userSchema>;
export type Badge = InferSchemaType<typeof badgeSchema>;
export type Game = InferSchemaType<typeof gameSchema>;
export type GameParticipant = InferSchemaType<typeof gameParticipantSchema>;
export type PlayerBadgeAssignment = InferSchemaType<typeof playerBadgeAssignmentSchema>;
export type Player = InferSchemaType<typeof playerSchema>;
export type PlayerBinding = InferSchemaType<typeof playerBindingSchema>;
export type Question = InferSchemaType<typeof questionSchema>;
export type AnswerOption = InferSchemaType<typeof answerOptionSchema>;
export type NfcCardGroup = InferSchemaType<typeof nfcCardGroupSchema>;
export type NfcCard = InferSchemaType<typeof nfcCardSchema>;
export type GameNfcCardGroupAssignment = InferSchemaType<typeof gameNfcCardGroupAssignmentSchema>;
export type Guess = InferSchemaType<typeof guessSchema>;
export type GuessAttempt = InferSchemaType<typeof guessAttemptSchema>;
export type PairBinding = InferSchemaType<typeof pairBindingSchema>;
export type ContentSource = InferSchemaType<typeof contentSourceSchema>;
export type ContentDraft = InferSchemaType<typeof contentDraftSchema>;
export type Book = InferSchemaType<typeof bookSchema>;
export type Chapter = InferSchemaType<typeof chapterSchema>;
export type Sense = InferSchemaType<typeof senseSchema>;
export type GrammarPatternRow = InferSchemaType<typeof patternSchema>;

export type UserDocument = HydratedDocument<User>;
export type BadgeDocument = HydratedDocument<Badge>;
export type GameDocument = HydratedDocument<Game>;
export type GameParticipantDocument = HydratedDocument<GameParticipant>;
export type PlayerBadgeAssignmentDocument = HydratedDocument<PlayerBadgeAssignment>;
export type PlayerDocument = HydratedDocument<Player>;
export type PlayerBindingDocument = HydratedDocument<PlayerBinding>;
export type QuestionDocument = HydratedDocument<Question>;
export type AnswerOptionDocument = HydratedDocument<AnswerOption>;
export type NfcCardGroupDocument = HydratedDocument<NfcCardGroup>;
export type NfcCardDocument = HydratedDocument<NfcCard>;
export type GameNfcCardGroupAssignmentDocument = HydratedDocument<GameNfcCardGroupAssignment>;
export type GuessDocument = HydratedDocument<Guess>;
export type PairBindingDocument = HydratedDocument<PairBinding>;

export type DbModels = {
  User: Model<User>;
  Badge: Model<Badge>;
  Game: Model<Game>;
  GameParticipant: Model<GameParticipant>;
  PlayerBadgeAssignment: Model<PlayerBadgeAssignment>;
  Player: Model<Player>;
  PlayerBinding: Model<PlayerBinding>;
  Question: Model<Question>;
  AnswerOption: Model<AnswerOption>;
  NfcCardGroup: Model<NfcCardGroup>;
  NfcCard: Model<NfcCard>;
  GameNfcCardGroupAssignment: Model<GameNfcCardGroupAssignment>;
  Guess: Model<Guess>;
  GuessAttempt: Model<GuessAttempt>;
  PairBinding: Model<PairBinding>;
  ContentSource: Model<ContentSource>;
  ContentDraft: Model<ContentDraft>;
  Book: Model<Book>;
  Chapter: Model<Chapter>;
  Sense: Model<Sense>;
  Pattern: Model<GrammarPatternRow>;
};

export function registerModels(connection: Connection): DbModels {
  return {
    User: connection.model('User', userSchema),
    Badge: connection.model('Badge', badgeSchema),
    Game: connection.model('Game', gameSchema),
    GameParticipant: connection.model('GameParticipant', gameParticipantSchema),
    PlayerBadgeAssignment: connection.model('PlayerBadgeAssignment', playerBadgeAssignmentSchema),
    Player: connection.model('Player', playerSchema),
    PlayerBinding: connection.model('PlayerBinding', playerBindingSchema),
    Question: connection.model('Question', questionSchema),
    AnswerOption: connection.model('AnswerOption', answerOptionSchema),
    NfcCardGroup: connection.model('NfcCardGroup', nfcCardGroupSchema),
    NfcCard: connection.model('NfcCard', nfcCardSchema),
    GameNfcCardGroupAssignment: connection.model(
      'GameNfcCardGroupAssignment',
      gameNfcCardGroupAssignmentSchema,
    ),
    Guess: connection.model('Guess', guessSchema),
    GuessAttempt: connection.model('GuessAttempt', guessAttemptSchema),
    PairBinding: connection.model('PairBinding', pairBindingSchema),
    ContentSource: connection.model('ContentSource', contentSourceSchema),
    ContentDraft: connection.model('ContentDraft', contentDraftSchema),
    Book: connection.model('Book', bookSchema),
    Chapter: connection.model('Chapter', chapterSchema),
    Sense: connection.model('Sense', senseSchema),
    Pattern: connection.model('Pattern', patternSchema),
  };
}

export function asObjectId(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}
