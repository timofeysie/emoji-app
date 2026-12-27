import { Body, Controller, Delete, Get, Logger, Param, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { BadgeStateService, STATION_LIVE_MS } from './badge-state.service';
import { HardwareWatchService } from './games/hardware-watch.service';
import { RoundFlowService } from './games/round-flow.service';
import { BadgeNotInGameError, GameDataRepository } from './persistence/game-data.repository';
import type { GameState } from './persistence/domain-types';
import { LeitnerBindingError, PlayerRepository } from './persistence/player.repository';
import { QuestionCloser } from './question-closer';
import { RefereeGuard } from './referee.guard';
import { broadcastBindingsChanged, sendBindingSnapshot } from './station-roster-sync';

const objectIdSchema = z.string().regex(/^[a-fA-F0-9]{24}$/, 'must be a 24-char hex ObjectId');

const badgeSwapSchema = z.object({
  fromBadgeName: z.string().min(1),
  toBadgeName: z.string().min(1),
  toStationName: z.string().min(1),
});

/** A badge the referee can move a player to (hardware-failures.md 4.6, step 1). */
export type SpareBadge = { stationName: string; badgeName: string };

/** Games a badge can be swapped or removed in: not over, not still being set up. */
const SWAPPABLE_STATES: GameState[] = ['lobby', 'active', 'paused'];

function log(message: string): void {
  console.log(`[HW] server | ${message}`);
}

/**
 * Badge swaps and removing one player, for the referee's hardware problem
 * dialog (docs/hardware/hardware-failures.md 4.6, 5.2).
 */
@Controller('api')
export class HardwareController {
  private readonly logger = new Logger(HardwareController.name);
  private readonly questionCloser: QuestionCloser;

  constructor(
    private readonly gameDataRepository: GameDataRepository,
    private readonly playerRepository: PlayerRepository,
    private readonly badgeStateService: BadgeStateService,
    private readonly hardwareWatch?: HardwareWatchService,
    roundFlow?: RoundFlowService,
  ) {
    this.questionCloser = new QuestionCloser(gameDataRepository, badgeStateService, roundFlow);
  }

  /** Live badges with a working NFC reader that aren't playing in another game. */
  @Get('games/:gameId/spare-badges')
  @UseGuards(RefereeGuard)
  async getSpareBadges(@Param('gameId') gameId: string, @Res() res: Response): Promise<void> {
    if (!objectIdSchema.safeParse(gameId).success) {
      res.status(400).json({ error: 'Invalid gameId' });
      return;
    }
    try {
      res.status(200).json({ gameId, spares: await this.findSpares(gameId) });
    } catch (error) {
      res.status(500).json({ error: 'Failed to list spare badges', message: String(error) });
    }
  }

  /** Move the player on a broken badge to a spare; the broken badge leaves the game. */
  @Post('games/:gameId/badge-swaps')
  @UseGuards(RefereeGuard)
  async swapBadge(
    @Param('gameId') gameId: string,
    @Body() body: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const parsed = badgeSwapSchema.safeParse(body);
    if (!objectIdSchema.safeParse(gameId).success || !parsed.success) {
      res.status(400).json({ error: 'Validation failed' });
      return;
    }
    const { fromBadgeName, toBadgeName, toStationName } = parsed.data;
    try {
      const game = await this.gameDataRepository.getGameDetail(gameId);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (!SWAPPABLE_STATES.includes(game.state)) {
        res.status(409).json({ error: `A badge can't be swapped in a game that is ${game.state}.` });
        return;
      }
      if (!game.boundPairs.some((pair) => pair.pairName === fromBadgeName)) {
        res.status(404).json({ error: `Badge '${fromBadgeName}' is not bound to this game.` });
        return;
      }
      const spares = await this.findSpares(gameId);
      if (!spares.some((spare) => spare.badgeName === toBadgeName && spare.stationName === toStationName)) {
        res.status(409).json({
          error: `'${toBadgeName}' can't be used as a spare: it must be connected, have a working NFC reader, and not be playing in a game.`,
        });
        return;
      }

      const playerId = await this.playerRepository.findActivePlayerId(gameId, fromBadgeName);
      const { fromStationName } = await this.gameDataRepository.swapBadge({
        gameId,
        fromBadgeName,
        toBadgeName,
        toStationName,
      });
      // The player's xAPI identity follows them: the old binding ends, the spare's starts now.
      const studentId = playerId ?? (game.kind === 'leitner-solo' ? game.leitner?.playerId ?? null : null);
      if (studentId) {
        await this.playerRepository.bindPlayer({
          gameId,
          badgeName: toBadgeName,
          playerId: studentId,
          reason: 'replacement',
        });
      }
      const pause = await this.gameDataRepository.resolvePauseFaults(gameId, fromBadgeName, 'swap', toBadgeName);
      log(`badge swap | gameId=${gameId} from=${fromStationName}/${fromBadgeName} to=${toStationName}/${toBadgeName}`);

      broadcastBindingsChanged(this.badgeStateService, {
        gameId,
        stationName: toStationName,
        added: [toBadgeName],
        removed: [fromBadgeName],
      });
      await this.syncStations([fromStationName, toStationName]);
      res.status(200).json({ ok: true, gameId, fromBadgeName, toBadgeName, toStationName, pause });
    } catch (error) {
      if (error instanceof BadgeNotInGameError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof LeitnerBindingError) {
        res.status(409).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Failed to swap badge', message: String(error) });
    }
  }

  /** Remove one player (badge) from the game; their guesses stay. Not for Leitner games. */
  @Delete('games/:gameId/badges/:badgeName')
  @UseGuards(RefereeGuard)
  async removeBadge(
    @Param('gameId') gameId: string,
    @Param('badgeName') badgeName: string,
    @Res() res: Response,
  ): Promise<void> {
    if (!objectIdSchema.safeParse(gameId).success || !badgeName?.trim()) {
      res.status(400).json({ error: 'Validation failed' });
      return;
    }
    try {
      const game = await this.gameDataRepository.getGameDetail(gameId);
      if (!game) {
        res.status(404).json({ error: 'Game not found' });
        return;
      }
      if (game.kind === 'leitner-solo') {
        // Its only player: removing them leaves nothing to play (hardware-failures.md 5.2).
        res.status(409).json({ error: 'A Leitner game has one player: swap the badge or end the game instead.' });
        return;
      }
      if (!SWAPPABLE_STATES.includes(game.state)) {
        res.status(409).json({ error: `A player can't be removed from a game that is ${game.state}.` });
        return;
      }
      const removed = await this.gameDataRepository.removeBadge(gameId, badgeName);
      if (!removed) {
        res.status(404).json({ error: `Badge '${badgeName}' is not bound to this game.` });
        return;
      }
      await this.playerRepository.unbindPlayer({ gameId, badgeName });
      const pause = await this.gameDataRepository.resolvePauseFaults(gameId, badgeName, 'removed');
      log(`player removed | gameId=${gameId} badge=${removed.stationName}/${badgeName}`);

      broadcastBindingsChanged(this.badgeStateService, {
        gameId,
        stationName: removed.stationName,
        removed: [badgeName],
      });
      await this.syncStations([removed.stationName]);
      // The others may all have answered already.
      await this.questionCloser.closeIfAllAnswered(gameId);
      res.status(200).json({ ok: true, gameId, badgeName, pause });
    } catch (error) {
      res.status(500).json({ error: 'Failed to remove player', message: String(error) });
    }
  }

  /** Each station's Zero re-syncs its badges; the watch drops the faults that left the game. */
  private async syncStations(stationNames: string[]): Promise<void> {
    for (const stationName of new Set(stationNames)) {
      await sendBindingSnapshot(this.gameDataRepository, this.badgeStateService, stationName, this.logger);
    }
    void this.hardwareWatch?.refresh();
  }

  /**
   * Badges that can take a player: connected to a live controller with a
   * working NFC reader, and bound to no game still being played, or to this
   * one without having joined (a station binds its whole roster).
   */
  private async findSpares(gameId: string, now = Date.now()): Promise<SpareBadge[]> {
    const candidates: SpareBadge[] = [];
    for (const station of this.badgeStateService.getStations()) {
      const lastAt = this.badgeStateService.getStationLastStatusAt(station.pairName);
      if (lastAt == null || now - lastAt > STATION_LIVE_MS) continue;
      for (const badge of station.badges) {
        if (badge.bleStatus === 'connected' && badge.nfcStatus === 'ok') {
          candidates.push({ stationName: station.pairName, badgeName: badge.badgeName });
        }
      }
    }
    const bindings = await this.gameDataRepository.getBadgeGameBindings(candidates.map((c) => c.badgeName));
    return candidates.filter(({ badgeName }) => {
      const binding = bindings.get(badgeName);
      if (!binding) return true;
      if (binding.gameId === gameId) return !binding.joined;
      return binding.gameState == null || binding.gameState === 'completed' || binding.gameState === 'cancelled';
    });
  }
}
