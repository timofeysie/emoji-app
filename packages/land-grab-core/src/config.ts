/**
 * LandGrab settings shared by the server, the web client and offline practice.
 * The one place to change them: see "Game config" in
 * docs/landgrab/multiplayer/multiplayer-plan.md.
 */

/**
 * Milliseconds per tick at 1× speed. Set to about the expected network round
 * trip (Korea to Sydney). Online clients follow the value the server sends, not
 * the one they were built with.
 */
export const TICK_MS = 160;

/** Multiplayer board size. Practice sizes its board from the window instead. */
export const MULTIPLAYER_ROW_COUNT = 40;
export const MULTIPLAYER_COL_COUNT = 60;

/** Places in a multiplayer game; bots fill the ones people don't take. */
export const PLAYERS_PER_GAME = 8;

/** From the referee's start to the first tick. */
export const COUNTDOWN_MS = 5_000;

/** How long a player who lost their connection can take their boat back. */
export const RECONNECT_MS = 30_000;

/** How long a person's boat may sit at home before it sets off by itself. */
export const IDLE_START_MS = 5_000;

/**
 * How far ahead of the server a client may run its own boat, to hide network
 * delay. At 160 ms per tick this covers a round trip of about a second.
 */
export const MAX_INPUT_LEAD_TICKS = 8;

/** One packed `0xRRGGBB` color per place. The first four match offline practice. */
export const PLAYER_COLORS: readonly number[] = [
  0x38bdf8, // sky
  0xf87171, // red
  0xfacc15, // yellow
  0x4ade80, // green
  0xfb923c, // orange
  0xa78bfa, // violet
  0xf472b6, // pink
  0xe5e7eb, // light gray
];
