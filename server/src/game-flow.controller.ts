import { Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z, ZodError } from 'zod';
import {
  cardSlotProblem,
  GameDataRepository,
  AlreadyAnsweredError,
  GameNotActiveError,
  QuestionNotOpenError,
  RoundAlreadyWonError,
  type HardwareFault,
} from './persistence/game-data.repository';
import type { PauseReason } from './persistence/domain-types';
import { REVEAL_SECONDS } from './persistence/domain-types';
import { learningTagSchema } from './learning/learning-object';
import { BadgeStateService } from './badge-state.service';
import { NfcCardService, shortCardLabel } from './nfc-card.service';
import { QuestionCloser } from './question-closer';
import { advancesByItself, RoundFlowService } from './games/round-flow.service';
import { HardwareWatchService } from './games/hardware-watch.service';
import { broadcastBindingsChanged, reportRosterChange } from './station-roster-sync';
import { GameExportService, type GameExportOutcome } from './xapi/game-export.service';
import { RefereeGuard, refereeUserIdOf, type RefereeRequest } from './referee.guard';

const objectIdSchema = z.string().regex(/^[a-fA-F0-9]{24}$/, 'must be a 24-char hex ObjectId');
const slotLabelSchema = z.enum(['A', 'B', 'C', 'D', 'E']);
const playModeSchema = z.enum(['standard', 'cut-throat']);
const participantRoleSchema = z.enum(['player', 'referee', 'spectator']);
const questionModeSchema = z.enum(['standard', 'cut-throat', 'mixed']);
const questionStateSchema = z.enum(['open', 'closed']);
const gameLifecycleStateSchema = z.enum([
  'draft',
  'ready',
  'lobby',
  'active',
  'paused',
  'completed',
  'cancelled',
]);

/** `createdByUserId` comes from the token (RefereeGuard); a body value is ignored. */
const autoAdvanceSchema = z.boolean();
const revealSecondsSchema = z.number().int().min(REVEAL_SECONDS.min).max(REVEAL_SECONDS.max);

const createGameSchema = z.object({
  title: z.string().min(1),
  /** Off unless asked (docs/hashbrown/creating-games-with-hashbrown-improvements.md, R5). */
  autoAdvance: autoAdvanceSchema.optional(),
  revealSeconds: revealSecondsSchema.optional(),
  /** On unless asked (docs/real-time-game/only-one-correct-answer-option.md, D1). */
  onlyOneCorrect: z.boolean().optional(),
  /** Off unless asked (D2). */
  keepTrying: z.boolean().optional(),
});

/** Improvement 3, R6 and only-one-correct-answer-option.md: any of them. */
const roundSettingsSchema = z
  .object({
    autoAdvance: autoAdvanceSchema.optional(),
    revealSeconds: revealSecondsSchema.optional(),
    onlyOneCorrect: z.boolean().optional(),
    keepTrying: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Send at least one setting: autoAdvance, revealSeconds, onlyOneCorrect or keepTrying',
  });

const addParticipantSchema = z
  .object({
    userId: objectIdSchema,
    role: participantRoleSchema,
    playMode: playModeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.role === 'player' && !value.playMode) {
      ctx.addIssue({
        path: ['playMode'],
        code: z.ZodIssueCode.custom,
        message: 'playMode is required when role is player',
      });
    }
  });

const createNfcCardGroupSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  cards: z
    .array(
      z.object({
        cardUid: z.string().min(1),
        slotLabel: slotLabelSchema,
        displayName: z.string().min(1),
      }),
    )
    .min(1),
});

/** `assignedByUserId` comes from the token (RefereeGuard); a body value is ignored. */
const attachNfcCardGroupSchema = z.object({});

/** `createdByUserId` comes from the token (RefereeGuard); a body value is ignored. */
const createQuestionSchema = z.object({
  gameId: objectIdSchema,
  text: z.string().min(1),
  sequence: z.number().int().positive(),
  mode: questionModeSchema,
  answerOptions: z
    .array(
      z.object({
        text: z.string().min(1),
        sequence: z.number().int().positive(),
        slotLabel: slotLabelSchema,
        isCorrect: z.boolean(),
      }),
    )
    .min(2),
  /** Leitner tag (docs/xAPI/leitner-method.md); class games leave it out. */
  learning: learningTagSchema.optional(),
});

const setQuestionStateSchema = z.object({
  gameId: objectIdSchema,
  state: questionStateSchema,
});

const setGameStateSchema = z.object({
  state: gameLifecycleStateSchema,
  /** Start / Resume with bound badges' hardware faults still open (hardware-failures.md 4.5). */
  ignoreHardware: z.boolean().optional(),
});

const submitGuessSchema = z.object({
  gameId: objectIdSchema,
  questionId: objectIdSchema,
  guesserUserId: objectIdSchema.optional(),
  pairName: z.string().min(1).optional(),
  badgeId: objectIdSchema.optional(),
  badgeName: z.string().min(1).optional(),
  cardUid: z.string().min(1),
  slotLabel: slotLabelSchema.optional(),
});

function getValidationErrors(error: ZodError): Array<{ path: string; message: string }> {
  return error.issues.map((issue) => ({
    path: issue.path.join('.') || 'root',
    message: issue.message,
  }));
}

/** Maps a new game state to the event name sent to bound controllers (Resume sends `game.resumed`). */
const controllerEventForState: Partial<Record<string, string>> = {
  ready: 'game.ready',
  lobby: 'game.opened',
  active: 'game.started',
  paused: 'game.paused',
  completed: 'game.ended',
  cancelled: 'game.ended',
};

@Controller('api')
export class GameFlowController {
  private readonly questionCloser: QuestionCloser;

  constructor(
    private readonly gameDataRepository: GameDataRepository,
    private readonly badgeStateService: BadgeStateService,
    private readonly nfcCardService: NfcCardService,
    private readonly gameExportService: GameExportService,
    private readonly roundFlow?: RoundFlowService,
    private readonly hardwareWatch?: HardwareWatchService,
  ) {
    this.questionCloser = new QuestionCloser(gameDataRepository, badgeStateService, roundFlow);
    // A game whose rounds open by themselves ends after its final round, like End Game.
    roundFlow?.setAutoEnd(async (gameId) => {
      await this.applyGameState(gameId, 'completed');
    });
    // A bound badge's hardware fault pauses an active game (docs/hardware/hardware-failures.md 4.3).
    hardwareWatch?.setAutoPause(async (gameId, faults) => {
      await this.applyGameState(gameId, 'paused', { reason: 'hardware', faults });
    });
  }

  /** Live hardware faults and grace-period warnings of the game's bound badges. */
  @Get('games/:gameId/hardware')
  async getGameHardware(
    @Param('gameId') gameId: string,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    if (!gameIdResult.success) {
      res.status(400).json({ error: 'Invalid gameId', details: getValidationErrors(gameIdResult.error) });
      return;
    }
    try {
      const hardware = this.hardwareWatch
        ? await this.hardwareWatch.getGameHardware(gameId)
        : { faults: [], warnings: [] };
      res.status(200).json({ gameId, ...hardware });
    } catch (error) {
      res.status(500).json({ error: 'Failed to read hardware status', message: String(error) });
    }
  }

  @Get('games')
  async listGames(@Res() res: Response): Promise<void> {
    try {
      const games = await this.gameDataRepository.listGames();
      res.status(200).json({ games });
    } catch (error) {
      res.status(500).json({ error: 'Failed to list games', message: String(error) });
    }
  }

  @Get('games/:gameId')
  async getGameDetail(
    @Param('gameId') gameId: string,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    if (!gameIdResult.success) {
      res.status(400).json({ error: 'Invalid gameId', details: getValidationErrors(gameIdResult.error) });
      return;
    }
    try {
      const game = await this.gameDataRepository.getGameDetail(gameId);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      res.status(200).json(game);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch game', message: String(error) });
    }
  }

  @Get('games/:gameId/play')
  async getGamePlayView(
    @Param('gameId') gameId: string,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    if (!gameIdResult.success) {
      res.status(400).json({
        error: 'Invalid gameId',
        details: getValidationErrors(gameIdResult.error),
      });
      return;
    }
    try {
      const game = await this.gameDataRepository.getGameDetail(gameId);
      if (!game) {
        // A Leitner game is deleted once exported: the student view still shows its results.
        const finished = this.gameExportService.getFinished(gameId);
        if (finished) {
          res.status(410).json({ error: 'Game finished and deleted', finished });
          return;
        }
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      const openQuestion = game.questions.find(
        (question) => question.state === 'open',
      );
      const completedQuestions = game.questions.filter(
        (question) =>
          question.state === 'closed' || question.state === 'scored',
      );
      const previousQuestion =
        completedQuestions
          .filter((question) => question.closedAt)
          .sort(
            (a, b) =>
              Date.parse(b.closedAt ?? '') - Date.parse(a.closedAt ?? ''),
          )[0] ??
        completedQuestions
          .slice()
          .reverse()
          .find((question) => question.guessCount > 0) ??
        completedQuestions.slice().reverse()[0];
      const nextQuestion = previousQuestion
        ? game.questions.find(
            (question) =>
              question.sequence > previousQuestion.sequence &&
              question.state !== 'archived',
          )
        : null;
      const previousChart = previousQuestion
        ? await this.gameDataRepository.getGameGuessChart(gameId)
        : null;
      const previousChartQuestion = previousQuestion
        ? previousChart?.questions.find(
            (question) => question.questionId === previousQuestion.id,
          )
        : undefined;
      res.status(200).json({
        id: game.id,
        title: game.title,
        state: game.state,
        kind: game.kind,
        pause: game.pause,
        // Badges that never joined aren't waited for, so they aren't shown.
        boundPairs: game.boundPairs.filter((pair) => pair.joined).map((pair) => ({
          pairName: pair.pairName,
          stationName: pair.stationName,
          readyForNextQuestion: pair.readyForNextQuestion,
        })),
        totalRounds: game.questions.filter(
          (question) => question.state !== 'archived',
        ).length,
        nextRoundSequence: openQuestion ? null : (nextQuestion?.sequence ?? null),
        // Leitner games: the next round opens by itself (start countdown or after the reveal).
        countdown: openQuestion ? null : (this.roundFlow?.countdown(gameId) ?? null),
        currentQuestion: openQuestion
          ? {
              id: openQuestion.id,
              text: openQuestion.text,
              sequence: openQuestion.sequence,
              answerOptions: openQuestion.answerOptions.map((option) => ({
                id: option.id,
                slotLabel: option.slotLabel,
                text: option.text,
                sequence: option.sequence,
              })),
            }
          : null,
        previousResult: previousQuestion
          ? {
              questionId: previousQuestion.id,
              text: previousQuestion.text,
              sequence: previousQuestion.sequence,
              // The round is closed, so the answer can be shown.
              answerOptions: previousQuestion.answerOptions
                .slice()
                .sort((a, b) => a.sequence - b.sequence)
                .map((option) => ({
                  id: option.id,
                  slotLabel: option.slotLabel,
                  text: option.text,
                  sequence: option.sequence,
                  isCorrect: option.isCorrect,
                })),
              scans: Object.entries(previousChartQuestion?.byPair ?? {}).map(
                ([pairName, scan]) => ({
                  pairName,
                  stationName: previousChart?.pairStations?.[pairName] ?? pairName,
                  cardLabel: scan?.cardLabel ?? null,
                  slotLabel: scan?.slotLabel ?? null,
                  isCorrect: scan?.isCorrect ?? false,
                }),
              ),
            }
          : null,
      });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to fetch game play view',
        message: String(error),
      });
    }
  }

  @Get('games/:gameId/nfc-card-group')
  async getActiveNfcCardGroup(
    @Param('gameId') gameId: string,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    if (!gameIdResult.success) {
      res.status(400).json({ error: 'Invalid gameId', details: getValidationErrors(gameIdResult.error) });
      return;
    }
    try {
      const [group, slotCheck] = await Promise.all([
        this.gameDataRepository.getActiveNfcCardGroupForGame(gameId),
        this.gameDataRepository.getCardSlotCheck(gameId),
      ]);
      res.status(200).json({ group, slotCheck, slotProblem: cardSlotProblem(slotCheck) });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch NFC card group', message: String(error) });
    }
  }

  @Get('games/:gameId/questions')
  async getGameQuestions(
    @Param('gameId') gameId: string,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    if (!gameIdResult.success) {
      res.status(400).json({ error: 'Invalid gameId', details: getValidationErrors(gameIdResult.error) });
      return;
    }
    try {
      const questions = await this.gameDataRepository.getQuestionsByGameId(gameId);
      res.status(200).json({ questions });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch questions', message: String(error) });
    }
  }

  @Get('games/:gameId/scores')
  async getGameScores(
    @Param('gameId') gameId: string,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    if (!gameIdResult.success) {
      res.status(400).json({ error: 'Invalid gameId', details: getValidationErrors(gameIdResult.error) });
      return;
    }
    try {
      const scores = await this.gameDataRepository.getGameScores(gameId);
      res.status(200).json(scores);
    } catch (error) {
      const message = String(error);
      if (message.includes('Game not found')) {
        res.status(404).json({ error: 'Game not found', message });
        return;
      }
      res.status(500).json({ error: 'Failed to fetch scores', message });
    }
  }

  @Get('games/:gameId/guess-chart')
  async getGameGuessChart(
    @Param('gameId') gameId: string,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    if (!gameIdResult.success) {
      res.status(400).json({ error: 'Invalid gameId', details: getValidationErrors(gameIdResult.error) });
      return;
    }
    try {
      const chart = await this.gameDataRepository.getGameGuessChart(gameId);
      const seedByUid = new Map(
        this.nfcCardService.getCards().map((card) => [card.id, card.name]),
      );
      // Prefer Mongo card names; fill gaps from the demo seed (no group assigned).
      for (const question of chart.questions) {
        for (const pairName of chart.pairs) {
          const cell = question.byPair[pairName];
          if (!cell?.cardUid) continue;
          const seedName = seedByUid.get(cell.cardUid);
          if (!seedName) continue;
          if (cell.cardLabel === '-' || cell.cardLabel === cell.slotLabel.toLowerCase()) {
            cell.cardLabel = shortCardLabel(seedName, cell.slotLabel);
          }
        }
      }
      res.status(200).json(chart);
    } catch (error) {
      const message = String(error);
      if (message.includes('Game not found')) {
        res.status(404).json({ error: 'Game not found', message });
        return;
      }
      res.status(500).json({ error: 'Failed to fetch guess chart', message });
    }
  }

  @Post('games')
  @UseGuards(RefereeGuard)
  async createGame(@Body() body: unknown, @Res() res: Response, @Req() req: RefereeRequest): Promise<void> {
    const result = createGameSchema.safeParse(body);
    if (!result.success) {
      res.status(400).json({ error: 'Validation failed', details: getValidationErrors(result.error) });
      return;
    }

    try {
      const gameId = await this.gameDataRepository.createGame({
        ...result.data,
        createdByUserId: refereeUserIdOf(req),
      });
      res.status(201).json({ gameId });
    } catch (error) {
      res.status(500).json({ error: 'Failed to create game', message: String(error) });
    }
  }

  /**
   * A game's round settings (docs/hashbrown/creating-games-with-hashbrown-improvements.md,
   * R6): whether rounds open by themselves, and the answer reveal. Not while
   * the game is active: they take effect at the next Start Game or Resume.
   */
  @Post('games/:gameId/settings')
  @UseGuards(RefereeGuard)
  async setRoundSettings(@Param('gameId') gameId: string, @Body() body: unknown, @Res() res: Response): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    const payloadResult = roundSettingsSchema.safeParse(body);
    if (!gameIdResult.success || !payloadResult.success) {
      const details = [
        ...(!gameIdResult.success ? getValidationErrors(gameIdResult.error) : []),
        ...(!payloadResult.success ? getValidationErrors(payloadResult.error) : []),
      ];
      res.status(400).json({ error: 'Validation failed', details });
      return;
    }
    try {
      const game = await this.gameDataRepository.getGameDetail(gameId);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (game.state === 'active') {
        res.status(409).json({ error: 'Pause the game to change how its rounds open.' });
        return;
      }
      if (game.kind === 'leitner-solo' && payloadResult.data.autoAdvance !== undefined) {
        res.status(400).json({ error: 'Leitner games always open their rounds by themselves.' });
        return;
      }
      if (
        game.kind === 'leitner-solo' &&
        (payloadResult.data.onlyOneCorrect !== undefined || payloadResult.data.keepTrying !== undefined)
      ) {
        res.status(400).json({ error: 'A Leitner game has one player: it has no "only one correct" or "keep trying".' });
        return;
      }
      await this.gameDataRepository.updateRoundSettings(gameId, payloadResult.data);
      const updated = await this.gameDataRepository.getGameDetail(gameId);
      res.status(200).json({
        ok: true,
        autoAdvance: updated?.autoAdvance,
        revealSeconds: updated?.revealSeconds,
        onlyOneCorrect: updated?.onlyOneCorrect,
        keepTrying: updated?.keepTrying,
      });
    } catch (error) {
      res.status(500).json({ error: 'Failed to update the game settings', message: String(error) });
    }
  }

  @Post('games/:gameId/state')
  @UseGuards(RefereeGuard)
  async setGameState(
    @Param('gameId') gameId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    const payloadResult = setGameStateSchema.safeParse(body);
    if (!gameIdResult.success || !payloadResult.success) {
      const details = [
        ...(!gameIdResult.success ? getValidationErrors(gameIdResult.error) : []),
        ...(!payloadResult.success ? getValidationErrors(payloadResult.error) : []),
      ];
      res.status(400).json({ error: 'Validation failed', details });
      return;
    }

    try {
      const { state, ignoreHardware } = payloadResult.data;
      if (state === 'active') {
        // A round no card can answer would never close (docs/hashbrown → Options per question).
        const slotProblem = cardSlotProblem(await this.gameDataRepository.getCardSlotCheck(gameId));
        if (slotProblem) {
          res.status(409).json({ error: slotProblem });
          return;
        }
        // Start / Resume with a broken bound badge: the referee decides (hardware-failures.md 4.5).
        const hardwareFaults = this.hardwareWatch
          ? (await this.hardwareWatch.getGameHardware(gameId, { playing: true })).faults
          : [];
        if (hardwareFaults.length > 0) {
          if (!ignoreHardware) {
            res.status(409).json({
              error: `${hardwareFaults.length === 1 ? 'A badge has' : `${hardwareFaults.length} badges have`} a hardware problem.`,
              hardwareFaults,
            });
            return;
          }
          // These no longer pause it; a new fault still does.
          this.hardwareWatch?.acknowledge(gameId, hardwareFaults);
        }
      }
      const { openedQuestionId, leitnerExport } = await this.applyGameState(gameId, state);
      res.status(200).json({
        ok: true,
        gameId,
        state,
        ...(openedQuestionId ? { openedQuestionId } : {}),
        ...(leitnerExport ? { leitnerExport } : {}),
      });
    } catch (error) {
      res.status(400).json({ error: 'Failed to update game state', message: String(error) });
    }
  }

  /**
   * A game state change and everything that follows it: dashboard and badge
   * events, Start Game's first round, and a Leitner game's export. Used by
   * the referee's buttons and by a Leitner game ending itself.
   */
  private async applyGameState(
    gameId: string,
    state: z.infer<typeof gameLifecycleStateSchema>,
    pause?: { reason: PauseReason; faults: HardwareFault[] },
  ): Promise<{ openedQuestionId: string | null; leitnerExport: Record<string, unknown> | undefined }> {
    // Read before the transition: Play Again / Restart deletes the bindings.
    const stationNames = await this.gameDataRepository.getStationNamesByGameId(gameId);
    const { previousState } = await this.gameDataRepository.setGameState({
      gameId,
      state,
      ...(state === 'paused' && pause ? { pause } : {}),
    });
    const resumed = state === 'active' && previousState === 'paused';

    if (state === 'lobby') {
      // Backstop for missed roster posts: bound stations match their live roster.
      for (const stationName of stationNames) {
        const roster = this.badgeStateService.getStationRoster(stationName);
        if (!roster) continue;
        const changes = await this.gameDataRepository.syncStationRoster({
          stationName,
          badgeNames: roster,
        });
        for (const change of changes) {
          reportRosterChange(this.badgeStateService, change, console);
        }
      }
    } else if (state === 'ready' && stationNames.length > 0) {
      broadcastBindingsChanged(this.badgeStateService, { gameId });
    }

    const serverTime = new Date().toISOString();
    const gameDetail = await this.gameDataRepository.getGameDetail(gameId);
    const gameTitle = gameDetail?.title;

    // Notify dashboard of the state change
    this.badgeStateService.broadcastDashboard({
      type: 'game.state.changed',
      gameId,
      ...(gameTitle ? { gameTitle } : {}),
      state,
      ...(state === 'paused' ? { pause: gameDetail?.pause ?? null } : {}),
      serverTime,
    });

    if (state === 'completed' && stationNames.length > 0) {
      // Enriched per-player game.ended (rank / score / isWinner), ranked
      // across badges, sent to the badge's station room. Ties for first
      // place all get isWinner: true, but a 0-correct field is never a win
      // (solo/all-wrong → rain on the badge, not fireworks).
      const { scores } = await this.gameDataRepository.getGameScores(gameId);
      const topScore = scores.reduce((max, row) => Math.max(max, row.correct), 0);
      for (const row of scores) {
        const rank = scores.filter((other) => other.correct > row.correct).length + 1;
        const isWinner = topScore > 0 && row.correct === topScore;
        console.log(
          `[GAME] server | ${isWinner ? 'winner' : 'loser'} | ${
            isWinner ? 'Game winner' : 'Game loser'
          } | badge=${row.badgeName} station=${row.stationName} rank=${rank} score=${row.correct}`,
        );
        this.badgeStateService.sendToPairNames([row.stationName], {
          type: 'game.ended',
          gameId,
          pairName: row.stationName,
          stationName: row.stationName,
          badgeName: row.badgeName,
          isWinner,
          rank,
          score: row.correct,
          serverTime,
        });
      }
    } else {
      // game.started would reset the round on the Zero; a resumed game carries on where it was.
      const controllerEvent = resumed ? 'game.resumed' : controllerEventForState[state];
      if (controllerEvent && stationNames.length > 0) {
        this.badgeStateService.sendToPairNames(stationNames, {
          type: controllerEvent,
          gameId,
          ...(state === 'paused' ? { reason: pause?.reason ?? 'referee' } : {}),
          serverTime,
        });
      }
    }

    // Start Game → arm NFC: open the next closed question and notify controllers.
    // Without this, devices stay on green "active" and never poll for cards.
    // Games whose rounds open by themselves count down into their first round instead (continuous flow).
    // Resume opens nothing: an open round carries on, and between rounds the referee opens the next.
    let openedQuestionId: string | null = null;
    if (state === 'active' && !resumed && !(gameDetail && advancesByItself(gameDetail) && this.roundFlow)) {
      openedQuestionId = await this.gameDataRepository.openNextQuestionForGame(gameId);
      if (openedQuestionId) {
        const questionEvent = {
          type: 'question.opened' as const,
          gameId,
          ...(gameTitle ? { gameTitle } : {}),
          questionId: openedQuestionId,
          serverTime: new Date().toISOString(),
        };
        console.log(
          `[GAME] server | question_open | Question open | auto on Start Game questionId=${openedQuestionId}${
            gameTitle ? ` game="${gameTitle}"` : ''
          }`,
        );
        this.badgeStateService.broadcastDashboard(questionEvent);
        if (stationNames.length > 0) {
          this.badgeStateService.sendToPairNames(stationNames, questionEvent);
        }
      }
    }

    this.roundFlow?.onGameState(gameDetail, state);
    // Lobby: show faults the bound badges already have; paused: store them. Not awaited:
    // an auto-pause runs inside a watch pass, which would wait on itself.
    void this.hardwareWatch?.refresh();

    // Leitner games export themselves on completion and are deleted when
    // the LRS has everything (docs/xAPI/leitner-method.md → lifecycle).
    const leitnerExport =
      state === 'completed' && gameDetail?.kind === 'leitner-solo' ? await this.autoExport(gameId) : undefined;

    return { openedQuestionId, leitnerExport };
  }

  /** Never fails the state change: a failed export leaves the game pending, with Retry. */
  private async autoExport(gameId: string): Promise<Record<string, unknown>> {
    let outcome: GameExportOutcome;
    try {
      outcome = await this.gameExportService.exportGame(gameId);
    } catch (error) {
      await this.gameDataRepository.recordExportFailure(gameId, String(error)).catch(() => undefined);
      outcome = { ok: false, status: 500, body: { error: 'Export failed', message: String(error) } };
    }
    console.log(
      `[GAME] server | leitner_export | ${outcome.ok ? `exported, deleted=${outcome.deleted}` : `pending (${outcome.status})`} gameId=${gameId}`,
    );
    if (outcome.ok) {
      const leitnerExport = { exported: true, statementsSent: outcome.statementsSent, deleted: outcome.deleted, summary: outcome.summary };
      // Carries the summary: a game that ended by itself has no response to show it from.
      this.badgeStateService.broadcastDashboard({ type: 'game.deleted', gameId, leitnerExport, serverTime: new Date().toISOString() });
      return leitnerExport;
    }
    return { exported: false, status: outcome.status, error: outcome.body };
  }

  @Post('games/:gameId/participants')
  @UseGuards(RefereeGuard)
  async addParticipant(
    @Param('gameId') gameId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    const payloadResult = addParticipantSchema.safeParse(body);
    if (!gameIdResult.success || !payloadResult.success) {
      const details = [
        ...(!gameIdResult.success ? getValidationErrors(gameIdResult.error) : []),
        ...(!payloadResult.success ? getValidationErrors(payloadResult.error) : []),
      ];
      res.status(400).json({ error: 'Validation failed', details });
      return;
    }

    try {
      await this.gameDataRepository.addParticipant({ gameId, ...payloadResult.data });
      res.status(201).json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to add participant', message: String(error) });
    }
  }

  @Post('games/nfc-card-groups')
  @UseGuards(RefereeGuard)
  async createNfcCardGroup(@Body() body: unknown, @Res() res: Response): Promise<void> {
    const result = createNfcCardGroupSchema.safeParse(body);
    if (!result.success) {
      res.status(400).json({ error: 'Validation failed', details: getValidationErrors(result.error) });
      return;
    }

    try {
      // Idempotent: re-posting demo seed cards must not 500 on unique cardUid.
      const groupId = await this.gameDataRepository.ensureNfcCardGroup(result.data);
      res.status(201).json({ groupId });
    } catch (error) {
      res.status(500).json({ error: 'Failed to create NFC card group', message: String(error) });
    }
  }

  /**
   * Ensure the hardcoded Demo Set (from NfcCardService seed) exists and attach
   * it to the game. Preferred referee path — avoids create-then-attach races.
   */
  @Post('games/:gameId/nfc-card-groups/demo')
  @UseGuards(RefereeGuard)
  async assignDemoNfcCardGroup(
    @Param('gameId') gameId: string,
    @Res() res: Response,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    if (!gameIdResult.success) {
      res.status(400).json({ error: 'Invalid gameId', details: getValidationErrors(gameIdResult.error) });
      return;
    }

    const demoGroup = this.nfcCardService.demoGroupInput();
    if (demoGroup.cards.length === 0) {
      res.status(500).json({ error: 'Demo NFC seed has no cards with slotLabel' });
      return;
    }

    try {
      const groupId = await this.gameDataRepository.ensureNfcCardGroup(demoGroup);
      await this.gameDataRepository.assignNfcCardGroupToGame({ gameId, groupId });
      const [group, slotCheck] = await Promise.all([
        this.gameDataRepository.getActiveNfcCardGroupForGame(gameId),
        this.gameDataRepository.getCardSlotCheck(gameId),
      ]);
      res.status(200).json({ group, slotCheck, slotProblem: cardSlotProblem(slotCheck) });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to assign demo NFC card group',
        message: String(error),
      });
    }
  }

  @Post('games/:gameId/nfc-card-groups/:groupId/attach')
  @UseGuards(RefereeGuard)
  async attachNfcCardGroup(
    @Param('gameId') gameId: string,
    @Param('groupId') groupId: string,
    @Body() body: unknown,
    @Res() res: Response,
    @Req() req: RefereeRequest,
  ): Promise<void> {
    const gameIdResult = objectIdSchema.safeParse(gameId);
    const groupIdResult = objectIdSchema.safeParse(groupId);
    const payloadResult = attachNfcCardGroupSchema.safeParse(body);
    if (!gameIdResult.success || !groupIdResult.success || !payloadResult.success) {
      const details = [
        ...(!gameIdResult.success ? getValidationErrors(gameIdResult.error) : []),
        ...(!groupIdResult.success ? getValidationErrors(groupIdResult.error) : []),
        ...(!payloadResult.success ? getValidationErrors(payloadResult.error) : []),
      ];
      res.status(400).json({ error: 'Validation failed', details });
      return;
    }

    try {
      await this.gameDataRepository.assignNfcCardGroupToGame({
        gameId,
        groupId,
        assignedByUserId: refereeUserIdOf(req),
      });
      res.status(201).json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to attach NFC card group', message: String(error) });
    }
  }

  @Post('questions')
  @UseGuards(RefereeGuard)
  async createQuestion(@Body() body: unknown, @Res() res: Response, @Req() req: RefereeRequest): Promise<void> {
    const result = createQuestionSchema.safeParse(body);
    if (!result.success) {
      res.status(400).json({ error: 'Validation failed', details: getValidationErrors(result.error) });
      return;
    }

    try {
      const questionId = await this.gameDataRepository.createQuestionWithOptions({
        ...result.data,
        createdByUserId: refereeUserIdOf(req),
      });
      res.status(201).json({ questionId });
    } catch (error) {
      res.status(500).json({ error: 'Failed to create question', message: String(error) });
    }
  }

  @Post('questions/:questionId/state')
  @UseGuards(RefereeGuard)
  async setQuestionState(
    @Param('questionId') questionId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const questionIdResult = objectIdSchema.safeParse(questionId);
    const payloadResult = setQuestionStateSchema.safeParse(body);
    if (!questionIdResult.success || !payloadResult.success) {
      const details = [
        ...(!questionIdResult.success ? getValidationErrors(questionIdResult.error) : []),
        ...(!payloadResult.success ? getValidationErrors(payloadResult.error) : []),
      ];
      res.status(400).json({ error: 'Validation failed', details });
      return;
    }

    try {
      const { gameId, state } = payloadResult.data;

      if (state === 'closed') {
        await this.questionCloser.closeAndNotify(gameId, questionId, 'referee');
        res.status(200).json({ ok: true });
        return;
      }

      // Opening a round would arm the badges of a paused game.
      if ((await this.gameDataRepository.getGameDetail(gameId))?.state === 'paused') {
        res.status(409).json({ error: 'The game is paused; resume it before opening a round.' });
        return;
      }

      // One round at a time: two open rounds leave guesses ambiguous and stall
      // the Leitner auto-advance, which only opens a round when none is open.
      const openQuestionId = await this.gameDataRepository.getOpenQuestionId(gameId);
      if (openQuestionId && openQuestionId !== questionId) {
        res.status(409).json({ error: 'Another round is already open; close it first.', openQuestionId });
        return;
      }
      // The referee opened a round by hand: drop any pending Leitner countdown.
      this.roundFlow?.cancel(gameId);

      await this.gameDataRepository.setQuestionState({
        gameId,
        questionId,
        state,
      });

      const serverTime = new Date().toISOString();
      const stationNames = await this.gameDataRepository.getStationNamesByGameId(gameId);
      const gameDetail = await this.gameDataRepository.getGameDetail(gameId);
      const gameTitle = gameDetail?.title;
      const questionEvent = {
        type: 'question.opened' as const,
        gameId,
        ...(gameTitle ? { gameTitle } : {}),
        questionId,
        serverTime,
      };

      console.log(
        `[GAME] server | question_open | Question open | questionId=${questionId}${
          gameTitle ? ` game="${gameTitle}"` : ''
        }`,
      );

      this.badgeStateService.broadcastDashboard(questionEvent);
      if (stationNames.length > 0) {
        this.badgeStateService.sendToPairNames(stationNames, questionEvent);
      }

      res.status(200).json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to update question state', message: String(error) });
    }
  }

  @Post('guesses')
  async submitGuess(@Body() body: unknown, @Res() res: Response): Promise<void> {
    const result = submitGuessSchema.safeParse(body);
    if (!result.success) {
      const details = getValidationErrors(result.error);
      console.log(
        `[GAME] server | guess_rejected | HTTP 400 validation ${details.map((d) => `${d.path}: ${d.message}`).join('; ')}`,
      );
      res.status(400).json({ error: 'Validation failed', details });
      return;
    }

    let outcome: Awaited<ReturnType<GameDataRepository['submitGuess']>>;
    let cardLabel: string;
    try {
      outcome = await this.gameDataRepository.submitGuess(result.data);

      const { gameId, questionId, pairName, badgeId, cardUid } = result.data;
      // The scanning badge is the player; Mode 1 sends no badgeName.
      const badgeName = result.data.badgeName ?? pairName;
      const seedCard = cardUid ? this.nfcCardService.findByUid(cardUid) : undefined;
      cardLabel = seedCard
        ? shortCardLabel(seedCard.name, outcome.slotLabel)
        : outcome.cardLabel;
      this.badgeStateService.broadcastDashboard({
        type: 'nfc.tagged',
        gameId,
        ...(outcome.gameTitle ? { gameTitle: outcome.gameTitle } : {}),
        questionId,
        ...(pairName ? { pairName, stationName: pairName } : {}),
        ...(badgeId ? { badgeId } : {}),
        ...(badgeName ? { badgeName } : {}),
        ...(cardUid ? { cardUid } : {}),
        slotLabel: outcome.slotLabel ?? undefined,
        cardLabel,
        isCorrect: outcome.isCorrect,
        ...(outcome.canRetry ? { canRetry: true } : {}),
        serverTime: new Date().toISOString(),
      });
    } catch (error) {
      // A late scan for a won or closed round is normal play, not a fault
      // (docs/real-time-game/only-one-correct-answer-option.md, D4).
      const code =
        error instanceof RoundAlreadyWonError ? 'round_won' : error instanceof QuestionNotOpenError ? 'round_closed' : undefined;
      const status =
        error instanceof GameNotActiveError || error instanceof AlreadyAnsweredError || code !== undefined ? 409 : 400;
      const { gameId, questionId, pairName, badgeName, cardUid, slotLabel } = result.data;
      console.log(
        `[GAME] server | guess_rejected | HTTP ${status} gameId=${gameId} questionId=${questionId} ` +
          `station=${pairName ?? '-'} badge=${badgeName ?? '-'} card=${cardUid ?? '-'} slot=${slotLabel ?? '-'} ` +
          (code ? `code=${code} ` : '') +
          `reason=${error instanceof Error ? error.message : String(error)}`,
      );
      res.status(status).json({
        error: 'Failed to submit guess',
        ...(code ? { code } : {}),
        ...(error instanceof RoundAlreadyWonError && error.wonBy ? { wonBy: error.wonBy } : {}),
        message: String(error),
      });
      return;
    }

    // A stored guess is authoritative. Reply before auto-closing so controllers
    // receive isCorrect without waiting for question-close database work/events.
    res.status(201).json({ ...outcome, cardLabel });

    const { gameId, questionId } = result.data;
    const guessBadge = result.data.badgeName ?? result.data.pairName;
    try {
      // Answering (or trying) proves the badge is playing, even if its join never arrived.
      const scanned = Boolean(outcome.guessId || outcome.attemptId);
      if (scanned && guessBadge && (await this.gameDataRepository.markJoinedByGuess(gameId, guessBadge))) {
        console.log(`[GAME] server | joined_by_guess | badge=${guessBadge} gameId=${gameId} (no join was recorded)`);
        this.badgeStateService.broadcastDashboard({
          type: 'controller.joined',
          gameId,
          pairName: result.data.pairName,
          badgeName: guessBadge,
          serverTime: new Date().toISOString(),
        });
      }
      if (outcome.wonRound) {
        // Only one correct: the first correct scan ends the round (D5).
        await this.questionCloser.closeAndNotify(gameId, questionId, 'first_correct');
      } else if (
        // Last joined player to answer → close so badges leave NFC-armed state.
        // A keep-trying try is no answer (`guessId` empty), so it never closes.
        outcome.guessId &&
        (await this.gameDataRepository.haveAllJoinedPlayersGuessed(gameId, questionId))
      ) {
        await this.questionCloser.closeAndNotify(gameId, questionId, 'all_pairs_answered');
      } else if (scanned) {
        const status = await this.gameDataRepository.answerStatus(gameId, questionId);
        const waitingFor = status.joined.filter((badge) => !status.answered.includes(badge));
        console.log(
          `[GAME] server | round_waiting | questionId=${questionId} gameId=${gameId} answered=[${status.answered.join(',')}] ` +
            `waitingFor=[${waitingFor.join(',')}] notJoined=[${status.notJoined.join(',')}]` +
            (status.joined.length === 0 ? ' (no joined badges: the round only closes by hand)' : ''),
        );
      }
    } catch (error) {
      // The successful response has already been sent. Closing failures must not
      // turn a persisted correct guess into an HTTP error on the controller.
      console.error(
        `[GAME] server | auto-close failed | gameId=${gameId} questionId=${questionId}`,
        error,
      );
    }
  }
}
