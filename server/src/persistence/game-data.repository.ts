import { Injectable } from '@nestjs/common';
import { ClientSession, Types } from 'mongoose';
import { MongoService } from './mongo.service';
import { FaultResolution, GameKind, GameState, HardwareFaultKind, LeitnerPickReason, PauseReason, LeitnerScope, PlayMode, QuestionMode, REVEAL_SECONDS, SlotLabel } from './domain-types';
import type { LearningTag } from '../learning/learning-object';
import { asObjectId } from './models';
import { shortCardLabel } from '../nfc-card.service';

export type CreateGameInput = {
  title: string;
  createdByUserId: string;
} & Partial<RoundSettings>;

/** A class game's round flow (docs/hashbrown/creating-games-with-hashbrown-improvements.md, Improvement 3). */
export type RoundSettings = {
  /** Rounds open by themselves. Leitner games always do (R1). */
  autoAdvance: boolean;
  /** The answer reveal before the next round opens, or the game ends (R9). */
  revealSeconds: number;
  /**
   * The first correct scan wins the round and ends it
   * (docs/real-time-game/only-one-correct-answer-option.md, D1).
   */
  onlyOneCorrect: boolean;
  /** A wrong scan doesn't use up the badge's answer: it can scan again (D2). */
  keepTrying: boolean;
};

/**
 * A stored game's settings as they apply: missing means off and the default
 * reveal; Leitner games always advance. `onlyOneCorrect` missing is off too:
 * only games made after it shipped get it (they store `true`).
 */
export function roundSettingsOf(game: {
  kind?: string | null;
  autoAdvance?: boolean | null;
  revealSeconds?: number | null;
  onlyOneCorrect?: boolean | null;
  keepTrying?: boolean | null;
}): RoundSettings {
  return {
    autoAdvance: game.kind === 'leitner-solo' || game.autoAdvance === true,
    revealSeconds: game.revealSeconds ?? REVEAL_SECONDS.default,
    onlyOneCorrect: game.onlyOneCorrect === true,
    keepTrying: game.keepTrying === true,
  };
}

/** How a game was made when not by hand (`Game.origin`). */
export type GameOrigin = {
  kind: 'ai-draft';
  contentSourceId: string | null;
  draftId: string;
  remixedFromGameId: string | null;
};

/** A class game as Duplicate copies it into a draft. */
export type GameForDraft = RoundSettings & {
  id: string;
  title: string;
  kind: GameKind;
  contentSourceId: string | null;
  questions: Array<{ text: string; options: Array<{ text: string; isCorrect: boolean }> }>;
};

/**
 * Whether the game's card group has a card for every slot its questions use
 * (docs/hashbrown/creating-games-with-hashbrown.md → Options per question).
 * `groupSlots` is null when no group is attached: nothing to check.
 */
export type CardSlotCheck = {
  groupSlots: SlotLabel[] | null;
  missing: Array<{ slotLabel: SlotLabel; questionSequences: number[] }>;
};

/** A guess for a game that isn't being played: paused, or not started or already over. */
export class GameNotActiveError extends Error {
  constructor(state: string | null) {
    super(state === 'paused' ? 'The game is paused.' : `The game is not active (${state ?? 'not found'}).`);
    this.name = 'GameNotActiveError';
  }
}

/** `A–D` for consecutive slots, else `A, C`. */
function slotRange(slots: SlotLabel[]): string {
  const codes = slots.map((slot) => slot.charCodeAt(0));
  const consecutive = codes.every((code, i) => i === 0 || code === codes[i - 1] + 1);
  return consecutive && slots.length > 2 ? `${slots[0]}–${slots[slots.length - 1]}` : slots.join(', ');
}

/** "Question 3 uses E, but this card group has A–D." — or null when nothing is missing. */
export function cardSlotProblem(check: CardSlotCheck): string | null {
  if (!check.groupSlots || check.missing.length === 0) return null;
  const uses = check.missing
    .map(({ slotLabel, questionSequences }) => {
      const rounds = questionSequences.length === 1 ? `Question ${questionSequences[0]}` : `Questions ${questionSequences.join(', ')}`;
      return `${rounds} use${questionSequences.length === 1 ? 's' : ''} ${slotLabel}`;
    })
    .join('; ');
  const has = check.groupSlots.length > 0 ? slotRange(check.groupSlots) : 'no cards';
  return `${uses}, but this card group has ${has}. Attach a group with a card for every slot.`;
}

/** What a Leitner game was planned from (`Game.leitner`). */
export type LeitnerPlanRecord = {
  playerId: string;
  book: string;
  chapter: string;
  scope: LeitnerScope;
  aspects: string[];
  seed: number;
  plannedAt: Date;
  picks: Array<{ learningObjectId: string; aspect: string; sourceRef: string; reason: LeitnerPickReason }>;
};

/** A student's Leitner game as planning sees it (supersede, pending export). */
export type LeitnerGameStatus = {
  id: string;
  state: GameState;
  endedAt: string | null;
  guessCount: number;
  exportError: string | null;
};

export type AddParticipantInput = {
  gameId: string;
  userId: string;
  role: 'player' | 'referee' | 'spectator';
  playMode?: PlayMode;
};

export type CreateQuestionInput = {
  gameId: string;
  createdByUserId: string;
  text: string;
  sequence: number;
  mode: QuestionMode;
  answerOptions: Array<{
    text: string;
    sequence: number;
    slotLabel: SlotLabel;
    isCorrect: boolean;
  }>;
  /** What the question tests; omitted for untagged (class-game) questions. */
  learning?: LearningTag;
};

export type SubmitGuessInput = {
  gameId: string;
  questionId: string;
  guesserUserId?: string;
  /** Controller station that relayed the scan. */
  pairName?: string;
  badgeId?: string;
  /** Badge that scanned. It is the player; defaults to `pairName` (Mode 1). */
  badgeName?: string;
  cardUid: string;
  slotLabel?: SlotLabel;
};

/** What `submitGuess` stored and tells the badge. */
export type SubmitGuessOutcome = {
  /** Empty when no `Guess` was stored (unknown card, or a `keepTrying` try). */
  guessId: string;
  /** Set when a wrong scan was stored as a `GuessAttempt` (`keepTrying`). */
  attemptId?: string;
  answerOptionId: string;
  slotLabel: string;
  isCorrect: boolean;
  cardLabel: string;
  gameTitle: string;
  /** This correct scan won the round (`onlyOneCorrect`): close it. */
  wonRound?: true;
  /** A wrong scan the badge may follow with another (`keepTrying`). */
  canRetry?: true;
};

export type BindStationInput = {
  stationName: string;
  /** Roster; every name becomes one player binding. Empty → `[stationName]`. */
  badgeNames: string[];
  gameId: string;
  controllerId?: string;
};

/** Bindings changed for one game by a live roster sync. */
export type StationRosterChange = {
  gameId: string;
  stationName: string;
  added: string[];
  removed: string[];
  /** Roster names already bound to another station; left untouched. */
  skipped: string[];
};

export type GameSummary = RoundSettings & {
  id: string;
  title: string;
  state: GameState;
  kind: GameKind;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  questionCount: number;
};

export type AnswerOptionDetail = {
  id: string;
  slotLabel: SlotLabel;
  text: string;
  isCorrect: boolean;
  sequence: number;
};

export type QuestionDetail = {
  id: string;
  text: string;
  sequence: number;
  mode: QuestionMode;
  state: string;
  closedAt?: string | null;
  /** Number of Guess docs for this question (any pair). */
  guessCount: number;
  /** The badge whose correct scan won this round (`onlyOneCorrect`); null otherwise. */
  wonBy?: string | null;
  answerOptions: AnswerOptionDetail[];
};

/** One player (badge). `pairName` is the player key; `stationName` its controller. */
export type BoundPairSummary = {
  pairName: string;
  stationName: string;
  joined: boolean;
  readyForNextQuestion: boolean | null;
  controllerId?: string;
};

export type QuestionResultPayload = {
  gameId: string;
  questionId: string;
  correctSlotLabel: string;
  /** The badge whose correct scan won the round (`onlyOneCorrect`); absent otherwise. */
  wonBy?: string;
  results: Array<{
    pairName: string;
    stationName: string;
    badgeName: string;
    slotLabel: string | null;
    isCorrect: boolean;
    /** The round was won by another badge and this one never scanned (orange X). */
    tooSlow?: true;
  }>;
};

export type GameScoresPayload = {
  gameId: string;
  scores: Array<{
    pairName: string;
    stationName: string;
    badgeName: string;
    correct: number;
    total: number;
  }>;
};

export type GuessChartPairCell = {
  cardLabel: string;
  slotLabel: string;
  isCorrect: boolean;
  cardUid?: string;
};

export type GameGuessChartPayload = {
  gameId: string;
  title: string;
  /** Player keys (badge names). */
  pairs: string[];
  /** Player key → controller station. */
  pairStations: Record<string, string>;
  questions: Array<{
    questionId: string;
    sequence: number;
    byPair: Record<string, GuessChartPairCell | null>;
  }>;
};

/** A live hardware problem with a badge bound to a game (docs/hardware/hardware-failures.md 4.2). */
export type HardwareFault = {
  kind: HardwareFaultKind;
  stationName: string;
  badgeName: string;
  /** `nfcError`, e.g. "EIO", "no-report". */
  detail?: string;
  /** Server ISO time the fault was first seen. */
  detectedAt: string;
};

/** A fault as kept on a paused game: it stays listed after the badge recovers. */
export type PauseFault = HardwareFault & {
  recoveredAt: string | null;
  resolvedBy?: FaultResolution;
  /** With `resolvedBy: 'swap'`: the spare badge the player moved to. */
  swappedTo?: string;
};

export type GamePause = {
  reason: PauseReason;
  at: string;
  faults: PauseFault[];
};

/** A bound badge, as the hardware watch sees it. */
export type BoundBadge = { stationName: string; badgeName: string; joined: boolean };

/** A game the hardware watch looks after: in the lobby, being played or paused. */
export type WatchedGame = {
  gameId: string;
  state: 'lobby' | 'active' | 'paused';
  badges: BoundBadge[];
};

export function hardwareFaultKey(fault: Pick<HardwareFault, 'kind' | 'stationName' | 'badgeName'>): string {
  return `${fault.kind}|${fault.stationName}|${fault.badgeName}`;
}

/**
 * The paused game's stored faults after a new reading: new live faults are
 * added, stored ones no longer live get `recoveredAt`, and one that comes
 * back is open again. Null when nothing changed.
 */
export function mergePauseFaults(stored: PauseFault[], live: HardwareFault[], now: string): PauseFault[] | null {
  const liveByKey = new Map(live.map((fault) => [hardwareFaultKey(fault), fault]));
  let changed = false;
  const merged = stored.map((fault) => {
    const key = hardwareFaultKey(fault);
    const current = liveByKey.get(key);
    liveByKey.delete(key);
    if (fault.resolvedBy) return fault;
    if (current && fault.recoveredAt) {
      changed = true;
      return { ...fault, detail: current.detail, recoveredAt: null };
    }
    if (current && current.detail !== fault.detail) {
      changed = true;
      return { ...fault, detail: current.detail };
    }
    if (!current && !fault.recoveredAt) {
      changed = true;
      return { ...fault, recoveredAt: now };
    }
    return fault;
  });
  for (const fault of liveByKey.values()) {
    changed = true;
    merged.push({ ...fault, recoveredAt: null });
  }
  return changed ? merged : null;
}

const WATCHED_GAME_STATES = ['lobby', 'active', 'paused'] as const;

type StoredPause = {
  reason: string;
  at: Date;
  faults?: Array<{
    kind: string;
    stationName: string;
    badgeName: string;
    detail?: string | null;
    detectedAt: Date;
    recoveredAt?: Date | null;
    resolvedBy?: string | null;
    swappedTo?: string | null;
  }>;
} | null | undefined;

function pauseFromStored(pause: StoredPause): GamePause | null {
  if (!pause) return null;
  return {
    reason: pause.reason as PauseReason,
    at: pause.at.toISOString(),
    faults: (pause.faults ?? []).map((fault) => ({
      kind: fault.kind as HardwareFaultKind,
      stationName: fault.stationName,
      badgeName: fault.badgeName,
      ...(fault.detail ? { detail: fault.detail } : {}),
      detectedAt: fault.detectedAt.toISOString(),
      recoveredAt: fault.recoveredAt ? fault.recoveredAt.toISOString() : null,
      ...(fault.resolvedBy ? { resolvedBy: fault.resolvedBy as FaultResolution } : {}),
      ...(fault.swappedTo ? { swappedTo: fault.swappedTo } : {}),
    })),
  };
}

function pauseFaultToStored(fault: PauseFault) {
  return {
    kind: fault.kind,
    stationName: fault.stationName,
    badgeName: fault.badgeName,
    ...(fault.detail ? { detail: fault.detail } : {}),
    detectedAt: new Date(fault.detectedAt),
    recoveredAt: fault.recoveredAt ? new Date(fault.recoveredAt) : null,
    ...(fault.resolvedBy ? { resolvedBy: fault.resolvedBy } : {}),
    ...(fault.swappedTo ? { swappedTo: fault.swappedTo } : {}),
  };
}

export type GameDetail = RoundSettings & {
  id: string;
  title: string;
  state: GameState;
  kind: GameKind;
  /** Leitner games only: the student and what was planned. */
  leitner: { playerId: string; book: string; chapter: string; scope: LeitnerScope } | null;
  /** Made from a draft; `remixedFromTitle` credits a duplicated game by title only (G12). */
  origin: (GameOrigin & { remixedFromTitle: string | null }) | null;
  /** Leitner games: why the last export failed (a completed one still stored is pending export). */
  exportError: string | null;
  exportAttemptedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  /** Why the game is paused; null unless `paused` (hardware-failures.md 4.3). */
  pause: GamePause | null;
  questions: QuestionDetail[];
  boundPairs: BoundPairSummary[];
};

/** Question shape xAPI export needs (`openedAt`, for `result.duration`); not part of the UI's `QuestionDetail`. */
export type GameExportQuestion = {
  id: string;
  text: string;
  openedAt: string | null;
  answerOptions: Array<{ slotLabel: SlotLabel; text: string; isCorrect: boolean }>;
  learning: LearningTag | null;
};

/** One `Guess` row as xAPI export needs it. */
export type GameExportGuess = {
  id: string;
  questionId: string;
  badgeName: string;
  stationName: string | null;
  slotLabel: string;
  createdAt: string;
};

export type GameExportData = {
  id: string;
  title: string;
  kind: GameKind;
  leitner: { playerId: string; book: string; chapter: string } | null;
  state: GameState;
  startedAt: string | null;
  endedAt: string | null;
  questions: GameExportQuestion[];
  guesses: GameExportGuess[];
  /** Wrong scans in `keepTrying` games (`GuessAttempt`), same shape as guesses (D8). */
  attempts: GameExportGuess[];
};

/** Player state inside a station snapshot; guess fields describe the open question. */
export type PlayerSnapshot = {
  badgeName: string;
  joined: boolean;
  readyForNextQuestion: boolean | null;
  guessed: boolean;
  slotLabel: string | null;
  isCorrect: boolean | null;
};

/**
 * Station snapshot for a controller. Top-level `joined` is true when any player
 * joined; `readyForNextQuestion` is set only when every joined player agrees.
 * Mode 1 has one player, so both equal that player's values.
 */
export type PairBindingSnapshot = {
  pairName: string;
  stationName: string;
  controllerId: string | undefined;
  gameId: string | null;
  state: GameState | null;
  joined: boolean;
  readyForNextQuestion: boolean | null;
  openQuestionId: string | null;
  roundsComplete: boolean;
  /** Why the game is paused (so a reconnecting Zero can show it); null unless `paused`. */
  pauseReason: PauseReason | null;
  players: PlayerSnapshot[];
};

export type CreateNfcCardGroupInput = {
  name: string;
  description?: string;
  cards: Array<{
    cardUid: string;
    slotLabel: SlotLabel;
    displayName: string;
  }>;
};

/** Station of a binding or guess; Mode 1 / legacy rows have none and use the player key. */
function stationOf(row: { pairName?: string | null; stationName?: string | null }): string {
  return row.stationName || row.pairName || '';
}

/** Bindings owned by a station, including legacy rows keyed only by `pairName`. */
function stationFilter(stationName: string): Record<string, unknown> {
  return { $or: [{ stationName }, { stationName: null, pairName: stationName }] };
}

function toBoundBadge(binding: { pairName: string; stationName?: string | null; joined?: boolean | null }): BoundBadge {
  return { stationName: stationOf(binding), badgeName: binding.pairName, joined: binding.joined === true };
}

/** Thrown when a badge isn't bound to the game; controllers map it to 404. */
export class BadgeNotInGameError extends Error {}

/** Thrown when a swapped player already answered this round on the old badge. */
export class AlreadyAnsweredError extends Error {}

/** A scan for a round another badge already won (`onlyOneCorrect`, D3). Controllers map it to 409 `round_won`. */
export class RoundAlreadyWonError extends Error {
  constructor(readonly wonBy: string | null) {
    super(wonBy ? `Badge '${wonBy}' already won this round.` : 'This round has already been won.');
  }
}

/** A scan for a round that is not open (closed, or never opened). Controllers map it to 409 `round_closed`. */
export class QuestionNotOpenError extends Error {
  constructor() {
    super('Question is not open for submissions.');
  }
}

/** Mongo aborted the transaction because of a concurrent write (WriteConflict): safe to run again. */
function isTransientTransactionError(error: unknown): boolean {
  const e = error as { errorLabels?: string[]; hasErrorLabel?: (label: string) => boolean; code?: number } | null;
  if (!e) return false;
  if (typeof e.hasErrorLabel === 'function' && e.hasErrorLabel('TransientTransactionError')) return true;
  return (e.errorLabels ?? []).includes('TransientTransactionError') || e.code === 112;
}

type AliasBinding = { pairName: string; stationName?: string | null; replacesBadgeNames?: string[] | null };

/**
 * After a badge swap the spare's binding lists the badges it replaced: their
 * guesses count as the spare's, and a replaced badge still bound (e.g. put
 * back by a roster sync) is not a second player.
 */
function withBadgeAliases<B extends AliasBinding, G extends { pairName?: string | null; stationName?: string | null }>(
  bindings: B[],
  guesses: G[],
): { bindings: B[]; guesses: G[] } {
  const current = new Map<string, B>();
  for (const binding of bindings) {
    for (const replaced of binding.replacesBadgeNames ?? []) current.set(replaced, binding);
  }
  if (current.size === 0) return { bindings, guesses };
  return {
    bindings: bindings.filter((binding) => !current.has(binding.pairName)),
    guesses: guesses.map((guess) => {
      const binding = guess.pairName ? current.get(guess.pairName) : undefined;
      return binding ? { ...guess, pairName: binding.pairName, stationName: stationOf(binding) } : guess;
    }),
  };
}

/**
 * Players of a game: every binding, then every player that guessed but is no
 * longer bound (removed mid-game), so scores and results keep them.
 */
function gamePlayers(
  bindings: Array<{ pairName: string; stationName?: string | null }>,
  guesses: Array<{ pairName?: string | null; stationName?: string | null }>,
): Array<{ pairName: string; stationName: string }> {
  const players = new Map<string, string>();
  for (const binding of bindings) {
    players.set(binding.pairName, stationOf(binding));
  }
  for (const guess of guesses) {
    if (guess.pairName && !players.has(guess.pairName)) {
      players.set(guess.pairName, stationOf(guess));
    }
  }
  return [...players].map(([pairName, stationName]) => ({ pairName, stationName }));
}

/**
 * Players shown in round results and the guess chart: badges that joined
 * this run, plus any badge that guessed. A badge bound with its station but
 * never joined (switched off, not playing) isn't listed as "no answer".
 * Scores still use every bound badge (`gamePlayers`), which the xAPI export
 * reads.
 */
function playersWhoTookPart(
  bindings: Array<{ pairName: string; stationName?: string | null; joined?: boolean | null }>,
  guesses: Array<{ pairName?: string | null; stationName?: string | null }>,
): Array<{ pairName: string; stationName: string }> {
  return gamePlayers(
    bindings.filter((binding) => binding.joined === true),
    guesses,
  );
}

@Injectable()
export class GameDataRepository {
  constructor(private readonly mongoService: MongoService) {}

  async createGame(input: CreateGameInput): Promise<string> {
    const { Game } = this.mongoService.getModels();
    const created = await Game.create({
      title: input.title,
      createdByUserId: asObjectId(input.createdByUserId),
      state: 'draft',
      ...(input.autoAdvance !== undefined ? { autoAdvance: input.autoAdvance } : {}),
      ...(input.revealSeconds !== undefined ? { revealSeconds: input.revealSeconds } : {}),
      // New games get "only one correct" unless asked otherwise (D1).
      onlyOneCorrect: input.onlyOneCorrect ?? true,
      ...(input.keepTrying !== undefined ? { keepTrying: input.keepTrying } : {}),
    });
    return created._id.toString();
  }

  /**
   * A `leitner-solo` game with its tagged questions, in `draft` like any new
   * game (docs/xAPI/leitner-method.md → Referee flow).
   */
  async createLeitnerGame(input: {
    title: string;
    createdByUserId: string;
    leitner: LeitnerPlanRecord;
    questions: Array<Omit<CreateQuestionInput, 'gameId' | 'createdByUserId'>>;
  }): Promise<string> {
    const { Game } = this.mongoService.getModels();
    const created = await Game.create({
      title: input.title,
      createdByUserId: asObjectId(input.createdByUserId),
      state: 'draft',
      kind: 'leitner-solo',
      leitner: { ...input.leitner, playerId: asObjectId(input.leitner.playerId) },
    });
    const gameId = created._id.toString();
    try {
      for (const question of input.questions) {
        await this.createQuestionWithOptions({ ...question, gameId, createdByUserId: input.createdByUserId });
      }
    } catch (error) {
      await this.deleteGame(gameId);
      throw error;
    }
    return gameId;
  }

  /**
   * A class game and all its questions, created together from an accepted
   * draft. If a question fails, the game is deleted again.
   */
  async createGameWithQuestions(input: {
    title: string;
    createdByUserId: string;
    origin: GameOrigin;
    questions: Array<Omit<CreateQuestionInput, 'gameId' | 'createdByUserId' | 'learning'>>;
  } & RoundSettings): Promise<string> {
    const { Game } = this.mongoService.getModels();
    const created = await Game.create({
      title: input.title,
      createdByUserId: asObjectId(input.createdByUserId),
      state: 'draft',
      kind: 'class',
      autoAdvance: input.autoAdvance,
      revealSeconds: input.revealSeconds,
      onlyOneCorrect: input.onlyOneCorrect,
      keepTrying: input.keepTrying,
      origin: {
        kind: input.origin.kind,
        contentSourceId: input.origin.contentSourceId ? asObjectId(input.origin.contentSourceId) : null,
        draftId: asObjectId(input.origin.draftId),
        remixedFromGameId: input.origin.remixedFromGameId ? asObjectId(input.origin.remixedFromGameId) : null,
      },
    });
    const gameId = created._id.toString();
    try {
      for (const question of input.questions) {
        await this.createQuestionWithOptions({ ...question, gameId, createdByUserId: input.createdByUserId });
      }
    } catch (error) {
      await this.deleteGame(gameId);
      throw error;
    }
    return gameId;
  }

  /**
   * Changes a game's round settings (Improvement 3, R6). The controller
   * refuses an active game, and `autoAdvance`, `onlyOneCorrect` and
   * `keepTrying` on a Leitner game.
   * @returns false when there is no such game
   */
  async updateRoundSettings(gameId: string, settings: Partial<RoundSettings>): Promise<boolean> {
    const { Game } = this.mongoService.getModels();
    const result = await Game.updateOne({ _id: asObjectId(gameId) }, { $set: settings }, { runValidators: true });
    return result.matchedCount > 0;
  }

  /** The game's questions and options in play order, for Duplicate. Archived rounds are left out. */
  async getGameForDraft(gameId: string): Promise<GameForDraft | null> {
    const { Game, Question, AnswerOption } = this.mongoService.getModels();
    const game = await Game.findById(asObjectId(gameId)).lean();
    if (!game) return null;
    const questions = await Question.find({ gameId: game._id, state: { $ne: 'archived' } })
      .sort({ sequence: 1 })
      .lean();
    const options = await AnswerOption.find({ questionId: { $in: questions.map((q) => q._id) } })
      .sort({ sequence: 1 })
      .lean();
    return {
      id: (game._id as Types.ObjectId).toString(),
      title: game.title,
      kind: (game.kind ?? 'class') as GameKind,
      ...roundSettingsOf(game),
      contentSourceId: game.origin?.contentSourceId ? (game.origin.contentSourceId as Types.ObjectId).toString() : null,
      questions: questions.map((question) => ({
        text: question.text,
        options: options
          .filter((option) => (option.questionId as Types.ObjectId).equals(question._id as Types.ObjectId))
          .map((option) => ({ text: option.text, isCorrect: option.isCorrect })),
      })),
    };
  }

  async getCardSlotCheck(gameId: string): Promise<CardSlotCheck> {
    const { GameNfcCardGroupAssignment, NfcCard, Question, AnswerOption } = this.mongoService.getModels();
    const gid = asObjectId(gameId);
    const assignment = await GameNfcCardGroupAssignment.findOne({ gameId: gid, status: 'active' }).lean();
    if (!assignment) return { groupSlots: null, missing: [] };
    const cards = await NfcCard.find({ groupId: assignment.groupId, status: 'active' }, { slotLabel: 1 }).lean();
    const groupSlots = [...new Set(cards.map((card) => card.slotLabel as SlotLabel))].sort();
    const questions = await Question.find({ gameId: gid, state: { $ne: 'archived' } }, { sequence: 1 }).lean();
    const sequenceOf = new Map(questions.map((q) => [(q._id as Types.ObjectId).toString(), q.sequence]));
    const options = await AnswerOption.find(
      { questionId: { $in: questions.map((q) => q._id) } },
      { questionId: 1, slotLabel: 1 },
    ).lean();
    const missingBySlot = new Map<SlotLabel, Set<number>>();
    for (const option of options) {
      const slot = option.slotLabel as SlotLabel;
      if (groupSlots.includes(slot)) continue;
      const sequence = sequenceOf.get((option.questionId as Types.ObjectId).toString());
      if (sequence === undefined) continue;
      missingBySlot.set(slot, (missingBySlot.get(slot) ?? new Set()).add(sequence));
    }
    const missing = [...missingBySlot]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([slotLabel, sequences]) => ({ slotLabel, questionSequences: [...sequences].sort((a, b) => a - b) }));
    return { groupSlots, missing };
  }

  /** Every `leitner-solo` game still stored for this student, oldest first. */
  async listLeitnerGamesForPlayer(playerId: string): Promise<LeitnerGameStatus[]> {
    const { Game, Guess } = this.mongoService.getModels();
    const games = await Game.find({ kind: 'leitner-solo', 'leitner.playerId': asObjectId(playerId) })
      .sort({ createdAt: 1 })
      .lean();
    const counts = await Guess.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { gameId: { $in: games.map((g) => g._id) } } },
      { $group: { _id: '$gameId', count: { $sum: 1 } } },
    ]);
    const countMap = new Map(counts.map((c) => [c._id.toString(), c.count]));
    return games.map((g) => ({
      id: (g._id as Types.ObjectId).toString(),
      state: g.state as GameState,
      endedAt: g.endedAt ? g.endedAt.toISOString() : null,
      guessCount: countMap.get((g._id as Types.ObjectId).toString()) ?? 0,
      exportError: g.exportError ?? null,
    }));
  }

  async recordExportFailure(gameId: string, message: string): Promise<void> {
    const { Game } = this.mongoService.getModels();
    await Game.updateOne(
      { _id: asObjectId(gameId) },
      { $set: { exportError: message.slice(0, 1000), exportAttemptedAt: new Date() } },
    );
  }

  /**
   * Deletes a game and everything stored for it: questions, answer options,
   * guesses, participants, card-group assignments, station and player
   * bindings (L10). The LRS is untouched.
   */
  async deleteGame(gameId: string): Promise<void> {
    const models = this.mongoService.getModels();
    const gid = asObjectId(gameId);
    const questionIds = (await models.Question.find({ gameId: gid }, { _id: 1 }).lean()).map((q) => q._id);
    await models.AnswerOption.deleteMany({ questionId: { $in: questionIds } });
    await Promise.all([
      models.Guess.deleteMany({ gameId: gid }),
      models.GuessAttempt.deleteMany({ gameId: gid }),
      models.Question.deleteMany({ gameId: gid }),
      models.GameParticipant.deleteMany({ gameId: gid }),
      models.GameNfcCardGroupAssignment.deleteMany({ gameId: gid }),
      models.PairBinding.deleteMany({ gameId: gid }),
      models.PlayerBinding.deleteMany({ gameId: gid }),
    ]);
    await models.Game.deleteOne({ _id: gid });
  }

  async addParticipant(input: AddParticipantInput): Promise<void> {
    const { GameParticipant } = this.mongoService.getModels();
    await GameParticipant.updateOne(
      { gameId: asObjectId(input.gameId), userId: asObjectId(input.userId) },
      {
        $setOnInsert: {
          gameId: asObjectId(input.gameId),
          userId: asObjectId(input.userId),
          joinedAt: new Date(),
        },
        $set: {
          role: input.role,
          status: 'active',
          playMode: input.role === 'player' ? input.playMode : undefined,
        },
      },
      { upsert: true },
    );
  }

  async createQuestionWithOptions(input: CreateQuestionInput): Promise<string> {
    const { Question, AnswerOption } = this.mongoService.getModels();
    const question = await Question.create({
      gameId: asObjectId(input.gameId),
      createdByUserId: asObjectId(input.createdByUserId),
      text: input.text,
      sequence: input.sequence,
      mode: input.mode,
      state: 'draft',
      ...(input.learning ? { learning: input.learning } : {}),
    });

    await AnswerOption.insertMany(
      input.answerOptions.map((option) => ({
        questionId: question._id,
        text: option.text,
        sequence: option.sequence,
        slotLabel: option.slotLabel,
        isCorrect: option.isCorrect,
      })),
    );

    return question._id.toString();
  }

  async setQuestionState(input: {
    gameId: string;
    questionId: string;
    state: 'open' | 'closed';
  }): Promise<void> {
    const { Question } = this.mongoService.getModels();
    const timestampField = input.state === 'open' ? 'openedAt' : 'closedAt';
    await Question.updateOne(
      { _id: asObjectId(input.questionId), gameId: asObjectId(input.gameId) },
      { $set: { state: input.state, [timestampField]: new Date() } },
    );
  }

  /**
   * Open the next closed question (lowest sequence) if none is already open.
   * Used when the referee starts the game so badges get GAME:question_open /
   * NFC scan without a separate Open click.
   */
  async openNextQuestionForGame(gameId: string): Promise<string | null> {
    const { Question } = this.mongoService.getModels();
    const gid = asObjectId(gameId);

    const alreadyOpen = await Question.findOne({ gameId: gid, state: 'open' }).lean();
    if (alreadyOpen) {
      return null;
    }

    const next = await Question.findOne({ gameId: gid, state: 'closed' })
      .sort({ sequence: 1 })
      .lean();
    if (!next) {
      return null;
    }

    const questionId = (next._id as Types.ObjectId).toString();
    await this.setQuestionState({ gameId, questionId, state: 'open' });
    return questionId;
  }

  /**
   * Open the lowest-sequence round not yet played in this run (`draft`, or
   * `closed` with no `closedAt` after a replay reset), if none is open. The
   * round flow's auto-advance (games/round-flow.service.ts).
   */
  async openNextUnplayedQuestion(gameId: string): Promise<string | null> {
    const { Question } = this.mongoService.getModels();
    const gid = asObjectId(gameId);

    if (await Question.exists({ gameId: gid, state: 'open' })) {
      return null;
    }
    const next = await Question.findOne({ gameId: gid, state: { $in: ['draft', 'closed'] }, closedAt: null })
      .sort({ sequence: 1 })
      .lean();
    if (!next) {
      return null;
    }

    const questionId = (next._id as Types.ObjectId).toString();
    await this.setQuestionState({ gameId, questionId, state: 'open' });
    return questionId;
  }

  async createNfcCardGroup(input: CreateNfcCardGroupInput): Promise<string> {
    const { NfcCardGroup, NfcCard } = this.mongoService.getModels();
    return this.withOptionalTransaction(async (session) => {
      const group = await NfcCardGroup.create(
        [
          {
            name: input.name,
            description: input.description,
            status: 'active',
          },
        ],
        { session },
      );
      await NfcCard.insertMany(
        input.cards.map((card) => ({
          groupId: group[0]._id,
          cardUid: card.cardUid,
          slotLabel: card.slotLabel,
          displayName: card.displayName,
          status: 'active',
        })),
        { session },
      );
      return group[0]._id.toString();
    });
  }

  /**
   * Idempotent demo/seed group helper. Re-assigning the same card UIDs must not
   * 500 on the unique `cardUid` index — return the existing group instead.
   */
  async ensureNfcCardGroup(input: CreateNfcCardGroupInput): Promise<string> {
    const { NfcCardGroup, NfcCard } = this.mongoService.getModels();
    const uids = input.cards.map((card) => card.cardUid);

    const existingCard = await NfcCard.findOne({ cardUid: { $in: uids } }).lean();
    if (existingCard?.groupId) {
      return existingCard.groupId.toString();
    }

    const existingGroup = await NfcCardGroup.findOne({
      name: input.name,
      status: 'active',
    }).lean();
    if (existingGroup) {
      const cardCount = await NfcCard.countDocuments({ groupId: existingGroup._id });
      if (cardCount === 0) {
        await NfcCard.insertMany(
          input.cards.map((card) => ({
            groupId: existingGroup._id,
            cardUid: card.cardUid,
            slotLabel: card.slotLabel,
            displayName: card.displayName,
            status: 'active',
          })),
        );
      }
      return existingGroup._id.toString();
    }

    try {
      return await this.createNfcCardGroup(input);
    } catch (error) {
      // Race / leftover unique index: resolve via card UID again.
      const raced = await NfcCard.findOne({ cardUid: { $in: uids } }).lean();
      if (raced?.groupId) {
        return raced.groupId.toString();
      }
      throw error;
    }
  }

  async assignNfcCardGroupToGame(input: {
    gameId: string;
    groupId: string;
    assignedByUserId?: string;
  }): Promise<void> {
    const { GameNfcCardGroupAssignment } = this.mongoService.getModels();
    await GameNfcCardGroupAssignment.updateMany(
      { gameId: asObjectId(input.gameId), status: 'active' },
      { $set: { status: 'superseded', unassignedAt: new Date() } },
    );
    await GameNfcCardGroupAssignment.create({
      gameId: asObjectId(input.gameId),
      groupId: asObjectId(input.groupId),
      assignedByUserId: asObjectId(input.assignedByUserId ?? '000000000000000000000000'),
      status: 'active',
      assignedAt: new Date(),
    });
  }

  /** The active card group most recently assigned to any game, or null. */
  async getLatestNfcCardGroup(): Promise<{ groupId: string; name: string } | null> {
    const { GameNfcCardGroupAssignment, NfcCardGroup } = this.mongoService.getModels();
    const assignments = await GameNfcCardGroupAssignment.find({ status: 'active' }, { groupId: 1 })
      .sort({ assignedAt: -1 })
      .limit(20)
      .lean();
    for (const assignment of assignments) {
      const group = await NfcCardGroup.findOne({ _id: assignment.groupId, status: 'active' }, { name: 1 }).lean();
      if (group) return { groupId: (assignment.groupId as Types.ObjectId).toString(), name: group.name };
    }
    return null;
  }

  /**
   * Badges bound to a game that hasn't finished (not completed or cancelled),
   * other than `ignoreGameIds`. Binding them elsewhere would take them away.
   */
  async findBadgesInUnfinishedGames(badgeNames: string[], ignoreGameIds: string[] = []): Promise<string[]> {
    const { PairBinding, Game } = this.mongoService.getModels();
    const bound = await PairBinding.find(
      { pairName: { $in: badgeNames }, gameId: { $ne: null } },
      { pairName: 1, gameId: 1 },
    ).lean();
    const ignored = new Set(ignoreGameIds);
    const busy: string[] = [];
    for (const binding of bound) {
      const gameId = String(binding.gameId);
      if (ignored.has(gameId)) continue;
      const game = await Game.findById(binding.gameId, { state: 1 }).lean();
      if (game && game.state !== 'completed' && game.state !== 'cancelled') busy.push(binding.pairName);
    }
    return busy;
  }

  async getActiveNfcCardGroupForGame(
    gameId: string,
  ): Promise<{ groupId: string; name: string; cardCount: number } | null> {
    const { GameNfcCardGroupAssignment, NfcCardGroup, NfcCard } = this.mongoService.getModels();

    const assignment = await GameNfcCardGroupAssignment.findOne({
      gameId: asObjectId(gameId),
      status: 'active',
    }).lean();
    if (!assignment) return null;

    const group = await NfcCardGroup.findById(assignment.groupId).lean();
    if (!group) return null;

    const cardCount = await NfcCard.countDocuments({
      groupId: assignment.groupId,
      status: 'active',
    });

    return { groupId: assignment.groupId.toString(), name: group.name, cardCount };
  }

  /**
   * Store one scan as the badge's answer for the open round.
   *
   * Round options (docs/real-time-game/only-one-correct-answer-option.md):
   * - `onlyOneCorrect`: the first correct scan claims `Question.wonBy` in the
   *   same transaction (`wonRound: true`); any later scan is refused with
   *   `RoundAlreadyWonError` (D3).
   * - `keepTrying`: a wrong scan is stored as a `GuessAttempt`, not a `Guess`,
   *   so the badge can scan again (`canRetry: true`, D2).
   *
   * Two winning scans at once make Mongo abort one transaction with a write
   * conflict; it runs once more and then finds the round won.
   */
  async submitGuess(input: SubmitGuessInput): Promise<SubmitGuessOutcome> {
    try {
      return await this.submitGuessOnce(input);
    } catch (error) {
      if (!isTransientTransactionError(error)) throw error;
      return this.submitGuessOnce(input);
    }
  }

  private async submitGuessOnce(input: SubmitGuessInput): Promise<SubmitGuessOutcome> {
    const { Question, AnswerOption, Guess, GuessAttempt, GameNfcCardGroupAssignment, NfcCard, Game, PairBinding } =
      this.mongoService.getModels();
    const player = input.badgeName ?? input.pairName;
    const stationName = input.pairName ?? input.badgeName;

    return this.withOptionalTransaction(async (session) => {
      const game = await Game.findById(asObjectId(input.gameId), undefined, { session }).lean();
      const gameTitle = game?.title ?? '';
      // A paused game ignores taps; old badge firmware still sends them (hardware-failures.md, 4.4).
      if (game?.state !== 'active') {
        throw new GameNotActiveError(game?.state ?? null);
      }
      const { onlyOneCorrect, keepTrying } = roundSettingsOf(game);
      // A wrong scan the badge may follow with another one (D2).
      const retry = keepTrying && player ? ({ canRetry: true } as const) : {};

      if (input.badgeName && input.pairName && input.badgeName !== input.pairName) {
        const binding = await PairBinding.findOne(
          {
            pairName: input.badgeName,
            gameId: asObjectId(input.gameId),
            stationName: input.pairName,
          },
          undefined,
          { session },
        ).lean();
        if (!binding) {
          throw new Error(
            `Badge '${input.badgeName}' is not bound to station '${input.pairName}' for this game.`,
          );
        }
      }

      const question = await Question.findOne(
        { _id: asObjectId(input.questionId), gameId: asObjectId(input.gameId) },
        undefined,
        { session },
      ).lean();
      if (!question || question.state !== 'open') {
        throw new QuestionNotOpenError();
      }
      // Won but not closed yet: the round is over for every other badge (D3).
      if (question.wonBy) {
        throw new RoundAlreadyWonError(question.wonBy.pairName ?? null);
      }

      const assignment = await GameNfcCardGroupAssignment.findOne(
        { gameId: asObjectId(input.gameId), status: 'active' },
        undefined,
        { session },
      ).lean();

      let resolvedSlotLabel: SlotLabel;
      let cardDisplayName: string | undefined;

      if (assignment) {
        // MongoDB path — card group assigned; resolve slot via NfcCard document.
        const nfcCard = await NfcCard.findOne(
          { groupId: assignment.groupId, cardUid: input.cardUid, status: 'active' },
          undefined,
          { session },
        ).lean();
        if (!nfcCard) {
          // Unknown card in an assigned group → wrong (red X), not a hard error.
          const wrongOption = await AnswerOption.findOne(
            { questionId: asObjectId(input.questionId), isCorrect: false },
            undefined,
            { session },
          ).lean();
          if (!wrongOption) {
            return {
              guessId: '',
              answerOptionId: '',
              slotLabel: input.slotLabel ?? '?',
              isCorrect: false,
              cardLabel: shortCardLabel(undefined, input.slotLabel ?? '?'),
              gameTitle,
              ...retry,
            };
          }
          resolvedSlotLabel = wrongOption.slotLabel as SlotLabel;
        } else {
          resolvedSlotLabel = nfcCard.slotLabel as SlotLabel;
          cardDisplayName = nfcCard.displayName as string | undefined;
        }
      } else if (input.slotLabel) {
        // Fallback path — no card group assigned; trust the slotLabel supplied
        // by the Zero (resolved from its local NFC_CARD_MAP). Seed quiz cards:
        // 2B:73 → A, 4B:71 → B, DB:69 → C, 1B:5D → D (nfc-card.service.ts).
        resolvedSlotLabel = input.slotLabel;
      } else {
        // No map and no group — still return wrong so the badge can show red X.
        return {
          guessId: '',
          answerOptionId: '',
          slotLabel: '?',
          isCorrect: false,
          cardLabel: shortCardLabel(undefined, '?'),
          gameTitle,
          ...retry,
        };
      }

      const answerOption = await AnswerOption.findOne(
        {
          questionId: asObjectId(input.questionId),
          slotLabel: resolvedSlotLabel,
        },
        undefined,
        { session },
      ).lean();
      if (!answerOption) {
        return {
          guessId: '',
          answerOptionId: '',
          slotLabel: resolvedSlotLabel,
          isCorrect: false,
          cardLabel: shortCardLabel(cardDisplayName, resolvedSlotLabel),
          gameTitle,
          ...retry,
        };
      }

      // A swapped player who answered this round on the broken badge has answered.
      if (player) {
        const binding = await PairBinding.findOne(
          { gameId: asObjectId(input.gameId), pairName: player },
          { replacesBadgeNames: 1 },
          { session },
        ).lean();
        const replaced = binding?.replacesBadgeNames ?? [];
        if (
          replaced.length > 0 &&
          (await Guess.exists({
            gameId: asObjectId(input.gameId),
            questionId: asObjectId(input.questionId),
            pairName: { $in: replaced },
          }).session(session ?? null))
        ) {
          throw new AlreadyAnsweredError('This player already answered this round on their previous badge.');
        }
      }

      const isCorrect = Boolean(answerOption.isCorrect);
      const cardLabel = shortCardLabel(cardDisplayName, resolvedSlotLabel);

      // Keep trying: a wrong scan is a try, not the badge's answer (D2).
      if (!isCorrect && keepTrying && player) {
        const attempt = await GuessAttempt.create(
          [
            {
              gameId: asObjectId(input.gameId),
              questionId: asObjectId(input.questionId),
              pairName: player,
              ...(stationName ? { stationName } : {}),
              ...(input.badgeName ? { badgeName: input.badgeName } : {}),
              cardUid: input.cardUid,
              slotLabel: resolvedSlotLabel,
            },
          ],
          { session },
        );
        return {
          guessId: '',
          attemptId: attempt[0]._id.toString(),
          answerOptionId: answerOption._id.toString(),
          slotLabel: resolvedSlotLabel,
          isCorrect: false,
          cardLabel,
          gameTitle,
          canRetry: true,
        };
      }

      const guess = await Guess.create(
        [
          {
            gameId: asObjectId(input.gameId),
            questionId: asObjectId(input.questionId),
            answerOptionId: answerOption._id,
            ...(input.guesserUserId ? { guesserUserId: asObjectId(input.guesserUserId) } : {}),
            ...(player ? { pairName: player } : {}),
            ...(stationName ? { stationName } : {}),
            ...(input.badgeId ? { badgeId: asObjectId(input.badgeId) } : {}),
            ...(input.badgeName ? { badgeName: input.badgeName } : {}),
            cardUid: input.cardUid,
            slotLabel: resolvedSlotLabel,
          },
        ],
        { session },
      );

      // Only one correct: claim the round. A concurrent winner makes this
      // match nothing (or conflict); the transaction then rolls the guess back.
      let wonRound = false;
      if (isCorrect && onlyOneCorrect) {
        const claimed = await Question.updateOne(
          { _id: question._id, state: 'open', wonBy: { $exists: false } },
          { $set: { wonBy: { pairName: player ?? stationName ?? '', guessId: guess[0]._id, at: new Date() } } },
          { session },
        );
        if (claimed.modifiedCount === 0) {
          const now = await Question.findOne({ _id: question._id }, { wonBy: 1 }, { session }).lean();
          throw new RoundAlreadyWonError(now?.wonBy?.pairName ?? null);
        }
        wonRound = true;
      }

      return {
        guessId: guess[0]._id.toString(),
        answerOptionId: answerOption._id.toString(),
        slotLabel: resolvedSlotLabel,
        isCorrect,
        cardLabel,
        gameTitle,
        ...(wonRound ? { wonRound: true as const } : {}),
      };
    });
  }

  async getGameGuessChart(gameId: string): Promise<GameGuessChartPayload> {
    const { Game, Question, Guess, AnswerOption, PairBinding, NfcCard, GameNfcCardGroupAssignment } =
      this.mongoService.getModels();

    const game = await Game.findById(asObjectId(gameId)).lean();
    if (!game) {
      throw new Error('Game not found.');
    }

    const [questions, bindings, assignment] = await Promise.all([
      Question.find({ gameId: asObjectId(gameId) }).sort({ sequence: 1 }).lean(),
      PairBinding.find({ gameId: asObjectId(gameId) }, { pairName: 1, stationName: 1, joined: 1 }).lean(),
      GameNfcCardGroupAssignment.findOne({
        gameId: asObjectId(gameId),
        status: 'active',
      }).lean(),
    ]);

    const questionIds = questions.map((q) => q._id as Types.ObjectId);

    const guessFilter: Record<string, unknown> = { gameId: asObjectId(gameId) };
    if (game.startedAt) {
      guessFilter['createdAt'] = { $gte: game.startedAt };
    }
    if (questionIds.length > 0) {
      guessFilter['questionId'] = { $in: questionIds };
    }

    const [guesses, groupCards, options] = await Promise.all([
      Guess.find(guessFilter).lean(),
      assignment
        ? NfcCard.find({ groupId: assignment.groupId, status: 'active' }).lean()
        : Promise.resolve([]),
      questionIds.length > 0
        ? AnswerOption.find({ questionId: { $in: questionIds } }).lean()
        : Promise.resolve([]),
    ]);

    const players = playersWhoTookPart(bindings, guesses);
    const pairs = players.map((p) => p.pairName);
    const pairStations = Object.fromEntries(players.map((p) => [p.pairName, p.stationName]));

    const cardNameByUid = new Map(
      groupCards.map((c) => [c.cardUid as string, c.displayName as string]),
    );
    const correctByQuestion = new Map<string, string>();
    for (const opt of options) {
      if (opt.isCorrect) {
        correctByQuestion.set(
          (opt.questionId as Types.ObjectId).toString(),
          opt.slotLabel as string,
        );
      }
    }

    const guessByQuestionPair = new Map<string, GuessChartPairCell>();
    for (const guess of guesses) {
      if (!guess.pairName) continue;
      const qid = (guess.questionId as Types.ObjectId).toString();
      const slotLabel = (guess.slotLabel as string | undefined) ?? '?';
      const cardUid = guess.cardUid as string | undefined;
      const displayName = cardUid ? cardNameByUid.get(cardUid) : undefined;
      guessByQuestionPair.set(`${qid}::${guess.pairName}`, {
        cardLabel: shortCardLabel(displayName, slotLabel),
        slotLabel,
        isCorrect: slotLabel === (correctByQuestion.get(qid) ?? ''),
        ...(cardUid ? { cardUid } : {}),
      });
    }

    return {
      gameId: (game._id as Types.ObjectId).toString(),
      title: game.title,
      pairs,
      pairStations,
      questions: questions.map((q) => {
        const questionId = (q._id as Types.ObjectId).toString();
        const byPair: Record<string, GuessChartPairCell | null> = {};
        for (const pairName of pairs) {
          byPair[pairName] = guessByQuestionPair.get(`${questionId}::${pairName}`) ?? null;
        }
        return {
          questionId,
          sequence: q.sequence,
          byPair,
        };
      }),
    };
  }

  async setGameState(
    input: {
      gameId: string;
      state: GameState;
      /** Only with `paused`: why. Missing means the referee paused it. */
      pause?: { reason: PauseReason; faults: HardwareFault[] };
    },
  ): Promise<{ gameId: string; state: GameState; previousState: GameState }> {
    const { Game } = this.mongoService.getModels();
    const game = await Game.findById(asObjectId(input.gameId)).lean();
    if (!game) {
      throw new Error('Game not found.');
    }

    const allowedTransitions: Partial<Record<GameState, GameState[]>> = {
      draft:     ['ready'],
      ready:     ['lobby'],
      lobby:     ['active', 'cancelled'],
      active:    ['paused', 'completed', 'cancelled'],
      // End Game from the hardware problem dialog scores and exports like from `active`.
      paused:    ['active', 'completed', 'cancelled'],
      completed: ['ready'],
      cancelled: ['ready'],
    };

    const currentState = game.state as GameState;
    const allowed = allowedTransitions[currentState] ?? [];
    if (!allowed.includes(input.state)) {
      throw new Error(`Cannot transition game from '${currentState}' to '${input.state}'.`);
    }
    if (game.kind === 'leitner-solo' && input.state === 'ready' && (currentState === 'completed' || currentState === 'cancelled')) {
      // L8: single-use. The next session gets a new plan.
      throw new Error('A Leitner game is single-use: Play Again / Restart is not allowed. Plan a new game instead.');
    }

    if (input.state === 'ready' && (currentState === 'completed' || currentState === 'cancelled')) {
      const { Question, PairBinding, Guess, GuessAttempt } = this.mongoService.getModels();
      const gid = asObjectId(input.gameId);

      await Game.updateOne(
        { _id: gid },
        { $set: { state: 'ready', pause: null }, $unset: { startedAt: '', endedAt: '' } },
      );

      await Question.updateMany(
        { gameId: gid },
        { $set: { state: 'closed' }, $unset: { openedAt: '', closedAt: '', wonBy: '' } },
      );

      // Each run starts unbound; the referee binds the live stations again.
      await PairBinding.deleteMany({ gameId: gid });

      // Clear prior-run guesses so uniq_guess_per_pair does not block replay.
      await Guess.deleteMany({ gameId: gid });
      await GuessAttempt.deleteMany({ gameId: gid });

      return { gameId: input.gameId, state: input.state, previousState: currentState };
    }

    // Resume keeps the run's startedAt: guesses and scores are scoped to it.
    const timestampFields: Partial<Record<GameState, string>> = {
      ...(currentState === 'paused' ? {} : { active: 'startedAt' }),
      completed: 'endedAt',
      cancelled: 'endedAt',
    };
    const timestampField = timestampFields[input.state];

    const now = new Date();
    // The pause reason lives only while paused; Resume and End clear it.
    const pause =
      input.state === 'paused'
        ? {
            reason: input.pause?.reason ?? 'referee',
            at: now,
            faults: (input.pause?.faults ?? []).map((fault) =>
              pauseFaultToStored({ ...fault, recoveredAt: null }),
            ),
          }
        : null;

    await Game.updateOne(
      { _id: asObjectId(input.gameId) },
      { $set: { state: input.state, pause, ...(timestampField ? { [timestampField]: now } : {}) } },
    );

    return { gameId: input.gameId, state: input.state, previousState: currentState };
  }

  /**
   * Bind a controller station to a game: one player binding per roster badge.
   * Bindings this station owned for badges that left the roster are removed.
   */
  async bindStation(input: BindStationInput): Promise<string[]> {
    const { PairBinding } = this.mongoService.getModels();
    const badgeNames = [
      ...new Set(input.badgeNames.length > 0 ? input.badgeNames : [input.stationName]),
    ];

    await PairBinding.deleteMany({
      ...stationFilter(input.stationName),
      pairName: { $nin: badgeNames },
    });

    await Promise.all(
      badgeNames.map((badgeName) =>
        PairBinding.updateOne(
          { pairName: badgeName },
          {
            $set: {
              stationName: input.stationName,
              gameId: new Types.ObjectId(input.gameId),
              joined: false,
              readyForNextQuestion: null,
              updatedAt: new Date(),
              ...(input.controllerId ? { controllerId: input.controllerId } : {}),
            },
            // A swap in an earlier game doesn't carry over.
            $unset: { replacesBadgeNames: '' },
            $setOnInsert: { pairName: badgeName },
          },
          { upsert: true },
        ),
      ),
    );
    return badgeNames;
  }

  /**
   * Make a bound station's player bindings match its live roster. New badges
   * are bound (not joined); badges that left the roster are unbound, keeping
   * their guesses. Existing players keep their join / readiness state.
   * Finished games and unbound stations are left alone.
   */
  async syncStationRoster(input: {
    stationName: string;
    badgeNames: string[];
  }): Promise<StationRosterChange[]> {
    const { PairBinding, Game } = this.mongoService.getModels();
    const roster = [...new Set(input.badgeNames)];
    if (roster.length === 0) {
      return [];
    }

    const owned = await PairBinding.find({
      ...stationFilter(input.stationName),
      gameId: { $ne: null },
    }).lean();
    const gameIds = [...new Set(owned.map((b) => String(b.gameId)))];
    const changes: StationRosterChange[] = [];

    for (const gameId of gameIds) {
      const game = await Game.findById(asObjectId(gameId), { state: 1 }).lean();
      if (!game || game.state === 'completed' || game.state === 'cancelled') {
        continue;
      }

      const bound = owned.filter((b) => String(b.gameId) === gameId);
      const boundNames = new Set(bound.map((b) => b.pairName));
      const removed = [...boundNames].filter((name) => !roster.includes(name));
      const candidates = roster.filter((name) => !boundNames.has(name));

      const others = candidates.length
        ? await PairBinding.find({ pairName: { $in: candidates } }).lean()
        : [];
      const skipped = others
        .filter((b) => b.gameId != null && stationOf(b) !== input.stationName)
        .map((b) => b.pairName);
      const added = candidates.filter((name) => !skipped.includes(name));
      const controllerId = bound.find((b) => b.controllerId)?.controllerId;

      if (removed.length > 0) {
        await PairBinding.deleteMany({
          ...stationFilter(input.stationName),
          gameId: asObjectId(gameId),
          pairName: { $in: removed },
        });
      }
      await Promise.all(
        added.map((badgeName) =>
          PairBinding.updateOne(
            { pairName: badgeName },
            {
              $set: {
                stationName: input.stationName,
                gameId: asObjectId(gameId),
                joined: false,
                readyForNextQuestion: null,
                updatedAt: new Date(),
                ...(controllerId ? { controllerId } : {}),
              },
              // A swap in an earlier game doesn't carry over.
              $unset: { replacesBadgeNames: '' },
              $setOnInsert: { pairName: badgeName },
            },
            { upsert: true },
          ),
        ),
      );

      if (added.length > 0 || removed.length > 0 || skipped.length > 0) {
        changes.push({ gameId, stationName: input.stationName, added, removed, skipped });
      }
    }
    return changes;
  }

  /** Remove a station's player bindings for a game. Guesses stay. Returns the names removed. */
  async unbindStation(input: { gameId: string; stationName: string }): Promise<string[]> {
    const { PairBinding } = this.mongoService.getModels();
    const filter = { ...stationFilter(input.stationName), gameId: asObjectId(input.gameId) };
    const rows = await PairBinding.find(filter, { pairName: 1 }).lean();
    if (rows.length > 0) {
      await PairBinding.deleteMany(filter);
    }
    return rows.map((b) => b.pairName);
  }

  /** The game's open question, or null. */
  async getOpenQuestionId(gameId: string): Promise<string | null> {
    const { Question } = this.mongoService.getModels();
    const open = await Question.findOne({ gameId: asObjectId(gameId), state: 'open' }, { _id: 1 }).lean();
    return open ? (open._id as Types.ObjectId).toString() : null;
  }

  /**
   * Station snapshot for a controller. `name` is the station; a badge name also
   * resolves to its station so an old caller still gets a snapshot.
   */
  async getBinding(name: string): Promise<PairBindingSnapshot | null> {
    const { PairBinding, Game, Question, Guess, AnswerOption } = this.mongoService.getModels();
    let bindings = await PairBinding.find(stationFilter(name)).lean();
    if (bindings.length === 0) {
      const byBadge = await PairBinding.findOne({ pairName: name }).lean();
      if (!byBadge) {
        return null;
      }
      bindings = await PairBinding.find(stationFilter(stationOf(byBadge))).lean();
    }

    const primary = bindings.find((b) => b.gameId) ?? bindings[0];
    const stationName = stationOf(primary);
    const players = bindings.filter(
      (b) => String(b.gameId ?? '') === String(primary.gameId ?? ''),
    );
    const gameId = primary.gameId ? (primary.gameId as Types.ObjectId).toString() : null;
    let state: GameState | null = null;
    let openQuestionId: string | null = null;
    let roundsComplete = false;
    let pauseReason: PauseReason | null = null;
    const guessByPlayer = new Map<string, { slotLabel: string | null; isCorrect: boolean }>();

    if (gameId) {
      const game = await Game.findById(primary.gameId).lean();
      if (game) {
        state = game.state as GameState;
        if (state === 'paused') {
          // Games paused before hardware alerts have no `pause`: a referee pause.
          pauseReason = (game.pause?.reason as PauseReason | undefined) ?? 'referee';
        }
        const openQuestion = await Question.findOne({ gameId: primary.gameId, state: 'open' }).lean();
        openQuestionId = openQuestion ? (openQuestion._id as Types.ObjectId).toString() : null;
        if (openQuestion) {
          const [guesses, correct] = await Promise.all([
            Guess.find({
              questionId: openQuestion._id,
              pairName: { $in: players.map((p) => p.pairName) },
            }).lean(),
            AnswerOption.findOne({ questionId: openQuestion._id, isCorrect: true }).lean(),
          ]);
          for (const guess of guesses) {
            if (!guess.pairName) continue;
            const slotLabel = (guess.slotLabel as string | undefined) ?? null;
            guessByPlayer.set(guess.pairName, {
              slotLabel,
              isCorrect: slotLabel != null && slotLabel === correct?.slotLabel,
            });
          }
        }
        if ((state === 'active' || state === 'paused') && !openQuestion) {
          const playableQuestions = await Question.find({
            gameId: primary.gameId,
            state: { $ne: 'archived' },
          }).lean();
          roundsComplete =
            playableQuestions.length > 0 &&
            playableQuestions.every((question) => Boolean(question.closedAt));
        }
      }
    }

    const joinedPlayers = players.filter((p) => p.joined);
    const readiness = [...new Set(joinedPlayers.map((p) => p.readyForNextQuestion ?? null))];

    return {
      pairName: stationName,
      stationName,
      controllerId: primary.controllerId ?? undefined,
      gameId,
      state,
      joined: joinedPlayers.length > 0,
      readyForNextQuestion: readiness.length === 1 ? readiness[0] : null,
      openQuestionId,
      roundsComplete,
      pauseReason,
      players: players.map((p) => {
        const guess = guessByPlayer.get(p.pairName);
        return {
          badgeName: p.pairName,
          joined: p.joined,
          readyForNextQuestion: p.readyForNextQuestion ?? null,
          guessed: guess != null,
          slotLabel: guess?.slotLabel ?? null,
          isCorrect: guess ? guess.isCorrect : null,
        };
      }),
    };
  }

  /** Mark the listed station badges joined. Returns the badge names that matched. */
  async markJoined(input: {
    gameId: string;
    stationName: string;
    badgeNames: string[];
  }): Promise<string[]> {
    const { PairBinding } = this.mongoService.getModels();
    const filter = {
      ...stationFilter(input.stationName),
      gameId: asObjectId(input.gameId),
      pairName: { $in: input.badgeNames },
    };
    const matched = await PairBinding.find(filter, { pairName: 1 }).lean();
    if (matched.length > 0) {
      await PairBinding.updateMany(filter, { $set: { joined: true, updatedAt: new Date() } });
    }
    return matched.map((b) => b.pairName);
  }

  /** Record readiness for the listed joined badges. Returns the badge names updated. */
  async setPairReadyForNextQuestion(input: {
    gameId: string;
    stationName: string;
    badgeNames: string[];
    ready: boolean;
  }): Promise<string[]> {
    const { PairBinding } = this.mongoService.getModels();
    const filter = {
      ...stationFilter(input.stationName),
      gameId: asObjectId(input.gameId),
      pairName: { $in: input.badgeNames },
      joined: true,
    };
    const matched = await PairBinding.find(filter, { pairName: 1 }).lean();
    if (matched.length > 0) {
      await PairBinding.updateMany(filter, {
        $set: {
          readyForNextQuestion: input.ready,
          updatedAt: new Date(),
        },
      });
    }
    return matched.map((b) => b.pairName);
  }

  async resetPairReadiness(gameId: string): Promise<void> {
    const { PairBinding } = this.mongoService.getModels();
    await PairBinding.updateMany(
      { gameId: asObjectId(gameId) },
      {
        $set: {
          readyForNextQuestion: null,
          updatedAt: new Date(),
        },
      },
    );
  }

  /** Games in the lobby, being played or paused, with their bound badges (hardware watch). */
  async listWatchedGames(): Promise<WatchedGame[]> {
    const { Game, PairBinding } = this.mongoService.getModels();
    const games = await Game.find({ state: { $in: [...WATCHED_GAME_STATES] } }, { state: 1 }).lean();
    if (games.length === 0) return [];
    const bindings = await PairBinding.find(
      { gameId: { $in: games.map((game) => game._id) } },
      { gameId: 1, pairName: 1, stationName: 1, joined: 1 },
    ).lean();
    return games.map((game) => {
      const gameId = String(game._id);
      return {
        gameId,
        state: game.state as WatchedGame['state'],
        badges: bindings.filter((binding) => String(binding.gameId) === gameId).map(toBoundBadge),
      };
    });
  }

  /** One game's state and bound badges, whatever its state; null when it doesn't exist. */
  async getWatchedGame(gameId: string): Promise<{ gameId: string; state: GameState; badges: BoundBadge[] } | null> {
    const { Game } = this.mongoService.getModels();
    const game = await Game.findById(asObjectId(gameId), { state: 1 }).lean();
    if (!game) return null;
    return { gameId, state: game.state as GameState, badges: await this.getBoundBadges(gameId) };
  }

  /** Badges bound to one game, with their station. */
  async getBoundBadges(gameId: string): Promise<BoundBadge[]> {
    const { PairBinding } = this.mongoService.getModels();
    const bindings = await PairBinding.find(
      { gameId: asObjectId(gameId) },
      { pairName: 1, stationName: 1, joined: 1 },
    ).lean();
    return bindings.map(toBoundBadge);
  }

  /**
   * Where each badge is bound: its game, that game's state and whether it
   * joined. Badges bound to no game are left out (spare-badge check).
   */
  async getBadgeGameBindings(
    badgeNames: string[],
  ): Promise<Map<string, { gameId: string; gameState: GameState | null; joined: boolean }>> {
    const { PairBinding, Game } = this.mongoService.getModels();
    const result = new Map<string, { gameId: string; gameState: GameState | null; joined: boolean }>();
    if (badgeNames.length === 0) return result;
    const bindings = await PairBinding.find(
      { pairName: { $in: badgeNames }, gameId: { $ne: null } },
      { pairName: 1, gameId: 1, joined: 1 },
    ).lean();
    const gameIds = [...new Set(bindings.map((binding) => String(binding.gameId)))];
    const games = gameIds.length
      ? await Game.find({ _id: { $in: gameIds.map((id) => asObjectId(id)) } }, { state: 1 }).lean()
      : [];
    const stateById = new Map(games.map((game) => [String(game._id), game.state as GameState]));
    for (const binding of bindings) {
      const gameId = String(binding.gameId);
      result.set(binding.pairName, {
        gameId,
        gameState: stateById.get(gameId) ?? null,
        joined: binding.joined === true,
      });
    }
    return result;
  }

  /**
   * Move a player from a broken badge to a spare (hardware-failures.md 4.6):
   * the spare takes the broken badge's place (joined, readiness, and its
   * guesses through `replacesBadgeNames`), and the broken badge leaves the
   * game so its faults no longer count. The caller checks the spare first
   * and moves the player binding.
   */
  async swapBadge(input: {
    gameId: string;
    fromBadgeName: string;
    toBadgeName: string;
    toStationName: string;
  }): Promise<{ fromStationName: string }> {
    const { PairBinding } = this.mongoService.getModels();
    const gid = asObjectId(input.gameId);
    return this.withOptionalTransaction(async (session) => {
      const from = await PairBinding.findOne({ gameId: gid, pairName: input.fromBadgeName }, undefined, { session }).lean();
      if (!from) {
        throw new BadgeNotInGameError(`Badge '${input.fromBadgeName}' is not bound to this game.`);
      }
      const replaces = [
        ...new Set([...(from.replacesBadgeNames ?? []), input.fromBadgeName]),
      ].filter((name) => name !== input.toBadgeName);
      await PairBinding.updateOne(
        { pairName: input.toBadgeName },
        {
          $set: {
            stationName: input.toStationName,
            gameId: gid,
            joined: from.joined === true,
            readyForNextQuestion: from.readyForNextQuestion ?? null,
            replacesBadgeNames: replaces,
            updatedAt: new Date(),
          },
          $setOnInsert: { pairName: input.toBadgeName },
        },
        { upsert: true, session },
      );
      await PairBinding.deleteOne({ _id: from._id }, { session });
      return { fromStationName: stationOf(from) };
    });
  }

  /** Remove one badge (its player) from a game; its guesses stay (hardware-failures.md 5.2). */
  async removeBadge(gameId: string, badgeName: string): Promise<{ stationName: string } | null> {
    const { PairBinding } = this.mongoService.getModels();
    const binding = await PairBinding.findOne({ gameId: asObjectId(gameId), pairName: badgeName }).lean();
    if (!binding) return null;
    await PairBinding.deleteOne({ _id: binding._id });
    return { stationName: stationOf(binding) };
  }

  /** Mark a paused game's open faults on this badge as dealt with (swap or removal). */
  async resolvePauseFaults(
    gameId: string,
    badgeName: string,
    resolvedBy: FaultResolution,
    swappedTo?: string,
  ): Promise<GamePause | null> {
    const { Game } = this.mongoService.getModels();
    const game = await Game.findById(asObjectId(gameId), { state: 1, pause: 1 }).lean();
    const pause = game?.state === 'paused' ? pauseFromStored(game.pause as StoredPause) : null;
    if (!game || !pause) return null;
    const faults = pause.faults.map((fault) =>
      fault.badgeName === badgeName && !fault.resolvedBy
        ? { ...fault, resolvedBy, ...(swappedTo ? { swappedTo } : {}) }
        : fault,
    );
    await Game.updateOne(
      { _id: game._id, state: 'paused' },
      { $set: { 'pause.faults': faults.map(pauseFaultToStored) } },
    );
    return { ...pause, faults };
  }

  /**
   * A paused game's stored faults after a new live reading (see
   * `mergePauseFaults`). Returns the stored pause, or null when the game is
   * not paused. Never resumes the game.
   */
  async updatePauseFaults(gameId: string, live: HardwareFault[], now = new Date()): Promise<GamePause | null> {
    const { Game } = this.mongoService.getModels();
    const game = await Game.findById(asObjectId(gameId), { state: 1, pause: 1 }).lean();
    if (!game || game.state !== 'paused') return null;
    const pause = pauseFromStored(game.pause as StoredPause) ?? {
      reason: 'referee' as const,
      at: now.toISOString(),
      faults: [],
    };
    const merged = mergePauseFaults(pause.faults, live, now.toISOString());
    if (!merged) return pause;
    const next = { ...pause, faults: merged };
    await Game.updateOne(
      { _id: game._id, state: 'paused' },
      { $set: { pause: { reason: next.reason, at: new Date(next.at), faults: merged.map(pauseFaultToStored) } } },
    );
    return next;
  }

  /** Player keys (badge names) bound to the game. */
  async getBindingsByGameId(gameId: string): Promise<string[]> {
    const { PairBinding } = this.mongoService.getModels();
    const bindings = await PairBinding.find({ gameId: new Types.ObjectId(gameId) }, { pairName: 1 }).lean();
    return bindings.map((b) => b.pairName);
  }

  /** Controller stations (WS rooms) with at least one player bound to the game. */
  async getStationNamesByGameId(gameId: string): Promise<string[]> {
    const { PairBinding } = this.mongoService.getModels();
    const bindings = await PairBinding.find(
      { gameId: new Types.ObjectId(gameId) },
      { pairName: 1, stationName: 1 },
    ).lean();
    return [...new Set(bindings.map((b) => stationOf(b)))];
  }

  /**
   * A badge that answers is playing: mark its binding joined if the join
   * itself was never recorded (otherwise the round would never auto-close).
   * Returns true when it changed.
   */
  async markJoinedByGuess(gameId: string, badgeName: string): Promise<boolean> {
    const { PairBinding } = this.mongoService.getModels();
    const result = await PairBinding.updateOne(
      { gameId: asObjectId(gameId), pairName: badgeName, joined: { $ne: true } },
      { $set: { joined: true, updatedAt: new Date() } },
    );
    return result.modifiedCount > 0;
  }

  /** Who the open round is waiting for (logging): joined badges, who answered, bound but not joined. */
  async answerStatus(
    gameId: string,
    questionId: string,
  ): Promise<{ joined: string[]; answered: string[]; notJoined: string[] }> {
    const { PairBinding, Guess } = this.mongoService.getModels();
    const [allBindings, allGuesses] = await Promise.all([
      PairBinding.find({ gameId: asObjectId(gameId) }, { pairName: 1, joined: 1, replacesBadgeNames: 1 }).lean(),
      Guess.find({ gameId: asObjectId(gameId), questionId: asObjectId(questionId) }, { pairName: 1 }).lean(),
    ]);
    const { bindings, guesses } = withBadgeAliases(allBindings, allGuesses);
    return {
      joined: bindings.filter((b) => b.joined === true).map((b) => b.pairName),
      answered: [...new Set(guesses.map((g) => g.pairName).filter((name): name is string => Boolean(name)))],
      notJoined: bindings.filter((b) => b.joined !== true).map((b) => b.pairName),
    };
  }

  /**
   * True when every joined player has a Guess for this question. Bound players
   * that never joined (e.g. an unpowered badge) do not hold the question open.
   * No joined players → false (do not auto-close).
   */
  async haveAllJoinedPlayersGuessed(gameId: string, questionId: string): Promise<boolean> {
    const { PairBinding, Guess } = this.mongoService.getModels();
    const joined = await PairBinding.find(
      { gameId: asObjectId(gameId), joined: true },
      { pairName: 1, replacesBadgeNames: 1 },
    ).lean();
    if (joined.length === 0) {
      return false;
    }

    const aliased = withBadgeAliases(
      joined,
      await Guess.find(
        {
          gameId: asObjectId(gameId),
          questionId: asObjectId(questionId),
          pairName: { $in: joined.flatMap((b) => [b.pairName, ...(b.replacesBadgeNames ?? [])]) },
        },
        { pairName: 1 },
      ).lean(),
    );
    const bindings = aliased.bindings;
    const guesses = aliased.guesses;

    const guessedPairs = new Set(
      guesses.map((g) => g.pairName).filter((name): name is string => Boolean(name)),
    );
    return bindings.every((b) => guessedPairs.has(b.pairName));
  }

  /**
   * Build per-player correct/wrong outcomes for a closed question.
   * Includes every joined player plus any player that guessed or tried;
   * `slotLabel: null` means a joined player didn't answer.
   *
   * docs/real-time-game/only-one-correct-answer-option.md:
   * - a badge with only wrong tries (`keepTrying`) shows its last try, wrong (D2)
   * - when the round was won (`Question.wonBy`), a badge that never scanned is
   *   `tooSlow` (orange X); a badge that tried stays wrong (D6)
   */
  async computeQuestionResult(gameId: string, questionId: string): Promise<QuestionResultPayload> {
    const { AnswerOption, Guess, GuessAttempt, PairBinding, Question } = this.mongoService.getModels();

    const correct = await AnswerOption.findOne({
      questionId: asObjectId(questionId),
      isCorrect: true,
    }).lean();
    if (!correct) {
      throw new Error('No correct answer option for question.');
    }

    const [bindings, allGuesses, allAttempts, question] = await Promise.all([
      PairBinding.find(
        { gameId: asObjectId(gameId) },
        { pairName: 1, stationName: 1, joined: 1, replacesBadgeNames: 1 },
      ).lean(),
      Guess.find({ gameId: asObjectId(gameId), questionId: asObjectId(questionId) }).lean(),
      GuessAttempt.find({ gameId: asObjectId(gameId), questionId: asObjectId(questionId) }).lean(),
      Question.findOne({ _id: asObjectId(questionId) }, { wonBy: 1 }).lean(),
    ]);
    const aliased = withBadgeAliases(bindings, allGuesses);
    const guesses = aliased.guesses;
    const attempts = withBadgeAliases(bindings, allAttempts).guesses;

    const guessByPair = new Map<string, string | null>();
    for (const guess of guesses) {
      if (!guess.pairName) continue;
      guessByPair.set(guess.pairName, (guess.slotLabel as string | undefined) ?? null);
    }
    // The last wrong try of each badge, for badges that never found the answer.
    const lastAttemptByPair = new Map<string, { slotLabel: string | null; at: number }>();
    for (const attempt of attempts) {
      if (!attempt.pairName) continue;
      const at = new Date((attempt as unknown as { createdAt?: Date }).createdAt ?? 0).getTime();
      const seen = lastAttemptByPair.get(attempt.pairName);
      if (!seen || at >= seen.at) {
        lastAttemptByPair.set(attempt.pairName, { slotLabel: (attempt.slotLabel as string | undefined) ?? null, at });
      }
    }

    const wonBy = question?.wonBy?.pairName ?? undefined;
    const correctSlotLabel = correct.slotLabel as string;
    const results = playersWhoTookPart(aliased.bindings, [...guesses, ...attempts]).map((player) => {
      const guessed = guessByPair.has(player.pairName);
      const tried = lastAttemptByPair.get(player.pairName);
      const slotLabel = guessed ? (guessByPair.get(player.pairName) ?? null) : (tried?.slotLabel ?? null);
      const tooSlow = wonBy !== undefined && player.pairName !== wonBy && !guessed && !tried;
      return {
        pairName: player.pairName,
        stationName: player.stationName,
        badgeName: player.pairName,
        slotLabel,
        isCorrect: guessed && slotLabel === correctSlotLabel,
        ...(tooSlow ? { tooSlow: true as const } : {}),
      };
    });

    return {
      gameId,
      questionId,
      correctSlotLabel,
      ...(wonBy !== undefined ? { wonBy } : {}),
      results,
    };
  }

  /**
   * Cumulative correct-guess counts per player (badge): every bound player plus
   * any player removed after guessing.
   * Guesses are scoped to `game.startedAt` when present so Play Again does not
   * inflate scores with prior runs.
   */
  async getGameScores(gameId: string): Promise<GameScoresPayload> {
    const { Game, Question, Guess, AnswerOption, PairBinding } = this.mongoService.getModels();

    const game = await Game.findById(asObjectId(gameId)).lean();
    if (!game) {
      throw new Error('Game not found.');
    }

    const total = await Question.countDocuments({ gameId: asObjectId(gameId) });

    const guessFilter: Record<string, unknown> = { gameId: asObjectId(gameId) };
    if (game.startedAt) {
      guessFilter['createdAt'] = { $gte: game.startedAt };
    }

    const bindings = await PairBinding.find(
      { gameId: asObjectId(gameId) },
      { pairName: 1, stationName: 1, replacesBadgeNames: 1 },
    ).lean();
    // A swapped player's guesses on the broken badge count for the spare (hardware-failures.md 4.6).
    const aliased = withBadgeAliases(bindings, await Guess.find(guessFilter).lean());
    const guesses = aliased.guesses;
    const optionIds = [
      ...new Set(
        guesses
          .map((g) => g.answerOptionId)
          .filter((id): id is Types.ObjectId => id != null)
          .map((id) => id.toString()),
      ),
    ];

    const options =
      optionIds.length > 0
        ? await AnswerOption.find({ _id: { $in: optionIds.map((id) => asObjectId(id)) } }).lean()
        : [];
    const correctOptionIds = new Set(
      options.filter((o) => o.isCorrect).map((o) => (o._id as Types.ObjectId).toString()),
    );

    const correctByPair = new Map<string, number>();
    for (const guess of guesses) {
      if (!guess.pairName) continue;
      const optionId = guess.answerOptionId?.toString();
      if (!optionId || !correctOptionIds.has(optionId)) continue;
      correctByPair.set(guess.pairName, (correctByPair.get(guess.pairName) ?? 0) + 1);
    }

    const scores = gamePlayers(aliased.bindings, guesses)
      .map((player) => ({
        pairName: player.pairName,
        stationName: player.stationName,
        badgeName: player.pairName,
        correct: correctByPair.get(player.pairName) ?? 0,
        total,
      }))
      .sort(
        (a, b) =>
          b.correct - a.correct || a.pairName.localeCompare(b.pairName),
      );

    return { gameId, scores };
  }

  /**
   * Game, questions (with `openedAt`) and raw guesses for xAPI export
   * (docs/xAPI/xapi-export-plan.md Step 1b/1c). Guesses are scoped to
   * `game.startedAt` like `getGameScores`, so Play Again doesn't re-export
   * a prior run. Every stored `Guess` has a `pairName` and `slotLabel`
   * (`submitGuess` returns early without creating one otherwise), so guesses
   * missing either are dropped rather than emitted half-formed.
   */
  async getGameExportData(gameId: string): Promise<GameExportData | null> {
    const { Game, Question, AnswerOption, Guess, GuessAttempt } = this.mongoService.getModels();
    const game = await Game.findById(asObjectId(gameId)).lean();
    if (!game) {
      return null;
    }

    const questions = await Question.find({ gameId: asObjectId(gameId) })
      .sort({ sequence: 1 })
      .lean();
    const questionIds = questions.map((q) => q._id as Types.ObjectId);
    const options =
      questionIds.length > 0
        ? await AnswerOption.find({ questionId: { $in: questionIds } }).lean()
        : [];
    const optsByQuestion = new Map<string, typeof options>();
    for (const opt of options) {
      const key = (opt.questionId as Types.ObjectId).toString();
      optsByQuestion.set(key, [...(optsByQuestion.get(key) ?? []), opt]);
    }

    const guessFilter: Record<string, unknown> = { gameId: asObjectId(gameId) };
    if (game.startedAt) {
      guessFilter['createdAt'] = { $gte: game.startedAt };
    }
    const [guesses, attempts] = await Promise.all([
      Guess.find(guessFilter).lean(),
      GuessAttempt.find(guessFilter).lean(),
    ]);
    const exportRow = (row: (typeof guesses)[number] | (typeof attempts)[number]): GameExportGuess[] => {
      if (!row.pairName || !row.slotLabel) return [];
      return [
        {
          id: (row._id as Types.ObjectId).toString(),
          questionId: (row.questionId as Types.ObjectId).toString(),
          badgeName: row.pairName,
          stationName: row.stationName ?? null,
          slotLabel: row.slotLabel as string,
          createdAt: (row as unknown as { createdAt: Date }).createdAt.toISOString(),
        },
      ];
    };

    return {
      id: (game._id as Types.ObjectId).toString(),
      title: game.title,
      kind: (game.kind ?? 'class') as GameKind,
      leitner: game.leitner
        ? {
            playerId: (game.leitner.playerId as Types.ObjectId).toString(),
            book: game.leitner.book,
            chapter: game.leitner.chapter,
          }
        : null,
      state: game.state as GameState,
      startedAt: game.startedAt ? game.startedAt.toISOString() : null,
      endedAt: game.endedAt ? game.endedAt.toISOString() : null,
      questions: questions.map((q) => {
        const qid = (q._id as Types.ObjectId).toString();
        const opts = (optsByQuestion.get(qid) ?? []).slice().sort((a, b) => a.sequence - b.sequence);
        return {
          id: qid,
          text: q.text,
          openedAt: q.openedAt ? q.openedAt.toISOString() : null,
          answerOptions: opts.map((o) => ({
            slotLabel: o.slotLabel as SlotLabel,
            text: o.text,
            isCorrect: o.isCorrect,
          })),
          learning: q.learning
            ? {
                learningObjectId: q.learning.learningObjectId,
                book: q.learning.book,
                sourceRef: q.learning.sourceRef,
                aspect: q.learning.aspect,
                target: q.learning.target,
                native: q.learning.native,
              }
            : null,
        };
      }),
      guesses: guesses.flatMap(exportRow),
      attempts: attempts.flatMap(exportRow),
    };
  }

  async listGames(): Promise<GameSummary[]> {
    const { Game, Question } = this.mongoService.getModels();
    const games = await Game.find({}).sort({ createdAt: -1 }).lean();
    const gameIds = games.map((g) => g._id);

    const counts = await Question.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { gameId: { $in: gameIds } } },
      { $group: { _id: '$gameId', count: { $sum: 1 } } },
    ]);
    const countMap = new Map(counts.map((c) => [c._id.toString(), c.count]));

    return games.map((g) => ({
      id: (g._id as Types.ObjectId).toString(),
      title: g.title,
      state: g.state as GameState,
      kind: (g.kind ?? 'class') as GameKind,
      ...roundSettingsOf(g),
      createdAt: (g as unknown as { createdAt: Date }).createdAt.toISOString(),
      startedAt: g.startedAt ? g.startedAt.toISOString() : null,
      endedAt: g.endedAt ? g.endedAt.toISOString() : null,
      questionCount: countMap.get((g._id as Types.ObjectId).toString()) ?? 0,
    }));
  }

  private async guessCountsByQuestionIds(
    questionIds: Types.ObjectId[],
  ): Promise<Map<string, number>> {
    if (questionIds.length === 0) {
      return new Map();
    }
    const { Guess } = this.mongoService.getModels();
    const rows = await Guess.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { questionId: { $in: questionIds } } },
      { $group: { _id: '$questionId', count: { $sum: 1 } } },
    ]);
    return new Map(rows.map((r) => [r._id.toString(), r.count]));
  }

  async getGameDetail(gameId: string): Promise<GameDetail | null> {
    const { Game, Question, AnswerOption, PairBinding } = this.mongoService.getModels();
    const game = await Game.findById(asObjectId(gameId)).lean();
    if (!game) {
      return null;
    }

    const questions = await Question.find({ gameId: asObjectId(gameId) })
      .sort({ sequence: 1 })
      .lean();
    const questionIds = questions.map((q) => q._id as Types.ObjectId);
    const [allOptions, guessCounts] = await Promise.all([
      AnswerOption.find({ questionId: { $in: questionIds } }).lean(),
      this.guessCountsByQuestionIds(questionIds),
    ]);

    const optsByQuestion = new Map<string, typeof allOptions>();
    for (const opt of allOptions) {
      const key = (opt.questionId as Types.ObjectId).toString();
      const arr = optsByQuestion.get(key) ?? [];
      arr.push(opt);
      optsByQuestion.set(key, arr);
    }

    const boundPairs = await PairBinding.find({ gameId: asObjectId(gameId) }).lean();
    const remixedFromId = game.origin?.remixedFromGameId as Types.ObjectId | null | undefined;
    const remixedFrom = remixedFromId ? await Game.findById(remixedFromId, { title: 1 }).lean() : null;

    return {
      id: (game._id as Types.ObjectId).toString(),
      title: game.title,
      state: game.state as GameState,
      kind: (game.kind ?? 'class') as GameKind,
      ...roundSettingsOf(game),
      leitner: game.leitner
        ? {
            playerId: (game.leitner.playerId as Types.ObjectId).toString(),
            book: game.leitner.book,
            chapter: game.leitner.chapter,
            scope: game.leitner.scope as LeitnerScope,
          }
        : null,
      origin: game.origin
        ? {
            kind: game.origin.kind as GameOrigin['kind'],
            contentSourceId: game.origin.contentSourceId ? (game.origin.contentSourceId as Types.ObjectId).toString() : null,
            draftId: (game.origin.draftId as Types.ObjectId).toString(),
            remixedFromGameId: remixedFromId ? remixedFromId.toString() : null,
            remixedFromTitle: remixedFrom?.title ?? null,
          }
        : null,
      exportError: game.exportError ?? null,
      exportAttemptedAt: game.exportAttemptedAt ? game.exportAttemptedAt.toISOString() : null,
      createdAt: (game as unknown as { createdAt: Date }).createdAt.toISOString(),
      startedAt: game.startedAt ? game.startedAt.toISOString() : null,
      endedAt: game.endedAt ? game.endedAt.toISOString() : null,
      pause: game.state === 'paused' ? pauseFromStored(game.pause as StoredPause) : null,
      questions: questions.map((q) => {
        const qid = (q._id as Types.ObjectId).toString();
        const opts = (optsByQuestion.get(qid) ?? [])
          .slice()
          .sort((a, b) => a.sequence - b.sequence);
        return {
          id: qid,
          text: q.text,
          sequence: q.sequence,
          mode: q.mode as QuestionMode,
          state: q.state,
          closedAt: q.closedAt ? q.closedAt.toISOString() : null,
          guessCount: guessCounts.get(qid) ?? 0,
          wonBy: q.wonBy?.pairName ?? null,
          answerOptions: opts.map((o) => ({
            id: (o._id as Types.ObjectId).toString(),
            slotLabel: o.slotLabel as SlotLabel,
            text: o.text,
            isCorrect: o.isCorrect,
            sequence: o.sequence,
          })),
        };
      }),
      boundPairs: boundPairs.map((bp) => ({
        pairName: bp.pairName,
        stationName: stationOf(bp),
        joined: bp.joined,
        readyForNextQuestion: bp.readyForNextQuestion ?? null,
        controllerId: bp.controllerId ?? undefined,
      })),
    };
  }

  async getQuestionsByGameId(gameId: string): Promise<QuestionDetail[]> {
    const { Question, AnswerOption } = this.mongoService.getModels();
    const questions = await Question.find({ gameId: asObjectId(gameId) })
      .sort({ sequence: 1 })
      .lean();
    const questionIds = questions.map((q) => q._id as Types.ObjectId);
    const [allOptions, guessCounts] = await Promise.all([
      AnswerOption.find({ questionId: { $in: questionIds } }).lean(),
      this.guessCountsByQuestionIds(questionIds),
    ]);

    const optsByQuestion = new Map<string, typeof allOptions>();
    for (const opt of allOptions) {
      const key = (opt.questionId as Types.ObjectId).toString();
      const arr = optsByQuestion.get(key) ?? [];
      arr.push(opt);
      optsByQuestion.set(key, arr);
    }

    return questions.map((q) => {
      const qid = (q._id as Types.ObjectId).toString();
      const opts = (optsByQuestion.get(qid) ?? [])
        .slice()
        .sort((a, b) => a.sequence - b.sequence);
      return {
        id: qid,
        text: q.text,
        sequence: q.sequence,
        mode: q.mode as QuestionMode,
        state: q.state,
        closedAt: q.closedAt ? q.closedAt.toISOString() : null,
        guessCount: guessCounts.get(qid) ?? 0,
        wonBy: q.wonBy?.pairName ?? null,
        answerOptions: opts.map((o) => ({
          id: (o._id as Types.ObjectId).toString(),
          slotLabel: o.slotLabel as SlotLabel,
          text: o.text,
          isCorrect: o.isCorrect,
          sequence: o.sequence,
        })),
      };
    });
  }

  private async withOptionalTransaction<T>(
    fn: (session: ClientSession | undefined) => Promise<T>,
  ): Promise<T> {
    const { Game } = this.mongoService.getModels();
    const session = await Game.db.startSession();
    try {
      session.startTransaction();
      const result = await fn(session);
      await session.commitTransaction();
      return result;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      await session.endSession();
    }
  }
}
