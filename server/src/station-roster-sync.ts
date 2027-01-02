import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { BadgeStateService } from './badge-state.service';
import {
  GameDataRepository,
  type StationRosterChange,
} from './persistence/game-data.repository';
import { QuestionCloser } from './question-closer';
import { RoundFlowService } from './games/round-flow.service';

/** Tell dashboards a game's bindings changed so they refetch it. */
export function broadcastBindingsChanged(
  badgeStateService: BadgeStateService,
  change: { gameId: string; stationName?: string; added?: string[]; removed?: string[] },
): void {
  badgeStateService.broadcastDashboard({
    type: 'game.bindings.changed',
    gameId: change.gameId,
    ...(change.stationName ? { stationName: change.stationName } : {}),
    added: change.added ?? [],
    removed: change.removed ?? [],
    serverTime: new Date().toISOString(),
  });
}

/**
 * Send a station the `controller.welcome` snapshot its Zero applies on
 * reconnect (GET /api/pairs/:pairName): game, state, open round and each
 * badge's join. Never throws: a Zero that misses it fetches it on reconnect.
 */
export async function sendBindingSnapshot(
  gameDataRepository: GameDataRepository,
  badgeStateService: BadgeStateService,
  pairName: string,
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  try {
    const snapshot = await gameDataRepository.getBinding(pairName);
    if (!snapshot) {
      return;
    }
    badgeStateService.sendToPairNames([snapshot.stationName], {
      type: 'controller.welcome',
      pairName: snapshot.stationName,
      gameId: snapshot.gameId,
      state: snapshot.state,
      joined: snapshot.joined,
      openQuestionId: snapshot.openQuestionId,
      readyForNextQuestion: snapshot.readyForNextQuestion,
      roundsComplete: snapshot.roundsComplete,
      pauseReason: snapshot.pauseReason,
      players: snapshot.players,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    logger.warn(`Could not send binding snapshot to '${pairName}': ${String(error)}`);
  }
}

/** Log a roster sync and broadcast it when bindings changed. */
export function reportRosterChange(
  badgeStateService: BadgeStateService,
  change: StationRosterChange,
  logger: Pick<Logger, 'log' | 'warn'>,
): void {
  if (change.skipped.length > 0) {
    logger.warn(
      `Station '${change.stationName}' roster names bound to another station were skipped: ${change.skipped.join(', ')}`,
    );
  }
  if (change.added.length === 0 && change.removed.length === 0) {
    return;
  }
  logger.log(
    `Station '${change.stationName}' game=${change.gameId} roster sync added=[${change.added.join(', ')}] removed=[${change.removed.join(', ')}]`,
  );
  broadcastBindingsChanged(badgeStateService, change);
}

/** Keeps each bound station's player bindings in step with its live roster. */
@Injectable()
export class StationRosterSync implements OnModuleInit {
  private readonly logger = new Logger(StationRosterSync.name);

  private readonly questionCloser: QuestionCloser;

  constructor(
    private readonly badgeStateService: BadgeStateService,
    private readonly gameDataRepository: GameDataRepository,
    roundFlow?: RoundFlowService,
  ) {
    this.questionCloser = new QuestionCloser(gameDataRepository, badgeStateService, roundFlow);
  }

  onModuleInit(): void {
    this.badgeStateService.onRosterChanged((stationName, badgeNames) => {
      void this.sync(stationName, badgeNames);
    });
  }

  async sync(stationName: string, badgeNames: string[]): Promise<StationRosterChange[]> {
    try {
      const changes = await this.gameDataRepository.syncStationRoster({ stationName, badgeNames });
      for (const change of changes) {
        reportRosterChange(this.badgeStateService, change, this.logger);
        if (change.removed.length > 0) {
          await this.questionCloser.closeIfAllAnswered(change.gameId);
        }
      }
      return changes;
    } catch (error) {
      this.logger.warn(`Roster sync failed for station '${stationName}': ${String(error)}`);
      return [];
    }
  }
}
