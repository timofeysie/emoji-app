import type { GamePhase } from '@emoji-app/land-grab-protocol';

export const PHASE_LABEL: Record<GamePhase, string> = {
  ready: 'Not open yet',
  lobby: 'Open for joining',
  countdown: 'Starting',
  playing: 'Playing',
  results: 'Results',
};
