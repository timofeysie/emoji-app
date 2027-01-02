import {
  applyCaptureEvents,
  buildGameRecord,
  clearDeadChains,
  createInitialGameState,
  createReplayLog,
  recordFrame,
  setPlayerFacing,
  stepGame,
  type AvatarGrid,
  type ChainMap,
  type Direction,
  type GameRules,
  type GameState,
  type LandGrabGameRecord,
  type PlayerConfig,
  type ReplayLog,
} from "@emoji-app/land-grab-core";
import { advanceHeadHistory, type BoardView, type HeadHistory } from "./boardView";

/** The person's player id in offline practice. Online, the server gives out ids. */
export const HUMAN_ID = "you";

export interface PracticeMatchOptions {
  rowCount: number;
  colCount: number;
  configs: PlayerConfig[];
  rules: GameRules;
  /** The person's custom avatar. Bots use the default one. */
  avatar: AvatarGrid | null;
}

/** One offline match: runs the rules in the browser, and records the replay. */
export class PracticeMatch {
  readonly replay: ReplayLog;
  private state: GameState;
  private readonly avatar: AvatarGrid | null;
  private chains: ChainMap = {};
  /** Each player's longest chain so far this match. */
  private readonly chainPeaks: Record<string, number> = {};
  private headHistory: HeadHistory = {};

  constructor({ rowCount, colCount, configs, rules, avatar }: PracticeMatchOptions) {
    this.state = createInitialGameState(rowCount, colCount, configs, rules);
    this.avatar = avatar;
    this.replay = createReplayLog(this.state);
    this.followPlayers();
  }

  get finished(): boolean {
    return this.state.winnerId !== null;
  }

  steer(direction: Direction): void {
    setPlayerFacing(this.state, HUMAN_ID, direction);
  }

  /** Play one tick. Does nothing once the match is finished. */
  step(): void {
    if (this.finished) return;
    this.state = stepGame(this.state);
    recordFrame(this.replay, this.state);
    this.followPlayers();
  }

  view(): BoardView {
    const { rowCount, colCount, grid, playerOrder, players } = this.state;
    return {
      rowCount,
      colCount,
      grid,
      players: playerOrder.map((id) => {
        const { label, color, head, alive, ownedCount } = players[id];
        return { id, label, color, head, alive, ownedCount, avatar: id === HUMAN_ID ? this.avatar : null };
      }),
      chains: this.chains,
      headHistory: this.headHistory,
    };
  }

  /** The record of a finished match. Throws if nobody has won yet. */
  record(): LandGrabGameRecord {
    const chainLengths = Object.fromEntries(
      this.state.playerOrder.map((id) => [id, this.chains[id]?.length ?? 0]),
    );
    return buildGameRecord(this.state, { chainPeaks: this.chainPeaks, chainLengths });
  }

  /** Display-only: who trails whom after this tick, and where. */
  private followPlayers(): void {
    const players = this.state.playerOrder.map((id) => this.state.players[id]);
    const alive = new Set(players.filter((player) => player.alive).map((player) => player.id));
    this.chains = clearDeadChains(applyCaptureEvents(this.chains, this.state.captureEvents), alive);
    for (const { id } of players) {
      this.chainPeaks[id] = Math.max(this.chainPeaks[id] ?? 0, this.chains[id]?.length ?? 0);
    }
    this.headHistory = advanceHeadHistory(this.headHistory, players, this.chains);
  }
}
