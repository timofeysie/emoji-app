import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  BluetoothOff,
  BluetoothSearching,
  CheckCircle2,
  CreditCard,
  HelpCircle,
  Loader2,
  Nfc,
  Plus,
  RefreshCw,
  Unplug,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '../../shared/button';
import { Input } from '../../shared/input';
import { TextReveal } from '../../shared/text-reveal';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../shared/select';
import { cn } from '../../shared/utils';
import {
  gameLogRef,
  logFromServerGameState,
  logGameState,
} from '../../shared/game-state-log';
import {
  BADGE_HEALTH_NAME_CLASS,
  badgeHealthTitle,
  connectedSlotCount,
  isLiveConnected,
  isStationLive,
  sortedStations,
  stationsFromSnapshot,
  type BadgeHealth,
  type BadgesSnapshotResponse,
} from '../badge-stations';
import {
  badgeHealthInGame,
  faultKey,
  type GamePause,
  type HardwareFault,
} from '../hardware-faults';
import { HardwareProblemDialog } from './HardwareProblemDialog';
import { useGameHardware } from './useGameHardware';
import type { GameKind, LeitnerExportResult } from '../leitner';
import { authFetch } from '../../auth/authFetch';

const chipSpring = { type: 'spring' as const, stiffness: 420, damping: 28 };

type GameState =
  | 'draft'
  | 'ready'
  | 'lobby'
  | 'active'
  | 'paused'
  | 'completed'
  | 'cancelled';

/** One player (badge); `stationName` is its controller (absent on older servers). */
type BoundPair = {
  pairName: string;
  stationName?: string;
  joined: boolean;
  readyForNextQuestion: boolean | null;
  controllerId?: string;
};

type GameDetail = {
  id: string;
  title: string;
  state: GameState;
  /** Absent on older servers: a class game. */
  kind?: GameKind;
  boundPairs: BoundPair[];
  questions: Array<{ state: string; closedAt?: string | null }>;
  /** Why the game is paused (hardware-failures.md 4.3); absent on older servers. */
  pause?: GamePause | null;
};

/** A live station; binding it binds every badge as a player. `total` > 1 for a multi-badge roster. */
type KnownPair = {
  pairName: string;
  connected: number;
  total: number;
  /** The controller posted status recently. */
  live: boolean;
  connectedBadges: string[];
};

/** Overrides the join / ready state when the player cannot take part. */
type ChipConnection = 'offline' | 'not_connected' | null;

function badgeCountLabel(known: KnownPair | undefined): string | null {
  return known && known.total > 1 ? `${known.connected}/${known.total} badges` : null;
}

function chipConnection(known: KnownPair | undefined, badgeName: string): ChipConnection {
  if (!known?.live) return 'offline';
  return known.connectedBadges.includes(badgeName) ? null : 'not_connected';
}

type LifecycleButton = {
  label: string;
  targetState: GameState;
  variant?: 'default' | 'secondary' | 'destructive' | 'outline';
};

const LIFECYCLE_BUTTONS: Record<GameState, LifecycleButton[]> = {
  // draft → ready happens automatically when GameDetailView opens
  draft: [],
  ready: [{ label: 'Open for Joining', targetState: 'lobby' }],
  lobby: [
    { label: 'Start Game', targetState: 'active' },
    { label: 'Cancel', targetState: 'cancelled', variant: 'outline' },
  ],
  active: [
    { label: 'End Game', targetState: 'completed' },
    { label: 'Pause', targetState: 'paused', variant: 'outline' },
  ],
  paused: [
    { label: 'Resume', targetState: 'active' },
    { label: 'Cancel', targetState: 'cancelled', variant: 'outline' },
  ],
  completed: [{ label: 'Play Again', targetState: 'ready' }],
  cancelled: [{ label: 'Restart',    targetState: 'ready' }],
};

/** Leitner games are single-use (L8): no Play Again / Restart; the server rejects them too. */
function lifecycleButtonsFor(game: GameDetail): LifecycleButton[] {
  const buttons = LIFECYCLE_BUTTONS[game.state] ?? [];
  if (game.kind !== 'leitner-solo') return buttons;
  return buttons.filter((btn) => btn.targetState !== 'ready');
}

export function GameRefereePanel({
  game,
  onRefresh,
  onLeitnerExport,
}: {
  game: GameDetail;
  onRefresh: () => void;
  /** A Leitner game's completion response: exported and deleted, or pending export. */
  onLeitnerExport?: (result: LeitnerExportResult) => void;
}) {
  const [pairName, setPairName] = useState('');
  const [selectedInvite, setSelectedInvite] = useState<string>('');
  const [bindLoading, setBindLoading] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);
  const [lifecycleLoading, setLifecycleLoading] = useState<string | null>(null);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);

  // Hardware faults of the bound badges (docs/hardware/hardware-failures.md 5.3).
  const { hardware, setHardware, stations, reloadStations } = useGameHardware(game.id, game.state);
  const [hardwareOpen, setHardwareOpen] = useState(false);
  /** The dialog came from a refused Start: it offers Start / Start anyway. */
  const [startAttempted, setStartAttempted] = useState(false);
  const isLeitner = game.kind === 'leitner-solo';

  // Open on a hardware pause (also when the page opens on one).
  const shownPauseAt = useRef<string | null>(null);
  useEffect(() => {
    const pause = game.state === 'paused' ? game.pause : null;
    if (pause?.reason !== 'hardware' || shownPauseAt.current === pause.at) return;
    shownPauseAt.current = pause.at;
    setStartAttempted(false);
    setHardwareOpen(true);
  }, [game.state, game.pause]);

  // In the lobby, open when a fault appears (including right after Open for Joining).
  const knownFaultKeys = useRef<Set<string>>(new Set());
  useEffect(() => {
    const keys = hardware.faults.map(faultKey);
    const fresh = keys.some((key) => !knownFaultKeys.current.has(key));
    knownFaultKeys.current = new Set(keys);
    if (fresh && game.state === 'lobby') {
      setStartAttempted(false);
      setHardwareOpen(true);
    }
  }, [hardware.faults, game.state]);

  // Live stations from GET /api/badges (Zeros that have posted status with pairName).
  const [knownPairs, setKnownPairs] = useState<KnownPair[]>([]);
  const [badgesLoading, setBadgesLoading] = useState(true);
  const [badgesLoaded, setBadgesLoaded] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const loadKnownPairs = useCallback(async () => {
    setBadgesLoading(true);
    try {
      const res = await authFetch('/api/badges', { credentials: 'same-origin' });
      if (!res.ok) return;
      const data = (await res.json()) as BadgesSnapshotResponse;
      setKnownPairs(
        sortedStations(stationsFromSnapshot(data)).map((station) => ({
          pairName: station.pairName,
          connected: connectedSlotCount(station),
          total: station.badgeNames.length,
          live: isStationLive(station),
          connectedBadges: station.badgeNames.filter((name) =>
            isLiveConnected(station.slots[name]?.status),
          ),
        })),
      );
      setBadgesLoaded(true);
    } catch {
      // suggestions are optional
    } finally {
      setBadgesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadKnownPairs();
    const id = window.setInterval(() => void loadKnownPairs(), 10_000);
    return () => window.clearInterval(id);
  }, [loadKnownPairs]);

  const boundStations = useMemo(() => {
    const byStation = new Map<string, BoundPair[]>();
    for (const bp of game.boundPairs) {
      const stationName = bp.stationName ?? bp.pairName;
      byStation.set(stationName, [...(byStation.get(stationName) ?? []), bp]);
    }
    return [...byStation].map(([stationName, players]) => ({ stationName, players }));
  }, [game.boundPairs]);
  const unboundPairs = useMemo(
    () =>
      knownPairs.filter(
        (known) => !boundStations.some((bound) => bound.stationName === known.pairName),
      ),
    [knownPairs, boundStations],
  );
  const knownByName = useMemo(
    () => new Map(knownPairs.map((known) => [known.pairName, known])),
    [knownPairs],
  );

  // NFC card group assignment
  type CardGroupInfo = { groupId: string; name: string; cardCount: number } | null;
  const [cardGroup, setCardGroup] = useState<CardGroupInfo>(undefined as unknown as CardGroupInfo);
  /** A slot the questions use that the group has no card for: Start is refused (docs/hashbrown). */
  const [slotProblem, setSlotProblem] = useState<string | null>(null);
  const [cardGroupLoading, setCardGroupLoading] = useState(true);
  const [assignLoading, setAssignLoading] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  const loadCardGroup = async () => {
    try {
      const res = await authFetch(`/api/games/${game.id}/nfc-card-group`, { credentials: 'same-origin' });
      if (!res.ok) return;
      const data = (await res.json()) as { group: CardGroupInfo; slotProblem?: string | null };
      setCardGroup(data.group);
      setSlotProblem(data.slotProblem ?? null);
    } catch {
      // non-critical
    } finally {
      setCardGroupLoading(false);
    }
  };

  useEffect(() => { void loadCardGroup(); }, [game.id, game.questions.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const assignDemoGroup = async () => {
    setAssignLoading(true);
    setAssignError(null);
    try {
      // Single idempotent call: ensures hardcoded Demo Set seed, then attaches.
      const res = await authFetch(`/api/games/${game.id}/nfc-card-groups/demo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string; message?: string };
        setAssignError(body.error ?? body.message ?? `Server error ${res.status}`);
        return;
      }
      // Reload rather than use the reply: the slot check comes with the group.
      await loadCardGroup();
    } catch {
      setAssignError('Network error — could not assign card group.');
    } finally {
      setAssignLoading(false);
    }
  };

  const bindPair = async (name?: string) => {
    const target = (name ?? pairName).trim();
    if (!target) return;
    setBindLoading(true);
    setBindError(null);
    try {
      const res = await authFetch(`/api/games/${game.id}/pairs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairName: target }),
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string; message?: string };
        setBindError(body.error ?? body.message ?? `Server error ${res.status}`);
        return;
      }
      setPairName('');
      setSelectedInvite('');
      onRefresh();
      void loadKnownPairs();
    } catch {
      setBindError('Network error — could not bind pair.');
    } finally {
      setBindLoading(false);
    }
  };

  const removeStation = async (stationName: string) => {
    if (!window.confirm(`Remove ${stationName} and all its badges from this game?`)) return;
    setRemoving(stationName);
    setBindError(null);
    try {
      const res = await authFetch(
        `/api/games/${game.id}/stations/${encodeURIComponent(stationName)}`,
        { method: 'DELETE', credentials: 'same-origin' },
      );
      if (!res.ok && res.status !== 404) {
        const body = (await res.json()) as { error?: string; message?: string };
        setBindError(body.error ?? body.message ?? `Server error ${res.status}`);
        return;
      }
      onRefresh();
      void loadKnownPairs();
    } catch {
      setBindError('Network error — could not remove station.');
    } finally {
      setRemoving(null);
    }
  };

  /** Returns true when the game moved to `targetState`. */
  const transitionState = async (
    targetState: GameState,
    options: { ignoreHardware?: boolean } = {},
  ): Promise<boolean> => {
    setLifecycleLoading(targetState);
    setLifecycleError(null);
    try {
      const res = await authFetch(`/api/games/${game.id}/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: targetState,
          ...(options.ignoreHardware ? { ignoreHardware: true } : {}),
        }),
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string; hardwareFaults?: HardwareFault[] };
        if (res.status === 409 && body.hardwareFaults?.length) {
          // Start / Resume with a broken bound badge: the referee decides (4.5).
          setHardware((current) => ({ ...current, faults: body.hardwareFaults ?? [] }));
          setStartAttempted(game.state === 'lobby');
          setHardwareOpen(true);
          return false;
        }
        setLifecycleError(body.error ?? `Failed to transition to ${targetState}.`);
        return false;
      }
      const body = (await res.json().catch(() => ({}))) as { leitnerExport?: LeitnerExportResult };
      if (body.leitnerExport) {
        onLeitnerExport?.(body.leitnerExport);
      }
      const gameRef = gameLogRef({ id: game.id, title: game.title });
      if (targetState === 'lobby') {
        logGameState('lobby', `referee Open for Joining ${gameRef} icon=door-open`);
      } else if (targetState === 'active') {
        logGameState('active', `referee Start Game ${gameRef} icon=turntable`);
      } else if (targetState === 'completed') {
        logGameState('game_ended', `referee End Game ${gameRef} icon=sparkles`);
      } else {
        logFromServerGameState(targetState, `referee → ${targetState} ${gameRef}`);
      }
      onRefresh();
      return true;
    } catch {
      setLifecycleError('Network error — could not update game state.');
      return false;
    } finally {
      setLifecycleLoading(null);
    }
  };

  const lifecycleButtons = lifecycleButtonsFor(game);
  // Only after a round of this run has closed: before round 1 the chips show
  // join status, not the ready / wait answer. Replay clears `closedAt`.
  const isBetweenRounds =
    game.state === 'active' &&
    !game.questions.some((question) => question.state === 'open') &&
    game.questions.some((question) => Boolean(question.closedAt));

  return (
    <div className="flex flex-col gap-5 rounded-lg border p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Referee Controls
      </p>

      {/* Bound pairs + invite */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-foreground">Bound pairs</p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[11px] text-muted-foreground"
            onClick={() => void loadKnownPairs()}
            disabled={badgesLoading}
            title="Refresh available pairs from Badges"
          >
            <RefreshCw
              className={cn('mr-1 h-3 w-3', badgesLoading && 'animate-spin')}
              aria-hidden
            />
            Refresh
          </Button>
        </div>

        {game.boundPairs.length === 0 ? (
          <p className="text-xs text-muted-foreground italic">None bound yet.</p>
        ) : (
          <div className="relative flex flex-col gap-1">
            <AnimatePresence mode="popLayout" initial={false}>
              {boundStations.map(({ stationName, players }) => {
                const known = knownByName.get(stationName);
                const badgeCount = badgeCountLabel(known);
                const grouped = players.length > 1 || players[0]?.pairName !== stationName;
                return (
                  <motion.div
                    key={stationName}
                    layout
                    initial={{ opacity: 0, scale: 0.85, y: -4 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.9, y: -4 }}
                    transition={chipSpring}
                    className="flex flex-wrap items-center gap-2"
                  >
                    {grouped && (
                      <span className="text-xs font-medium text-foreground" title="Controller station">
                        {stationName}
                      </span>
                    )}
                    {players.map((bp) => (
                      <PlayerChip
                        key={bp.pairName}
                        bp={bp}
                        health={badgeHealthInGame(bp.pairName, hardware)}
                        isBetweenRounds={isBetweenRounds}
                        gameStarted={game.state !== 'lobby'}
                        connection={badgesLoaded ? chipConnection(known, bp.pairName) : null}
                      />
                    ))}
                    {badgeCount && (
                      <span
                        className="text-[10px] tabular-nums text-muted-foreground"
                        title="Connected badges on this station"
                      >
                        {badgeCount}
                      </span>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
                      onClick={() => void removeStation(stationName)}
                      disabled={removing !== null}
                      title={`Remove ${stationName} from this game`}
                      aria-label={`Remove ${stationName} from this game`}
                    >
                      {removing === stationName ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                      ) : (
                        <X className="h-3 w-3" aria-hidden />
                      )}
                    </Button>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}

        <p className="pt-1 text-xs font-medium text-foreground">Invite a pair</p>
        {badgesLoading && knownPairs.length === 0 ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            Looking for live badges…
          </p>
        ) : unboundPairs.length > 0 ? (
          <div className="flex items-center gap-1.5">
            <Select
              value={selectedInvite || undefined}
              onValueChange={setSelectedInvite}
              disabled={bindLoading}
            >
              <SelectTrigger className="h-8 text-sm">
                <SelectValue placeholder="Select a live pair…" />
              </SelectTrigger>
              <SelectContent>
                {unboundPairs.map((known) => {
                  const badgeCount = badgeCountLabel(known);
                  return (
                    <SelectItem key={known.pairName} value={known.pairName}>
                      {known.pairName}
                      {badgeCount && (
                        <span className="ml-1.5 text-[10px] tabular-nums text-muted-foreground">
                          {badgeCount}
                        </span>
                      )}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void bindPair(selectedInvite)}
              disabled={bindLoading || !selectedInvite}
              className="h-8 shrink-0"
            >
              {bindLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden />
              )}
              Bind
            </Button>
          </div>
        ) : (
          <p className="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">
            No live pairs to invite.
          </p>
        )}

        {/* Manual bind fallback */}
        <div className="flex items-center gap-1.5 pt-0.5">
          <Input
            placeholder="Or type pair name (e.g. green)"
            value={pairName}
            onChange={(e) => setPairName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void bindPair();
            }}
            className="h-8 text-sm"
            disabled={bindLoading}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => void bindPair()}
            disabled={bindLoading || !pairName.trim()}
            className="h-8 shrink-0"
          >
            {bindLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Plus className="h-3.5 w-3.5" aria-hidden />
            )}
            Bind
          </Button>
        </div>
        {bindError && (
          <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
            {bindError}
          </p>
        )}
      </div>

      {/* NFC card group */}
      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium text-foreground">NFC card group</p>
        {cardGroupLoading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />
        ) : cardGroup ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <CreditCard className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>
              <span className="font-medium text-foreground">{cardGroup.name}</span>
              {' '}({cardGroup.cardCount} card{cardGroup.cardCount !== 1 ? 's' : ''})
            </span>
          </p>
        ) : (
          <p className="text-xs text-muted-foreground italic">No group assigned.</p>
        )}
        {slotProblem && (
          <p className="rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800">{slotProblem}</p>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={() => void assignDemoGroup()}
          disabled={assignLoading}
          className="h-8 w-fit text-xs"
        >
          {assignLoading ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden />
          ) : (
            <CreditCard className="mr-1 h-3 w-3" aria-hidden />
          )}
          {cardGroup ? 'Reassign demo group' : 'Assign demo group'}
        </Button>
        {assignError && (
          <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
            {assignError}
          </p>
        )}
      </div>

      {/* Game state */}
      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium text-foreground">Game state</p>
        <p className="flex items-center gap-1.5 text-sm">
          <span
            className={cn(
              'h-2 w-2 rounded-full',
              game.state === 'active' && 'bg-green-500',
              game.state === 'lobby' && 'bg-amber-400',
              game.state === 'paused' && 'bg-blue-400',
              (game.state === 'draft' || game.state === 'ready') && 'bg-muted-foreground/40',
              (game.state === 'completed' || game.state === 'cancelled') && 'bg-slate-400',
            )}
            aria-hidden
          />
          <span className="capitalize font-medium">{game.state}</span>
          {hardware.faults.length > 0 && (
            <button
              type="button"
              className="ml-1 inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive hover:bg-destructive/20"
              onClick={() => {
                setStartAttempted(false);
                setHardwareOpen(true);
              }}
            >
              <AlertTriangle className="h-3 w-3" aria-hidden />
              {hardware.faults.length} hardware problem{hardware.faults.length === 1 ? '' : 's'}
            </button>
          )}
        </p>

        {lifecycleButtons.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {lifecycleButtons.map((btn) => (
              <Button
                key={btn.targetState}
                size="sm"
                variant={btn.variant ?? 'default'}
                onClick={() => void transitionState(btn.targetState)}
                disabled={lifecycleLoading !== null || (btn.label === 'Start Game' && slotProblem !== null)}
                title={btn.label === 'Start Game' && slotProblem ? slotProblem : undefined}
                className="h-8 text-xs"
              >
                {lifecycleLoading === btn.targetState && (
                  <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden />
                )}
                {btn.label}
              </Button>
            ))}
          </div>
        )}

        {lifecycleError && (
          <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
            {lifecycleError}
          </p>
        )}
      </div>

      <HardwareProblemDialog
        open={hardwareOpen}
        onOpenChange={setHardwareOpen}
        gameId={game.id}
        gameState={game.state}
        isLeitner={isLeitner}
        pause={game.pause}
        hardware={hardware}
        stations={stations}
        startAttempted={startAttempted}
        busy={lifecycleLoading !== null}
        error={hardwareOpen ? lifecycleError : null}
        onStateChange={(state, options) => {
          void transitionState(state, options).then((moved) => {
            if (moved) setHardwareOpen(false);
          });
        }}
        onChanged={() => {
          onRefresh();
          void reloadStations();
          void loadKnownPairs();
        }}
      />
    </div>
  );
}

/** The chip's link / NFC problem, next to an orange or red name (hardware-failures.md 5.1). */
function HardwareChipIcon({ health }: { health: BadgeHealth }) {
  if (health.level === 'healthy') return null;
  const title = badgeHealthTitle(health);
  if (health.level === 'warning') {
    return <BluetoothSearching className="h-3 w-3 animate-pulse" aria-label={title} />;
  }
  if (health.reason === 'badge-lost') return <BluetoothOff className="h-3 w-3" aria-label={title} />;
  if (health.reason === 'controller-lost') return <Unplug className="h-3 w-3" aria-label={title} />;
  return (
    <span className="relative inline-flex h-3 w-3" role="img" aria-label={title}>
      <Nfc className="h-3 w-3" aria-hidden />
      <span
        className="absolute left-1/2 top-1/2 h-px w-3.5 -translate-x-1/2 -translate-y-1/2 -rotate-45 bg-current"
        aria-hidden
      />
    </span>
  );
}

/** The badge name, orange during the grace period and red on a fault. */
function ChipName({ name, health }: { name: string; health: BadgeHealth }) {
  if (health.level === 'healthy') return <>{name}</>;
  return (
    <span
      className={cn('inline-flex items-center gap-1 font-semibold', BADGE_HEALTH_NAME_CLASS[health.level])}
      title={badgeHealthTitle(health)}
      data-badge-health={health.level}
    >
      <HardwareChipIcon health={health} />
      {name}
    </span>
  );
}

/**
 * One player (badge): offline / not connected first, then joined ("ready to
 * start" in the lobby, "joined" once started) and readiness between rounds.
 */
function PlayerChip({
  bp,
  health,
  isBetweenRounds,
  gameStarted,
  connection,
}: {
  bp: BoundPair;
  health: BadgeHealth;
  isBetweenRounds: boolean;
  gameStarted: boolean;
  connection: ChipConnection;
}) {
  const joinedLabel = gameStarted ? 'joined' : 'ready to start';
  if (connection) {
    const label = connection === 'offline' ? 'offline' : 'not connected';
    return (
      <motion.span
        layout
        className="inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-muted/30 px-2.5 py-0.5 text-xs text-muted-foreground"
        title={
          connection === 'offline'
            ? 'Controller has not posted status recently'
            : 'Badge is in the roster but not connected to the controller'
        }
      >
        <ChipName name={bp.pairName} health={health} />
        <TextReveal revealKey={connection} className="text-[10px]">
          · {label}
        </TextReveal>
      </motion.span>
    );
  }
  return (
    <motion.span
      layout
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs',
        isBetweenRounds && bp.readyForNextQuestion === true
          ? 'border-green-400/60 bg-green-50 text-green-800'
          : isBetweenRounds && bp.readyForNextQuestion === false
            ? 'border-red-400/60 bg-red-50 text-red-800'
            : isBetweenRounds
              ? 'border-amber-400/60 bg-amber-50 text-amber-800'
              : bp.joined
                ? 'border-green-400/60 bg-green-50 text-green-800'
                : 'border-border bg-muted/50 text-muted-foreground',
      )}
    >
      <ChipName name={bp.pairName} health={health} />
      <AnimatePresence mode="wait" initial={false}>
        {isBetweenRounds ? (
          <motion.span
            key={`readiness-${String(bp.readyForNextQuestion)}`}
            className="inline-flex items-center gap-1"
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.5 }}
            transition={chipSpring}
          >
            {bp.readyForNextQuestion === true ? (
              <>
                <CheckCircle2 className="h-3 w-3" aria-label="Ready" />
                <TextReveal revealKey="ready" className="text-[10px]">
                  · ready
                </TextReveal>
              </>
            ) : bp.readyForNextQuestion === false ? (
              <>
                <XCircle className="h-3 w-3" aria-label="Needs more time" />
                <TextReveal revealKey="wait" className="text-[10px]">
                  · wait
                </TextReveal>
              </>
            ) : (
              <>
                <HelpCircle className="h-3 w-3" aria-label="Waiting for response" />
                <TextReveal revealKey="awaiting-response" className="text-[10px]">
                  · awaiting response
                </TextReveal>
              </>
            )}
          </motion.span>
        ) : bp.joined ? (
          <motion.span
            key="joined"
            className="inline-flex items-center gap-1"
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.5 }}
            transition={chipSpring}
          >
            <CheckCircle2 className="h-3 w-3" aria-label={joinedLabel} />
            <TextReveal revealKey={joinedLabel} className="text-[10px]">
              · {joinedLabel}
            </TextReveal>
          </motion.span>
        ) : (
          <motion.span
            key="waiting"
            className="text-[10px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
          >
            <TextReveal revealKey="waiting-to-join" className="text-[10px]">
              · waiting to join
            </TextReveal>
          </motion.span>
        )}
      </AnimatePresence>
    </motion.span>
  );
}
