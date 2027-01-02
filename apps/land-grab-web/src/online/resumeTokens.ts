/**
 * The secret that wins this person's place back, per game. In `sessionStorage`,
 * so it survives a reload but another tab is another player.
 */
const keyOf = (gameId: string) => `landgrab:resume:${gameId}`;

export function loadResumeToken(gameId: string): string | undefined {
  try {
    return window.sessionStorage.getItem(keyOf(gameId)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Remember a token, or forget it with `undefined`. */
export function saveResumeToken(gameId: string, token: string | undefined): void {
  try {
    if (token === undefined) window.sessionStorage.removeItem(keyOf(gameId));
    else window.sessionStorage.setItem(keyOf(gameId), token);
  } catch {
    // Without storage, only a reload loses the place.
  }
}
