import {
  gameListSchema,
  gameSummarySchema,
  LAND_GRAB_GAMES_PATH,
  type GameSummary,
  type RefereeAction,
} from '@emoji-app/land-grab-protocol';
import { authFetch } from '../auth/authFetch';

/**
 * The referee's LandGrab endpoints (docs/landgrab/multiplayer/multiplayer-plan.md,
 * "Referee workflow"). Each throws an `Error` with the server's message.
 */
async function request(method: string, path = '', body?: unknown): Promise<unknown> {
  const response = await authFetch(`${LAND_GRAB_GAMES_PATH}${path}`, {
    method,
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (response.ok) return text ? JSON.parse(text) : undefined;
  let message = `Request failed (${response.status})`;
  try {
    message = (JSON.parse(text) as { error?: string }).error ?? message;
  } catch {
    // Not JSON, for example from a proxy.
  }
  throw new Error(message);
}

export async function listLandGrabGames(): Promise<GameSummary[]> {
  return gameListSchema.parse(await request('GET')).games;
}

export async function createLandGrabGame(name: string): Promise<GameSummary> {
  return gameSummarySchema.parse(await request('POST', '', { name }));
}

export async function setLandGrabState(gameId: string, action: RefereeAction): Promise<void> {
  await request('POST', `/${gameId}/state`, { action });
}

export async function closeLandGrabGame(gameId: string): Promise<void> {
  await request('DELETE', `/${gameId}`);
}

export async function removeLandGrabPlayer(gameId: string, playerId: string): Promise<void> {
  await request('DELETE', `/${gameId}/players/${playerId}`);
}
