import type { GameDataRepository } from './persistence/game-data.repository';
import type { BadgeStateService } from './badge-state.service';
import { advancesByItself, type RoundFlowService } from './games/round-flow.service';

/**
 * Why a round closed. `first_correct`: a badge's correct scan won the round
 * (`onlyOneCorrect`, docs/real-time-game/only-one-correct-answer-option.md).
 */
export type CloseReason = 'referee' | 'all_pairs_answered' | 'player_removed' | 'first_correct';

/** Closes questions and broadcasts question.closed + question.result. */
export class QuestionCloser {
  constructor(
    private readonly gameDataRepository: GameDataRepository,
    private readonly badgeStateService: BadgeStateService,
    /** Games whose rounds open by themselves (`advancesByItself`) open the next one after the reveal. */
    private readonly roundFlow?: RoundFlowService,
  ) {}

  async closeAndNotify(gameId: string, questionId: string, reason: CloseReason): Promise<void> {
    await this.gameDataRepository.setQuestionState({
      gameId,
      questionId,
      state: 'closed',
    });
    await this.gameDataRepository.resetPairReadiness(gameId);

    const serverTime = new Date().toISOString();
    // Who won (and so who was too slow) comes with the result; both events carry it (D6).
    const result = await this.gameDataRepository.computeQuestionResult(gameId, questionId);
    const wonBy = result.wonBy;
    const stationNames = await this.gameDataRepository.getStationNamesByGameId(gameId);
    const gameDetail = await this.gameDataRepository.getGameDetail(gameId);
    const gameTitle = gameDetail?.title;
    const closedQuestion = gameDetail?.questions.find(
      (question) => question.id === questionId,
    );
    const isFinalRound =
      closedQuestion != null &&
      !gameDetail?.questions.some(
        (question) =>
          question.sequence > closedQuestion.sequence &&
          question.state !== 'archived',
      );
    const questionEvent = {
      type: 'question.closed' as const,
      gameId,
      ...(gameTitle ? { gameTitle } : {}),
      questionId,
      isFinalRound,
      reason,
      ...(wonBy ? { wonBy } : {}),
      // Continuous flow: the next round opens by itself (question.countdown
      // follows), so controllers skip the ready / wait prompt.
      ...(gameDetail && advancesByItself(gameDetail) && this.roundFlow ? { autoNext: true } : {}),
      serverTime,
    };

    console.log(
      `[GAME] server | question_closed | Question closed | questionId=${questionId}${
        gameTitle ? ` game="${gameTitle}"` : ''
      } reason=${reason}${wonBy ? ` wonBy=${wonBy}` : ''}`,
    );

    this.badgeStateService.broadcastDashboard(questionEvent);
    if (stationNames.length > 0) {
      this.badgeStateService.sendToPairNames(stationNames, questionEvent);
    }

    const resultEvent = {
      type: 'question.result' as const,
      ...result,
      serverTime,
    };
    console.log(
      `[GAME] server | question_closed | Question closed | question.result players=${result.results.length} correctSlot=${result.correctSlotLabel}` +
        (wonBy ? ` wonBy=${wonBy}` : '') +
        (result.results.some((row) => row.tooSlow)
          ? ` tooSlow=[${result.results.filter((row) => row.tooSlow).map((row) => row.badgeName).join(',')}]`
          : ''),
    );
    this.badgeStateService.broadcastDashboard(resultEvent);
    if (stationNames.length > 0) {
      this.badgeStateService.sendToPairNames(stationNames, resultEvent);
    }

    this.roundFlow?.onQuestionClosed(gameDetail, isFinalRound);
  }

  /**
   * After players were unbound: close the open question if every remaining
   * joined player has already guessed.
   */
  async closeIfAllAnswered(gameId: string): Promise<boolean> {
    const questionId = await this.gameDataRepository.getOpenQuestionId(gameId);
    if (!questionId) {
      return false;
    }
    if (!(await this.gameDataRepository.haveAllJoinedPlayersGuessed(gameId, questionId))) {
      return false;
    }
    await this.closeAndNotify(gameId, questionId, 'player_removed');
    return true;
  }
}
