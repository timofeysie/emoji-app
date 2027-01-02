import {
  appendHeadHistory,
  computeTotalScore,
  type AvatarGrid,
  type CellState,
  type ChainMap,
  type Vec2,
} from "@emoji-app/land-grab-core";

/** A player as drawn: on the board, the minimap and the leaderboard. */
export interface BoardPlayer {
  id: string;
  label: string;
  /** Packed `0xRRGGBB`. */
  color: number;
  /** Custom avatar, or `null` for the default one in the player's color. */
  avatar: AvatarGrid | null;
  head: Vec2;
  alive: boolean;
  ownedCount: number;
}

/** Recent head positions per player, which is where their captured-avatar chain sits. */
export type HeadHistory = Record<string, Vec2[]>;

/**
 * Everything needed to draw one tick. Offline practice builds it from the local
 * simulation (`practiceMatch.ts`), and online play from server messages
 * (`online/onlineState.ts`).
 */
export interface BoardView {
  rowCount: number;
  colCount: number;
  grid: CellState[][];
  /** In roster order. */
  players: BoardPlayer[];
  chains: ChainMap;
  headHistory: HeadHistory;
}

/** Add this tick's head positions. Dead players start again from wherever they respawn. */
export function advanceHeadHistory(
  history: HeadHistory,
  players: readonly Pick<BoardPlayer, "id" | "head" | "alive">[],
  chains: ChainMap,
): HeadHistory {
  return Object.fromEntries(
    players.map(({ id, head, alive }) => [
      id,
      alive ? appendHeadHistory(history[id] ?? [], head, (chains[id]?.length ?? 0) + 1) : [],
    ]),
  );
}

/** Players with their live scores, best first. Ties go to more land, then roster order. */
export function rankPlayers(view: BoardView): { player: BoardPlayer; score: number }[] {
  const totalCells = view.rowCount * view.colCount;
  return view.players
    .map((player) => ({
      player,
      score: computeTotalScore(
        player.ownedCount,
        view.chains[player.id]?.length ?? 0,
        totalCells,
        view.players.length,
      ),
    }))
    .sort((a, b) => b.score - a.score || b.player.ownedCount - a.player.ownedCount);
}

export function colorToHex(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}
