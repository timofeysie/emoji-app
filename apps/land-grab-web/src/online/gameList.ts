import { gameListSchema, LAND_GRAB_GAMES_PATH, type GameSummary } from "@emoji-app/land-grab-protocol";

/** The games people can see on a server. Throws if it can't be reached. */
export async function fetchGames(serverUrl: string, signal?: AbortSignal): Promise<GameSummary[]> {
  const response = await fetch(new URL(LAND_GRAB_GAMES_PATH, serverUrl), { signal });
  if (!response.ok) throw new Error(`Game list failed: ${response.status}`);
  const { games } = gameListSchema.parse(await response.json());
  // With sign-in turned off for development, the server takes everyone for a referee.
  return games.filter((game) => game.phase !== "ready");
}
