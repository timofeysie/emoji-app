import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, CheckCircle2, Loader2, UserMinus } from 'lucide-react';
import { authFetch } from '../../auth/authFetch';
import { Button } from '../../shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../shared/dialog';
import { cn } from '../../shared/utils';
import { BadgeSlotCard } from '../BadgesView';
import type { StationsByName } from '../badge-stations';
import {
  faultExplanation,
  faultKey,
  type GameHardware,
  type GamePause,
  type HardwareFault,
} from '../hardware-faults';

type SpareBadge = { stationName: string; badgeName: string };

type RowStatus =
  | { kind: 'open' }
  | { kind: 'fixed' }
  | { kind: 'swapped'; to: string }
  | { kind: 'removed' };

type Resolution = { resolvedBy: 'swap' | 'removed'; swappedTo?: string };

/**
 * The referee's view of a hardware problem (docs/hardware/hardware-failures.md
 * 5.2): one row per faulty badge with its live card, what went wrong, and
 * Swap badge / Remove player. A fixed row stays, marked Fixed, until the
 * dialog closes. Paused: Resume once every row is dealt with, Resume anyway,
 * or End game. Lobby: OK, or Start anyway after a refused Start.
 */
export function HardwareProblemDialog({
  open,
  onOpenChange,
  gameId,
  gameState,
  isLeitner,
  pause,
  hardware,
  stations,
  startAttempted,
  busy,
  error,
  onStateChange,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  gameId: string;
  gameState: string;
  isLeitner: boolean;
  pause: GamePause | null | undefined;
  hardware: GameHardware;
  stations: StationsByName;
  /** Opened by a refused Start (409): offer Start / Start anyway. */
  startAttempted: boolean;
  /** A state change is in flight. */
  busy: boolean;
  error: string | null;
  onStateChange: (state: 'active' | 'completed', options?: { ignoreHardware?: boolean }) => void;
  /** Bindings changed (swap or removal): the game should reload. */
  onChanged: () => void;
}) {
  // Every fault seen since the dialog opened, so a fixed one stays listed.
  const [seen, setSeen] = useState<Map<string, HardwareFault>>(new Map());
  const [resolved, setResolved] = useState<Map<string, Resolution>>(new Map());
  const [spares, setSpares] = useState<SpareBadge[] | null>(null);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const loadSpares = useCallback(async () => {
    try {
      const res = await authFetch(`/api/games/${gameId}/spare-badges`, { credentials: 'same-origin' });
      if (!res.ok) return;
      const data = (await res.json()) as { spares?: SpareBadge[] };
      setSpares(data.spares ?? []);
    } catch {
      setSpares([]);
    }
  }, [gameId]);

  useEffect(() => {
    if (!open) return;
    setSeen(new Map());
    setResolved(new Map());
    setPickerFor(null);
    setRowError(null);
    void loadSpares();
  }, [open, loadSpares]);

  useEffect(() => {
    if (!open) return;
    setSeen((current) => {
      const next = new Map(current);
      for (const fault of [...(pause?.faults ?? []), ...hardware.faults]) {
        if (!next.has(faultKey(fault))) next.set(faultKey(fault), fault);
      }
      return next.size === current.size ? current : next;
    });
  }, [open, pause, hardware.faults]);

  const liveKeys = useMemo(() => new Set(hardware.faults.map(faultKey)), [hardware.faults]);
  const pauseByKey = useMemo(
    () => new Map((pause?.faults ?? []).map((fault) => [faultKey(fault), fault])),
    [pause],
  );

  const rows = useMemo(
    () =>
      [...seen.values()].map((fault) => {
        const key = faultKey(fault);
        const stored = pauseByKey.get(key);
        const local = resolved.get(key);
        const resolvedBy = local?.resolvedBy ?? stored?.resolvedBy;
        const swappedTo = local?.swappedTo ?? stored?.swappedTo;
        const status: RowStatus =
          resolvedBy === 'swap'
            ? { kind: 'swapped', to: swappedTo ?? 'a spare' }
            : resolvedBy === 'removed'
              ? { kind: 'removed' }
              : liveKeys.has(key)
                ? { kind: 'open' }
                : { kind: 'fixed' };
        return { key, fault: liveKeys.has(key) ? hardware.faults.find((f) => faultKey(f) === key)! : fault, status };
      }),
    [seen, pauseByKey, resolved, liveKeys, hardware.faults],
  );
  const openCount = rows.filter((row) => row.status.kind === 'open').length;
  const paused = gameState === 'paused';

  const markResolved = (badgeName: string, resolution: Resolution) => {
    setResolved((current) => {
      const next = new Map(current);
      for (const row of rows) {
        if (row.fault.badgeName === badgeName) next.set(row.key, resolution);
      }
      return next;
    });
  };

  const swapTo = async (fault: HardwareFault, spare: SpareBadge) => {
    setWorking(faultKey(fault));
    setRowError(null);
    try {
      const res = await authFetch(`/api/games/${gameId}/badge-swaps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          fromBadgeName: fault.badgeName,
          toBadgeName: spare.badgeName,
          toStationName: spare.stationName,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setRowError(body.error ?? `Could not swap the badge (${res.status}).`);
        return;
      }
      markResolved(fault.badgeName, { resolvedBy: 'swap', swappedTo: spare.badgeName });
      setPickerFor(null);
      onChanged();
      void loadSpares();
    } catch {
      setRowError('Network error — could not swap the badge.');
    } finally {
      setWorking(null);
    }
  };

  const removePlayer = async (fault: HardwareFault) => {
    if (!window.confirm(`Remove ${fault.badgeName} from this game? Their answers so far are kept.`)) return;
    setWorking(faultKey(fault));
    setRowError(null);
    try {
      const res = await authFetch(
        `/api/games/${gameId}/badges/${encodeURIComponent(fault.badgeName)}`,
        { method: 'DELETE', credentials: 'same-origin' },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setRowError(body.error ?? `Could not remove the player (${res.status}).`);
        return;
      }
      markResolved(fault.badgeName, { resolvedBy: 'removed' });
      onChanged();
    } catch {
      setRowError('Network error — could not remove the player.');
    } finally {
      setWorking(null);
    }
  };

  const noSpare = spares != null && spares.length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{paused ? 'Game paused — hardware problem' : 'Badge problem'}</DialogTitle>
          <DialogDescription>
            {paused
              ? 'Fix the badge, move the player to a spare badge, or remove them. The game stays paused until you resume it.'
              : 'A badge in this game has a problem. Fix it, move the player to a spare badge, or remove them before you start.'}
          </DialogDescription>
        </DialogHeader>

        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No hardware problems right now.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {rows.map(({ key, fault, status }) => {
              const station = stations[fault.stationName];
              const slot = station?.slots[fault.badgeName] ?? { badgeName: fault.badgeName };
              const isOpen = status.kind === 'open';
              const dealtWith = status.kind === 'swapped' || status.kind === 'removed';
              return (
                <li
                  key={key}
                  className={cn('flex flex-col gap-2 rounded-md border p-2 sm:flex-row', !isOpen && 'bg-muted/30')}
                  data-fault-kind={fault.kind}
                  data-row-status={status.kind}
                >
                  <div className="shrink-0">
                    {station ? (
                      <BadgeSlotCard station={station} slot={slot} />
                    ) : (
                      <div className="w-[9.5rem] rounded-md border border-dashed p-1.5 text-xs font-semibold text-destructive">
                        {fault.badgeName}
                      </div>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <p className="text-sm leading-snug">{faultExplanation(fault)}</p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {status.kind === 'fixed' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">
                          <CheckCircle2 className="h-3 w-3" aria-hidden />
                          Fixed
                        </span>
                      )}
                      {status.kind === 'swapped' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">
                          <ArrowRightLeft className="h-3 w-3" aria-hidden />
                          Swapped to <em>{status.to}</em>
                        </span>
                      )}
                      {status.kind === 'removed' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                          <UserMinus className="h-3 w-3" aria-hidden />
                          Player removed
                        </span>
                      )}
                      {!dealtWith && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            disabled={noSpare || working !== null}
                            onClick={() => setPickerFor(pickerFor === key ? null : key)}
                            title={noSpare ? 'No live badge with a working NFC reader is free' : undefined}
                          >
                            <ArrowRightLeft className="mr-1 h-3 w-3" aria-hidden />
                            {noSpare ? 'No spare badge' : 'Swap badge'}
                          </Button>
                          {!isLeitner && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              disabled={working !== null}
                              onClick={() => void removePlayer(fault)}
                            >
                              <UserMinus className="mr-1 h-3 w-3" aria-hidden />
                              Remove player
                            </Button>
                          )}
                          {working === key && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
                        </>
                      )}
                    </div>
                    {pickerFor === key && !dealtWith && (
                      <SparePicker
                        spares={spares}
                        stations={stations}
                        disabled={working !== null}
                        onPick={(spare) => void swapTo(fault, spare)}
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {(rowError || error) && (
          <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">{rowError ?? error}</p>
        )}

        <DialogFooter className="gap-2">
          {paused ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => onStateChange('completed')}>
                End game
              </Button>
              {openCount > 0 && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => onStateChange('active', { ignoreHardware: true })}
                >
                  Resume anyway
                </Button>
              )}
              <Button
                disabled={busy || openCount > 0}
                onClick={() => onStateChange('active')}
                title={openCount > 0 ? 'Fix, swap or remove every badge first' : undefined}
              >
                {busy && <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden />}
                Resume
              </Button>
            </>
          ) : (
            <>
              {startAttempted && gameState === 'lobby' && (
                openCount > 0 ? (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => onStateChange('active', { ignoreHardware: true })}
                  >
                    Start anyway
                  </Button>
                ) : (
                  <Button variant="outline" disabled={busy} onClick={() => onStateChange('active')}>
                    Start game
                  </Button>
                )
              )}
              <Button onClick={() => onOpenChange(false)}>OK</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Spare badges, each shown as its live card so the referee sees it's connected with a green NFC icon. */
function SparePicker({
  spares,
  stations,
  disabled,
  onPick,
}: {
  spares: SpareBadge[] | null;
  stations: StationsByName;
  disabled: boolean;
  onPick: (spare: SpareBadge) => void;
}) {
  if (spares == null) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        Looking for spare badges…
      </p>
    );
  }
  if (spares.length === 0) {
    return <p className="text-xs text-muted-foreground">No spare badge is free.</p>;
  }
  return (
    <div className="flex flex-wrap gap-2 rounded-md border border-dashed p-2" aria-label="Spare badges">
      {spares.map((spare) => {
        const station = stations[spare.stationName];
        return (
          <div key={`${spare.stationName}/${spare.badgeName}`} className="flex flex-col items-start gap-1">
            {station ? (
              <BadgeSlotCard station={station} slot={station.slots[spare.badgeName] ?? { badgeName: spare.badgeName }} />
            ) : (
              <span className="text-xs font-semibold">{spare.badgeName}</span>
            )}
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              disabled={disabled}
              onClick={() => onPick(spare)}
            >
              Use {spare.badgeName}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
