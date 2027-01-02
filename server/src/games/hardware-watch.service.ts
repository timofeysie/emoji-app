import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BadgeStateService, STATION_LIVE_MS, type StatusDto } from '../badge-state.service';
import {
  GameDataRepository,
  hardwareFaultKey,
  type BoundBadge,
  type HardwareFault,
  type WatchedGame,
} from '../persistence/game-data.repository';

/** A dropped link is a warning this long before it becomes a `badge-lost` fault. */
export const BADGE_LOST_GRACE_MS = 5_000;
/** How often stale stations (`controller-lost`) and new bindings are checked; they produce no event. */
export const HARDWARE_TICK_MS = 10_000;

/** A badge in its grace period: orange, not yet a fault (hardware-failures.md 4.2). */
export type HardwareWarning = {
  kind: 'badge-link-dropping';
  stationName: string;
  badgeName: string;
  /** Server ISO time the link dropped. */
  since: string;
};

export type GameHardware = { faults: HardwareFault[]; warnings: HardwareWarning[] };

/** Pauses an active game for its faults; set by GameFlowController, which owns state changes. */
export type HardwareAutoPause = (gameId: string, faults: HardwareFault[]) => Promise<void>;

type DroppedLink = {
  droppedAt: number;
  /** The grace period ran out with the link still down. */
  lost: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

type GameSeen = { state: WatchedGame['state']; faultSig: string };

function badgeKey(stationName: string, badgeName: string): string {
  return `${stationName}|${badgeName}`;
}

/**
 * The badges whose faults count: in the lobby every bound badge (the referee
 * fixes them before anyone joins); once playing only badges that joined, so a
 * slot that never joined never pauses the game.
 */
export function badgesThatCount(state: string, badges: BoundBadge[]): BoundBadge[] {
  return state === 'lobby' ? badges : badges.filter((badge) => badge.joined);
}

function log(message: string): void {
  console.log(`[HW] server | ${message}`);
}

/** Changes that can change a fault: the link, the NFC reader, or a station coming back. */
function healthChanged(previous: StatusDto | null, status: StatusDto): boolean {
  if (!previous) return true;
  if (previous.bleStatus !== status.bleStatus) return true;
  if ((previous.nfcStatus ?? 'unknown') !== (status.nfcStatus ?? 'unknown')) return true;
  if ((previous.nfcError ?? '') !== (status.nfcError ?? '')) return true;
  const previousAt = new Date(previous.timestamp).getTime();
  return Number.isNaN(previousAt) || new Date(status.timestamp).getTime() - previousAt > STATION_LIVE_MS;
}

/**
 * Turns badge status into hardware faults for the games the badge is bound
 * to (docs/hardware/hardware-failures.md 4.2): an active game pauses, a
 * lobby or paused game tells the referee. Only bound badges count, and
 * `unknown` NFC is never a fault. It never resumes a game.
 *
 * One pass (`refresh`) looks at every game in the lobby, being played or
 * paused. It runs when a badge's health changes, after a game state change,
 * and every 10 s (a stale station and a new binding produce no event).
 * Drop times and warnings live in memory.
 */
@Injectable()
export class HardwareWatchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HardwareWatchService.name);
  private readonly dropped = new Map<string, DroppedLink>();
  /** First time each live fault was seen, so `detectedAt` stays put. */
  private readonly detectedAt = new Map<string, string>();
  private readonly seen = new Map<string, GameSeen>();
  /** Faults the referee started or resumed anyway with; only other faults pause the game again. */
  private readonly acknowledged = new Map<string, Set<string>>();
  private autoPause: HardwareAutoPause | null = null;
  private queue: Promise<void> = Promise.resolve();
  private tick: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly gameDataRepository: GameDataRepository,
    private readonly badgeStateService: BadgeStateService,
  ) {}

  onModuleInit(): void {
    this.badgeStateService.onSlotStatusChanged((change) => this.onSlotStatus(change));
    this.tick = setInterval(() => void this.refresh(), HARDWARE_TICK_MS);
    this.tick.unref?.();
  }

  onModuleDestroy(): void {
    if (this.tick) clearInterval(this.tick);
    for (const link of this.dropped.values()) {
      if (link.timer) clearTimeout(link.timer);
    }
    this.dropped.clear();
  }

  setAutoPause(autoPause: HardwareAutoPause): void {
    this.autoPause = autoPause;
  }

  /** Called for every status post of a slot. */
  onSlotStatus(change: {
    stationName: string;
    badgeName: string;
    status: StatusDto;
    previous: StatusDto | null;
  }): void {
    const { stationName, badgeName, status, previous } = change;
    const key = badgeKey(stationName, badgeName);
    const link = this.dropped.get(key);
    if (status.bleStatus === 'connected') {
      if (link) {
        if (link.timer) clearTimeout(link.timer);
        this.dropped.delete(key);
        log(`link back | station=${stationName} badge=${badgeName}`);
      }
    } else if (!link && previous?.bleStatus === 'connected') {
      // Only a badge that was connected can be lost; one that never came up isn't playing.
      const dropped: DroppedLink = { droppedAt: Date.now(), lost: false, timer: null };
      dropped.timer = setTimeout(() => {
        dropped.lost = true;
        dropped.timer = null;
        log(`badge lost | station=${stationName} badge=${badgeName}`);
        void this.refresh();
      }, BADGE_LOST_GRACE_MS);
      this.dropped.set(key, dropped);
      log(`link dropping | station=${stationName} badge=${badgeName} ble=${status.bleStatus}`);
    }
    if (healthChanged(previous, status)) {
      void this.refresh();
    }
  }

  /**
   * "Start anyway" / "Resume anyway": these faults no longer pause the game.
   * A fault that clears and comes back pauses it again.
   */
  acknowledge(gameId: string, faults: HardwareFault[]): void {
    this.acknowledged.set(gameId, new Set(faults.map(hardwareFaultKey)));
  }

  /**
   * Live faults and warnings for one game's badges that count
   * (`badgesThatCount`). `playing: true` counts as a game being played
   * whatever its state: Start and Resume check only badges that joined.
   */
  async getGameHardware(gameId: string, options: { playing?: boolean } = {}): Promise<GameHardware> {
    const game = await this.gameDataRepository.getWatchedGame(gameId);
    if (!game) return { faults: [], warnings: [] };
    const state = options.playing ? 'active' : game.state;
    return this.hardwareOf(badgesThatCount(state, game.badges), Date.now());
  }

  /** One pass over every watched game; passes run one at a time. */
  refresh(): Promise<void> {
    const run = this.queue.then(() => this.evaluateAll()).catch((error: unknown) => {
      this.logger.error(`hardware watch failed: ${String(error)}`);
    });
    this.queue = run;
    return run;
  }

  private async evaluateAll(): Promise<void> {
    const games = await this.gameDataRepository.listWatchedGames();
    const now = Date.now();
    const liveFaultKeys = new Set<string>();
    for (const game of games) {
      const hardware = this.hardwareOf(badgesThatCount(game.state, game.badges), now);
      for (const fault of hardware.faults) liveFaultKeys.add(hardwareFaultKey(fault));
      await this.evaluateGame(game, hardware);
    }
    const watched = new Set(games.map((game) => game.gameId));
    for (const gameId of [...this.seen.keys()]) {
      if (!watched.has(gameId)) this.seen.delete(gameId);
    }
    for (const gameId of [...this.acknowledged.keys()]) {
      if (!watched.has(gameId)) this.acknowledged.delete(gameId);
    }
    // A fault that cleared and comes back later is a new one.
    for (const key of [...this.detectedAt.keys()]) {
      if (!liveFaultKeys.has(key)) this.detectedAt.delete(key);
    }
  }

  private async evaluateGame(game: WatchedGame, hardware: GameHardware): Promise<void> {
    const { gameId } = game;
    let state = game.state;
    const previous = this.seen.get(gameId);
    const faultSig = JSON.stringify([
      hardware.faults.map((fault) => [hardwareFaultKey(fault), fault.detail ?? '']),
      hardware.warnings.map((warning) => badgeKey(warning.stationName, warning.badgeName)),
    ]);

    const liveKeys = new Set(hardware.faults.map(hardwareFaultKey));
    const acknowledged = this.acknowledged.get(gameId);
    if (acknowledged) {
      for (const key of [...acknowledged]) {
        if (!liveKeys.has(key)) acknowledged.delete(key);
      }
    }
    const pausing = hardware.faults.filter((fault) => !acknowledged?.has(hardwareFaultKey(fault)));

    if (state === 'active' && pausing.length > 0 && this.autoPause) {
      log(
        `pausing | gameId=${gameId} faults=${hardware.faults
          .map((fault) => `${fault.kind}:${fault.stationName}/${fault.badgeName}${fault.detail ? `(${fault.detail})` : ''}`)
          .join(',')}`,
      );
      try {
        await this.autoPause(gameId, hardware.faults);
        state = 'paused';
      } catch (error) {
        // Another state change won the race (e.g. the referee ended the game).
        this.logger.warn(`auto-pause failed for ${gameId}: ${String(error)}`);
      }
    } else if (state === 'paused' && (previous?.state !== 'paused' || previous.faultSig !== faultSig)) {
      // Keeps the stored faults current: new ones added, fixed ones marked. Never resumes.
      await this.gameDataRepository.updatePauseFaults(gameId, hardware.faults);
    }

    const emptySig = JSON.stringify([[], []]);
    if ((previous?.faultSig ?? emptySig) !== faultSig) {
      this.badgeStateService.broadcastDashboard({
        type: 'game.hardware.changed',
        gameId,
        faults: hardware.faults,
        warnings: hardware.warnings,
        serverTime: new Date().toISOString(),
      });
    }
    this.seen.set(gameId, { state, faultSig });
  }

  private hardwareOf(badges: BoundBadge[], now: number): GameHardware {
    const faults: HardwareFault[] = [];
    const warnings: HardwareWarning[] = [];
    for (const { stationName, badgeName } of badges) {
      const fault = this.faultOf(stationName, badgeName, now);
      if (fault) {
        faults.push(fault);
        continue;
      }
      const link = this.dropped.get(badgeKey(stationName, badgeName));
      if (link && !link.lost) {
        warnings.push({
          kind: 'badge-link-dropping',
          stationName,
          badgeName,
          since: new Date(link.droppedAt).toISOString(),
        });
      }
    }
    return { faults, warnings };
  }

  /** The badge's worst live fault: a lost controller hides everything its old status said. */
  private faultOf(stationName: string, badgeName: string, now: number): HardwareFault | null {
    const lastAt = this.badgeStateService.getStationLastStatusAt(stationName);
    // A station not seen since the server started is not a fault: it has had no chance to report.
    if (lastAt != null && now - lastAt > STATION_LIVE_MS) {
      return this.withDetectedAt({ kind: 'controller-lost', stationName, badgeName });
    }
    if (this.dropped.get(badgeKey(stationName, badgeName))?.lost) {
      return this.withDetectedAt({ kind: 'badge-lost', stationName, badgeName });
    }
    const status = this.badgeStateService.getSlotStatus(stationName, badgeName);
    if (status?.bleStatus === 'connected' && (status.nfcStatus === 'failed' || status.nfcStatus === 'missing')) {
      return this.withDetectedAt({
        kind: `nfc-${status.nfcStatus}`,
        stationName,
        badgeName,
        ...(status.nfcError ? { detail: status.nfcError } : {}),
      });
    }
    return null;
  }

  private withDetectedAt(fault: Omit<HardwareFault, 'detectedAt'>): HardwareFault {
    const key = hardwareFaultKey(fault);
    let detectedAt = this.detectedAt.get(key);
    if (!detectedAt) {
      detectedAt = new Date().toISOString();
      this.detectedAt.set(key, detectedAt);
    }
    return { ...fault, detectedAt };
  }
}
