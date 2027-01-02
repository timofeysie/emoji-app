declare global {
  interface Window {
    __LAND_GRAB_CONFIG__?: {
      gameServerUrl?: string;
    };
  }
}

/** Where `npm run dev:server` listens. */
const DEV_SERVER_URL = "http://localhost:3000";

/** The multiplayer server, or undefined when this build is for offline practice only. */
export function getGameServerUrl(): string | undefined {
  const value =
    window.__LAND_GRAB_CONFIG__?.gameServerUrl ??
    import.meta.env["VITE_LAND_GRAB_SERVER_URL"] ??
    (import.meta.env.DEV ? DEV_SERVER_URL : undefined);
  const normalized = value?.trim();
  // The server that serves this page is also the game server (see the Dockerfile).
  return normalized === "same-origin" ? window.location.origin : normalized || undefined;
}
