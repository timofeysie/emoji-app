/** Values accepted by `POST /api/status` (device-reported). */
export type DeviceBleStatus =
  | 'startup'
  | 'scanning'
  | 'connecting'
  | 'connected'
  | 'disconnected';

/** Badge NFC reader health from the Pico's `HW:` reports; absent means `unknown`. */
export type NfcStatus = 'ok' | 'missing' | 'failed' | 'unknown';

export type StatusChangedEvent = {
  controllerId: string;
  badgeId: string;
  bleStatus: DeviceBleStatus;
  /** Server UTC (canonical). */
  timestamp: string;
  /** Optional device hint when clock was wrong; not used for ordering. */
  clientTimestamp?: string;
  /** Shared pair label from pair_config.py, e.g. "white". */
  pairName?: string;
  /** Roster slot this status describes (Pico PAIR_NAME). */
  badgeName?: string;
  /** Full controller roster from pair_config.BADGE_NAMES. */
  badgeNames?: string[];
  /** Zero script version, e.g. "0.5.8". */
  controllerVersion?: string;
  /** Pico badge script version parsed from PAIR_OK handshake, e.g. "0.3.2". */
  picoVersion?: string;
  /** Controller battery level 0–100 from INA219; absent when unavailable. */
  batteryLevel?: number | null;
  /** NFC reader health; absent on old Zero firmware (= `unknown`). */
  nfcStatus?: NfcStatus;
  /** Errno name or `ver:0x..`, e.g. "EIO", "no-report". */
  nfcError?: string;
};

export type EmojiSentEvent = {
  controllerId: string;
  badgeId: string;
  menu: number;
  pos: number;
  neg: number;
  label: string;
  /** Server UTC (canonical). */
  timestamp: string;
  clientTimestamp?: string;
  pairName?: string;
  badgeName?: string;
};

/** One roster slot. `status` is undefined until the Zero has posted for that name. */
export type StationSlot = {
  badgeName: string;
  status?: StatusChangedEvent;
  /**
   * Server time the link dropped, when this slot was live `connected` and its
   * next status was not. Cleared on reconnect. Drives the orange grace period.
   */
  droppedAt?: string;
};

/** One controller `pairName` and its configured badges; each badge is a player. */
export type StationRecord = {
  pairName: string;
  controllerId: string;
  controllerVersion?: string;
  batteryLevel?: number | null;
  /** Slot order. Reported by the Zero, or the slots seen so far. */
  badgeNames: string[];
  rosterReported: boolean;
  slots: Record<string, StationSlot>;
  /** Last station-scoped emoji; every connected badge shows it. */
  emoji?: EmojiSentEvent;
};

export type StationsByName = Record<string, StationRecord>;

type FlatBadgeSnapshot = {
  key: string;
  controllerId: string;
  badgeId: string;
  status: StatusChangedEvent | null;
  emoji: EmojiSentEvent | null;
};

type StationSnapshot = {
  pairName: string;
  controllerId: string;
  controllerVersion: string | null;
  batteryLevel: number | null;
  badgeNames: string[];
  emoji: EmojiSentEvent | null;
  badges: Array<{
    badgeName: string;
    badgeId: string | null;
    bleStatus: DeviceBleStatus;
    picoVersion: string | null;
    /** Absent on servers before hardware-failures step 4. */
    nfcStatus?: NfcStatus;
    nfcError?: string | null;
    timestamp: string | null;
  }>;
};

export type BadgesSnapshotResponse = {
  badges: FlatBadgeSnapshot[];
  /** Absent on servers older than multi-badge Milestone 4. */
  stations?: StationSnapshot[];
};

/** Same rule as the server: station `pairName`, else `controllerId`. */
export function stationNameOf(event: { pairName?: string; controllerId: string }): string {
  return event.pairName || event.controllerId;
}

/** Same rule as the server: slot `badgeName`, else the station name (Mode 1). */
export function slotNameOf(event: {
  badgeName?: string;
  pairName?: string;
  controllerId: string;
}): string {
  return event.badgeName || stationNameOf(event);
}

/**
 * Player key for a game event: the badge, else `pairName` (Mode 1 and older
 * servers). Game rows (`question.result`, scores) carry the badge in both.
 */
export function playerNameOf(event: { badgeName?: string; pairName?: string }): string | undefined {
  return event.badgeName || event.pairName;
}

function emptyStation(pairName: string, controllerId: string): StationRecord {
  return {
    pairName,
    controllerId,
    badgeNames: [],
    rosterReported: false,
    slots: {},
  };
}

export function applyStatusToStations(
  stations: StationsByName,
  status: StatusChangedEvent,
): StationsByName {
  const pairName = stationNameOf(status);
  const slotName = slotNameOf(status);
  const previous = stations[pairName] ?? emptyStation(pairName, status.controllerId);

  const reported = status.badgeNames?.length ? [...new Set(status.badgeNames)] : null;
  let badgeNames = previous.badgeNames;
  if (reported) {
    badgeNames = reported;
  } else if (!previous.rosterReported && !badgeNames.includes(slotName)) {
    badgeNames = [...badgeNames, slotName];
  }

  return {
    ...stations,
    [pairName]: {
      ...previous,
      controllerId: status.controllerId,
      controllerVersion: status.controllerVersion ?? previous.controllerVersion,
      batteryLevel: status.batteryLevel ?? previous.batteryLevel,
      badgeNames,
      rosterReported: previous.rosterReported || reported != null,
      slots: {
        ...previous.slots,
        [slotName]: {
          badgeName: slotName,
          status,
          ...droppedAtAfter(previous.slots[slotName], status),
        },
      },
    },
  };
}

/** Keep or start the drop time: a live link that stops being `connected` dropped now. */
function droppedAtAfter(
  previous: StationSlot | undefined,
  status: StatusChangedEvent,
): Pick<StationSlot, 'droppedAt'> {
  if (status.bleStatus === 'connected') {
    return {};
  }
  if (previous?.droppedAt) {
    return { droppedAt: previous.droppedAt };
  }
  return isLiveConnected(previous?.status) ? { droppedAt: status.timestamp } : {};
}

export function applyEmojiToStations(
  stations: StationsByName,
  emoji: EmojiSentEvent,
): StationsByName {
  const pairName = stationNameOf(emoji);
  const previous = stations[pairName] ?? emptyStation(pairName, emoji.controllerId);
  const badgeNames = previous.badgeNames.length > 0 ? previous.badgeNames : [pairName];
  return {
    ...stations,
    [pairName]: { ...previous, badgeNames, emoji },
  };
}

function stationsFromServer(snapshots: StationSnapshot[]): StationsByName {
  const next: StationsByName = {};
  for (const snapshot of snapshots) {
    const slots: Record<string, StationSlot> = {};
    for (const slot of snapshot.badges) {
      slots[slot.badgeName] = {
        badgeName: slot.badgeName,
        status:
          slot.timestamp == null
            ? undefined
            : {
                controllerId: snapshot.controllerId,
                badgeId: slot.badgeId ?? 'unknown',
                bleStatus: slot.bleStatus,
                timestamp: slot.timestamp,
                pairName: snapshot.pairName,
                badgeName: slot.badgeName,
                badgeNames: snapshot.badgeNames,
                picoVersion: slot.picoVersion ?? undefined,
                ...(slot.nfcStatus ? { nfcStatus: slot.nfcStatus } : {}),
                ...(slot.nfcError ? { nfcError: slot.nfcError } : {}),
              },
      };
    }
    next[snapshot.pairName] = {
      pairName: snapshot.pairName,
      controllerId: snapshot.controllerId,
      controllerVersion: snapshot.controllerVersion ?? undefined,
      batteryLevel: snapshot.batteryLevel,
      badgeNames: snapshot.badgeNames,
      rosterReported: true,
      slots,
      emoji: snapshot.emoji ?? undefined,
    };
  }
  return next;
}

function byTimestamp(a: { timestamp: string }, b: { timestamp: string }): number {
  return a.timestamp.localeCompare(b.timestamp);
}

/** Old servers: replay flat records in time order so the newest status per slot wins. */
function stationsFromFlat(badges: FlatBadgeSnapshot[]): StationsByName {
  let next: StationsByName = {};
  const statuses = badges.flatMap((b) => (b.status ? [b.status] : [])).sort(byTimestamp);
  for (const status of statuses) {
    next = applyStatusToStations(next, status);
  }
  const emojis = badges.flatMap((b) => (b.emoji ? [b.emoji] : [])).sort(byTimestamp);
  for (const emoji of emojis) {
    next = applyEmojiToStations(next, emoji);
  }
  return next;
}

export function stationsFromSnapshot(data: BadgesSnapshotResponse): StationsByName {
  if (Array.isArray(data.stations)) {
    return stationsFromServer(data.stations);
  }
  return Array.isArray(data.badges) ? stationsFromFlat(data.badges) : {};
}

/** If `connected` but no liveness for this long, show offline (abrupt power-off, etc.). */
const STALE_CONNECTED_MS = 90_000;

/** `connected` with recent liveness; the server never synthesizes `offline`. */
export function isLiveConnected(status?: StatusChangedEvent, now = Date.now()): boolean {
  if (status?.bleStatus !== 'connected') {
    return false;
  }
  const t = new Date(status.timestamp).getTime();
  return !Number.isNaN(t) && now - t <= STALE_CONNECTED_MS;
}

/** The controller posted any status recently (connected badges post liveness). */
export function isStationLive(station: StationRecord): boolean {
  return Object.values(station.slots).some((slot) => {
    const t = slot.status ? new Date(slot.status.timestamp).getTime() : Number.NaN;
    return !Number.isNaN(t) && Date.now() - t <= STALE_CONNECTED_MS;
  });
}

export function connectedSlotCount(station: StationRecord): number {
  return station.badgeNames.filter((name) => isLiveConnected(station.slots[name]?.status)).length;
}

export function sortedStations(stations: StationsByName): StationRecord[] {
  return Object.values(stations).sort((a, b) => a.pairName.localeCompare(b.pairName));
}

/** Same as the server's BADGE_LOST_GRACE_MS: a dropped link is a warning this long, then a fault. */
export const BADGE_LOST_GRACE_MS = 5_000;

/**
 * How a badge is doing, for its name colour (hardware-failures.md 5.1):
 * `warning` (orange) while a dropped link is in its grace period, `fault`
 * (red) for a broken NFC reader, a lost badge or a lost controller.
 */
export type BadgeHealth =
  | { level: 'healthy' }
  | { level: 'warning'; reason: 'badge-link-dropping' }
  | {
      level: 'fault';
      reason: 'nfc-missing' | 'nfc-failed' | 'badge-lost' | 'controller-lost';
      detail?: string;
    };

/** NFC status of a slot; missing (old firmware or never reported) is `unknown`. */
export function nfcStatusOf(status?: StatusChangedEvent): NfcStatus {
  return status?.nfcStatus ?? 'unknown';
}

/**
 * The Badges page's own reading of a slot. Only a slot that was live counts:
 * a badge that never connected is not a fault, it just isn't there.
 */
export function slotHealth(slot: StationSlot | undefined, now = Date.now()): BadgeHealth {
  const status = slot?.status;
  if (!status) {
    return { level: 'healthy' };
  }
  if (status.bleStatus === 'connected') {
    if (!isLiveConnected(status, now)) {
      return { level: 'fault', reason: 'controller-lost' };
    }
    const nfc = nfcStatusOf(status);
    if (nfc === 'failed' || nfc === 'missing') {
      return { level: 'fault', reason: `nfc-${nfc}`, detail: status.nfcError };
    }
    return { level: 'healthy' };
  }
  if (!slot.droppedAt) {
    return { level: 'healthy' };
  }
  const since = new Date(slot.droppedAt).getTime();
  if (!Number.isNaN(since) && now - since < BADGE_LOST_GRACE_MS) {
    return { level: 'warning', reason: 'badge-link-dropping' };
  }
  return { level: 'fault', reason: 'badge-lost' };
}

/** Milliseconds until a grace-period warning turns into a fault, or null. */
export function msUntilHealthChange(slot: StationSlot | undefined, now = Date.now()): number | null {
  if (!slot?.droppedAt || slot.status?.bleStatus === 'connected') {
    return null;
  }
  const left = new Date(slot.droppedAt).getTime() + BADGE_LOST_GRACE_MS - now;
  return Number.isNaN(left) || left <= 0 ? null : left;
}

/** Badge-name classes for a health level; shared by the badge card and the referee's player chips. */
export const BADGE_HEALTH_NAME_CLASS: Record<BadgeHealth['level'], string> = {
  healthy: '',
  warning: 'text-orange-600 dark:text-orange-400',
  fault: 'text-destructive',
};

/** Hover text for the badge name; empty when healthy. */
export function badgeHealthTitle(health: BadgeHealth): string | undefined {
  if (health.level === 'warning') {
    return 'Lost contact with the controller — reconnecting…';
  }
  if (health.level === 'healthy') {
    return undefined;
  }
  switch (health.reason) {
    case 'nfc-failed':
      return `NFC reader stopped responding${health.detail ? ` (${health.detail})` : ''}`;
    case 'nfc-missing':
      return 'NFC reader not found at startup';
    case 'badge-lost':
      return 'Badge lost its connection to the controller';
    case 'controller-lost':
      return 'Controller stopped reporting';
  }
}
