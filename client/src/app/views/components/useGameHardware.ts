import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../../auth/authFetch';
import { getWsUrl } from '../../shared/ws-url';
import {
  applyEmojiToStations,
  applyStatusToStations,
  stationsFromSnapshot,
  type BadgesSnapshotResponse,
  type EmojiSentEvent,
  type StationsByName,
  type StatusChangedEvent,
} from '../badge-stations';
import type { GameHardware } from '../hardware-faults';

const EMPTY: GameHardware = { faults: [], warnings: [] };

/** Badge events arrive flat (`{ type, ...status }`); older servers nest them in `payload`. */
function badgeEventOf<T extends { controllerId?: string }>(message: Record<string, unknown>): T | null {
  const nested = message['payload'];
  const raw = (nested && typeof nested === 'object' ? nested : message) as T;
  return typeof raw.controllerId === 'string' ? raw : null;
}

/**
 * A game's live hardware faults and grace-period warnings
 * (docs/hardware/hardware-failures.md 5.3), plus every station's live badge
 * state so the hardware dialog can show each badge's card as it changes.
 * Loads GET /games/:id/hardware on mount and on each state change, then
 * follows `game.hardware.changed` and `status.changed`.
 */
export function useGameHardware(gameId: string, gameState: string) {
  const [hardware, setHardware] = useState<GameHardware>(EMPTY);
  const [stations, setStations] = useState<StationsByName>({});

  const reloadHardware = useCallback(async () => {
    try {
      const res = await authFetch(`/api/games/${gameId}/hardware`, { credentials: 'same-origin' });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<GameHardware>;
      setHardware({ faults: data.faults ?? [], warnings: data.warnings ?? [] });
    } catch {
      // The next game.hardware.changed brings it.
    }
  }, [gameId]);

  const reloadStations = useCallback(async () => {
    try {
      const res = await authFetch('/api/badges', { credentials: 'same-origin' });
      if (!res.ok) return;
      setStations(stationsFromSnapshot((await res.json()) as BadgesSnapshotResponse));
    } catch {
      // Cards show what they have.
    }
  }, []);

  useEffect(() => {
    void reloadHardware();
  }, [reloadHardware, gameState]);

  useEffect(() => {
    void reloadStations();
  }, [reloadStations]);

  useEffect(() => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(getWsUrl());
    } catch {
      return;
    }
    ws.onmessage = (event) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(event.data as string) as Record<string, unknown>;
      } catch {
        return;
      }
      if (message['type'] === 'game.hardware.changed' && message['gameId'] === gameId) {
        setHardware({
          faults: (message['faults'] as GameHardware['faults']) ?? [],
          warnings: (message['warnings'] as GameHardware['warnings']) ?? [],
        });
      } else if (message['type'] === 'status.changed') {
        const status = badgeEventOf<StatusChangedEvent>(message);
        if (status) setStations((current) => applyStatusToStations(current, status));
      } else if (message['type'] === 'emoji.sent') {
        const emoji = badgeEventOf<EmojiSentEvent>(message);
        if (emoji) setStations((current) => applyEmojiToStations(current, emoji));
      }
    };
    ws.onopen = () => {
      // Catch up on anything missed while connecting.
      void reloadHardware();
    };
    return () => ws.close();
  }, [gameId, reloadHardware]);

  return { hardware, setHardware, stations, reloadHardware, reloadStations };
}
