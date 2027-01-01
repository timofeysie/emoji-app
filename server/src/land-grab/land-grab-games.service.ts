import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { LandGrabGame, type LandGrabGameOptions } from './land-grab-game';

/** The one game there is until referees can create them (step 3). */
export const DEV_GAME_ID = 'dev';

/** Every running LandGrab game. In memory only: a restart removes them all. */
@Injectable()
export class LandGrabGamesService implements OnModuleDestroy {
  private readonly games = new Map<string, LandGrabGame>();

  constructor() {
    // Not in production: it has no referee, and names aren't filtered yet.
    if (process.env['NODE_ENV'] !== 'production') {
      this.create({ id: DEV_GAME_ID, name: 'Dev game', autoRun: { startDelayMs: 5_000, restartDelayMs: 10_000 } });
    }
  }

  create(options: LandGrabGameOptions): LandGrabGame {
    if (this.games.has(options.id)) throw new Error(`LandGrab game already exists: ${options.id}`);
    const game = new LandGrabGame(options);
    this.games.set(game.id, game);
    return game;
  }

  get(gameId: string): LandGrabGame | undefined {
    return this.games.get(gameId);
  }

  onModuleDestroy(): void {
    for (const game of this.games.values()) game.dispose();
    this.games.clear();
  }
}
