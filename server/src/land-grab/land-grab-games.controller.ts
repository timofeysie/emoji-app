import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  BadRequestException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  LAND_GRAB_GAMES_PATH,
  MAX_NAME_LENGTH,
  refereeActionSchema,
  type GameSummary,
  type RefereeAction,
} from '@emoji-app/land-grab-protocol';
import { z } from 'zod';
import { authenticate } from '../auth';
import { RefereeGuard } from '../referee.guard';
import type { LandGrabGame } from './land-grab-game';
import { LandGrabGamesService } from './land-grab-games.service';

/** A blank or missing name means the default one. */
const createSchema = z.object({ name: z.string().trim().max(MAX_NAME_LENGTH).optional() });
const stateSchema = z.object({ action: refereeActionSchema });

const ACTIONS: Record<RefereeAction, (game: LandGrabGame) => boolean> = {
  open: (game) => game.open(),
  cancel: (game) => game.cancel(),
  start: (game) => game.start(),
  end: (game) => game.endRound(),
};

/**
 * The referee's side of LandGrab (docs/landgrab/multiplayer/multiplayer-plan.md,
 * "Referee workflow"). Any signed-in user can run any game. Listing needs no login.
 */
@Controller(LAND_GRAB_GAMES_PATH)
export class LandGrabGamesController {
  constructor(private readonly games: LandGrabGamesService) {}

  /** Games people can see. Signed-in referees also get the ones not open yet. */
  @Get()
  async list(@Headers('authorization') authorization?: string): Promise<{ games: GameSummary[] }> {
    const { ok: isReferee } = await authenticate(authorization);
    return { games: this.games.list().filter((game) => isReferee || game.phase !== 'ready') };
  }

  @Post()
  @UseGuards(RefereeGuard)
  create(@Body() body: unknown): GameSummary {
    const { name } = parse(createSchema, body ?? {});
    return this.games.create(name).summary();
  }

  @Post(':gameId/state')
  @HttpCode(200)
  @UseGuards(RefereeGuard)
  setState(@Param('gameId') gameId: string, @Body() body: unknown): GameSummary {
    const { action } = parse(stateSchema, body);
    const game = this.find(gameId);
    if (!ACTIONS[action](game)) {
      const { phase, playerCount } = game.summary();
      throw new ConflictException({
        error:
          action === 'start' && phase === 'lobby' && playerCount === 0
            ? 'At least one person must join first'
            : `Can't ${action} a game in the ${phase} phase`,
      });
    }
    return game.summary();
  }

  @Delete(':gameId')
  @HttpCode(204)
  @UseGuards(RefereeGuard)
  close(@Param('gameId') gameId: string): void {
    const game = this.find(gameId);
    if (!this.games.close(game)) {
      throw new ConflictException({ error: `Can't close a game in the ${game.summary().phase} phase` });
    }
  }

  @Delete(':gameId/players/:playerId')
  @HttpCode(204)
  @UseGuards(RefereeGuard)
  removePlayer(@Param('gameId') gameId: string, @Param('playerId') playerId: string): void {
    if (!this.find(gameId).removePlayer(playerId)) {
      throw new NotFoundException({ error: 'That player is not in the game' });
    }
  }

  private find(gameId: string): LandGrabGame {
    const game = this.games.get(gameId);
    if (!game) throw new NotFoundException({ error: 'Game not found' });
    return game;
  }
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new BadRequestException({
      error: 'Validation failed',
      details: result.error.issues.map(({ path, message }) => ({ path: path.join('.') || 'root', message })),
    });
  }
  return result.data;
}
