import { useEffect, useState } from "react";
import { PLAYERS_PER_GAME, type AvatarGrid } from "@emoji-app/land-grab-core";
import type { GameSummary } from "@emoji-app/land-grab-protocol";
import { fetchGames } from "./gameList";
import { OnlineCard, OnlineGame } from "./OnlineGame";

const REFRESH_MS = 3_000;

export interface OnlinePlayProps {
  serverUrl: string;
  username: string;
  avatar: AvatarGrid | null;
  onHome: () => void;
}

/** Online play: pick one of the referees' games, then play it. */
export function OnlinePlay({ onHome, ...player }: OnlinePlayProps) {
  const [gameId, setGameId] = useState<string | null>(null);
  if (gameId !== null) return <OnlineGame {...player} gameId={gameId} onLeave={() => setGameId(null)} />;
  return <GameList serverUrl={player.serverUrl} onPick={setGameId} onHome={onHome} />;
}

function GameList({ serverUrl, onPick, onHome }: {
  serverUrl: string;
  onPick: (gameId: string) => void;
  onHome: () => void;
}) {
  const [games, setGames] = useState<GameSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const next = await fetchGames(serverUrl, abort.signal);
        if (abort.signal.aborted) return;
        setGames(next);
        setFailed(false);
      } catch {
        if (abort.signal.aborted) return;
        setFailed(true);
      }
      timer = setTimeout(() => void refresh(), REFRESH_MS);
    };
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [serverUrl]);

  return (
    <OnlineCard title={failed ? "Can't connect" : "Games"}>
      {failed ? (
        <p className="home-copy" role="alert">
          The game server can't be reached. Still trying. You can practise offline meanwhile.
        </p>
      ) : games === null ? (
        <p className="home-copy" role="status">Connecting…</p>
      ) : games.length === 0 ? (
        <p className="home-copy" role="status">
          No games are open yet. They appear here when a referee opens one.
        </p>
      ) : (
        <ul className="online-games" data-testid="landgrab-online-games">
          {games.map((game) => (
            <li key={game.id}>
              <button type="button" className="home-menu-button online-game-button" onClick={() => onPick(game.id)}>
                <span>{game.name}</span>
                <small>{phaseText(game)}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="home-menu">
        <button type="button" className="home-menu-button" onClick={onHome}>
          Home
        </button>
      </div>
    </OnlineCard>
  );
}

function phaseText({ phase, playerCount }: GameSummary): string {
  if (phase === "lobby") return `Open · ${playerCount}/${PLAYERS_PER_GAME} players`;
  return phase === "results" ? "Between rounds" : "Playing now · watch";
}
