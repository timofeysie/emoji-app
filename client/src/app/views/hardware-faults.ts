import type { BadgeHealth } from './badge-stations';

/** Server `HardwareFault` (docs/hardware/hardware-failures.md 4.2). */
export type HardwareFaultKind = 'nfc-missing' | 'nfc-failed' | 'badge-lost' | 'controller-lost';

export type HardwareFault = {
  kind: HardwareFaultKind;
  stationName: string;
  badgeName: string;
  /** `nfcError`, e.g. "EIO", "no-report". */
  detail?: string;
  detectedAt: string;
};

export type PauseFault = HardwareFault & {
  recoveredAt: string | null;
  resolvedBy?: 'swap' | 'removed';
  swappedTo?: string;
};

/** Why a game is paused; null unless it is (absent on older servers). */
export type GamePause = {
  reason: 'referee' | 'hardware';
  at: string;
  faults: PauseFault[];
};

/** A badge in its 5 s grace period after the link dropped: orange, not a fault yet. */
export type HardwareWarning = {
  kind: 'badge-link-dropping';
  stationName: string;
  badgeName: string;
  since: string;
};

export type GameHardware = { faults: HardwareFault[]; warnings: HardwareWarning[] };

export function faultKey(fault: Pick<HardwareFault, 'kind' | 'stationName' | 'badgeName'>): string {
  return `${fault.kind}|${fault.stationName}|${fault.badgeName}`;
}

/** "purple" → "Purple", for the start of a sentence. */
function nameOf(badgeName: string): string {
  return badgeName.charAt(0).toUpperCase() + badgeName.slice(1);
}

/** What went wrong, in a few words: the paused banner. */
export function faultHeadline(fault: HardwareFault): string {
  const name = nameOf(fault.badgeName);
  switch (fault.kind) {
    case 'nfc-failed':
      return `${name}'s NFC reader stopped responding`;
    case 'nfc-missing':
      return `${name}'s NFC reader wasn't found`;
    case 'badge-lost':
      return `${name}'s badge lost its connection`;
    case 'controller-lost':
      return `controller ${fault.stationName} stopped reporting`;
  }
}

/** What went wrong and what to check: the hardware problem dialog (hardware-failures.md 5.2). */
export function faultExplanation(fault: HardwareFault): string {
  const name = nameOf(fault.badgeName);
  switch (fault.kind) {
    case 'nfc-failed':
      return `${name}'s NFC reader stopped responding${fault.detail ? ` (${fault.detail})` : ''}. Check the cable between the badge and the reader.`;
    case 'nfc-missing':
      return `${name}'s NFC reader wasn't found when the badge started. Check the cable, then restart the badge.`;
    case 'badge-lost':
      return `${name}'s badge lost its connection to the controller. The battery may be flat.`;
    case 'controller-lost':
      return `Controller ${fault.stationName} stopped reporting. It may be off or offline.`;
  }
}

/** "Paused: Purple's NFC reader stopped responding", or plain "Paused" for the referee's own pause. */
export function pauseSummary(pause: GamePause | null | undefined): string {
  const open = pause?.reason === 'hardware' ? pause.faults.filter((fault) => !fault.resolvedBy) : [];
  if (open.length === 0) return 'Paused';
  const first = faultHeadline(open[0]);
  const more = open.length > 1 ? ` (+${open.length - 1} more)` : '';
  return `Paused: ${first.charAt(0).toUpperCase()}${first.slice(1)}${more}`;
}

/** A player chip's health from the game's live faults and warnings (orange / red name, 5.1). */
export function badgeHealthInGame(badgeName: string, hardware: GameHardware): BadgeHealth {
  const fault = hardware.faults.find((candidate) => candidate.badgeName === badgeName);
  if (fault) return { level: 'fault', reason: fault.kind, detail: fault.detail };
  if (hardware.warnings.some((warning) => warning.badgeName === badgeName)) {
    return { level: 'warning', reason: 'badge-link-dropping' };
  }
  return { level: 'healthy' };
}
