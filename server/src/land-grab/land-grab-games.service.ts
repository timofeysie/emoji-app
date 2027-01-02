import { randomUUID } from 'crypto';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { GameSummary } from '@emoji-app/land-grab-protocol';
import { LandGrabGame } from './land-grab-game';
import { cleanGameName } from './name-filter';

/** Every LandGrab game. In memory only: a restart removes them all. */
@Injectable()
export class LandGrabGamesService implements OnModuleDestroy {
  private readonly games = new Map<string, LandGrabGame>();

  /** A new game in `ready`. Names can repeat; ids can't be guessed. */
  create(name?: string): LandGrabGame {
    const game = new LandGrabGame({ id: randomUUID(), name: cleanGameName(name) });
    this.games.set(game.id, game);
    return game;
  }

  get(gameId: string): LandGrabGame | undefined {
    return this.games.get(gameId);
  }

  /** Newest first. */
  list(): GameSummary[] {
    return [...this.games.values()].map((game) => game.summary()).reverse();
  }

  /** Close a game and forget it. False if its phase doesn't allow that. */
  close(game: LandGrabGame): boolean {
    if (!game.close()) return false;
    this.games.delete(game.id);
    return true;
  }

  onModuleDestroy(): void {
    for (const game of this.games.values()) game.dispose();
    this.games.clear();
  }
}
