import { useEffect, useRef, useState, type ReactNode } from "react";
import { PLAYERS_PER_GAME, type AvatarGrid } from "@emoji-app/land-grab-core";
import type { RejectReason } from "@emoji-app/land-grab-protocol";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/AlertDialog";
import { colorToHex } from "../game/boardView";
import { GameScreen } from "../game/GameScreen";
import { PlayerAvatarPreview } from "../game/PlayerProfileEditor";
import { DEV_GAME_ID, OnlineSession } from "./onlineSession";
import { INITIAL_ONLINE_STATE, type OnlineState, type RoundResult } from "./onlineState";

const REJECT_TEXT: Record<RejectReason, string> = {
  update_required: "Update LandGrab to play online.",
  game_not_found: "This game isn't running.",
  not_open: "This round has already started.",
  game_full: "This game is full.",
  already_joined: "You have already joined.",
  invalid_message: "The server didn't understand this version of LandGrab.",
};

export interface OnlineGameProps {
  serverUrl: string;
  username: string;
  avatar: AvatarGrid | null;
  onHome: () => void;
}

/** Online play: lobby, board and results, all following what the server says. */
export function OnlineGame({ serverUrl, username, avatar, onHome }: OnlineGameProps) {
  const [state, setState] = useState<OnlineState>(INITIAL_ONLINE_STATE);
  const [attempt, setAttempt] = useState(0);
  const sessionRef = useRef<OnlineSession | null>(null);

  useEffect(() => {
    setState(INITIAL_ONLINE_STATE);
    const session = new OnlineSession(serverUrl, DEV_GAME_ID, setState);
    sessionRef.current = session;
    return () => session.close();
  }, [serverUrl, attempt]);

  const { connection, rejected, game, playerId, round, result } = state;

  if (connection === "closed") {
    return (
      <OnlineCard title={game ? "Connection lost" : "Can't connect"}>
        <p className="home-copy" role="alert">
          {rejected ? REJECT_TEXT[rejected] : "The game server can't be reached. You can still practise offline."}
        </p>
        <div className="home-menu">
          <button
            type="button"
            className="home-menu-button home-menu-button-primary"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
          <HomeButton onHome={onHome} />
        </div>
      </OnlineCard>
    );
  }

  if (!game) {
    return (
      <OnlineCard title="Online">
        <p className="home-copy" role="status">Connecting…</p>
        <div className="home-menu">
          <HomeButton onHome={onHome} />
        </div>
      </OnlineCard>
    );
  }

  if (round && (game.phase === "playing" || game.phase === "results")) {
    return (
      <GameScreen
        view={round.view}
        playerId={playerId}
        onSteer={(direction) => sessionRef.current?.steer(direction)}
      >
        <button type="button" className="online-leave-button" onClick={onHome}>
          Leave
        </button>
        {playerId === null && game.phase === "playing" && (
          <p className="online-watching" role="status">
            Watching. You can join the next round.
          </p>
        )}
        <AlertDialog open={game.phase === "results" && result !== null} onOpenChange={onHome}>
          {result && (
            <AlertDialogContent data-testid="landgrab-online-results" className="dialog result-dialog">
              <AlertDialogHeader>
                <AlertDialogTitle>{resultTitle(result)}</AlertDialogTitle>
              </AlertDialogHeader>
              <ResultList result={result} />
              <p className="online-note">The lobby for the next round opens soon.</p>
              <AlertDialogFooter>
                <AlertDialogCancel onClick={onHome}>Home</AlertDialogCancel>
              </AlertDialogFooter>
            </AlertDialogContent>
          )}
        </AlertDialog>
      </GameScreen>
    );
  }

  const joined = playerId !== null;
  const full = game.players.length >= PLAYERS_PER_GAME;
  return (
    <OnlineCard title={game.name}>
      {result && (
        <section className="online-section" aria-label="Last round">
          <h2>Last round: {resultTitle(result)}</h2>
          <ResultList result={result} />
        </section>
      )}
      {game.phase === "lobby" ? (
        <>
          <section className="online-section" aria-label="Players">
            <h2>
              Players {game.players.length}/{PLAYERS_PER_GAME}
            </h2>
            <ul className="online-list" data-testid="landgrab-online-roster">
              {game.players.map((player) => (
                <li key={player.id} className={player.id === playerId ? "online-list-current" : undefined}>
                  <PlayerAvatarPreview avatar={player.avatar} seedColor={colorToHex(player.color)} size={24} />
                  <span>{player.name}</span>
                </li>
              ))}
            </ul>
          </section>
          <p className="online-note" role="status">
            {rejected
              ? REJECT_TEXT[rejected]
              : joined
                ? "You're in. The round starts soon, and bots fill the empty places."
                : full
                  ? REJECT_TEXT.game_full
                  : "Join to play the next round."}
          </p>
        </>
      ) : (
        <p className="home-copy" role="status">
          {game.phase === "playing" ? "Loading the board…" : "Between rounds. The lobby opens soon."}
        </p>
      )}
      <div className="home-menu">
        {game.phase === "lobby" && (
          <button
            type="button"
            className="home-menu-button home-menu-button-primary"
            disabled={joined || full}
            onClick={() => sessionRef.current?.join(username, avatar)}
          >
            {joined ? "Joined" : "Join"}
          </button>
        )}
        <HomeButton onHome={onHome} />
      </div>
    </OnlineCard>
  );
}

function OnlineCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="home-screen">
      <section className="home-card online-card" aria-labelledby="online-title">
        <p className="home-eyebrow">LandGrab online</p>
        <h1 id="online-title">{title}</h1>
        {children}
      </section>
    </main>
  );
}

function HomeButton({ onHome }: { onHome: () => void }) {
  return (
    <button type="button" className="home-menu-button" onClick={onHome}>
      Home
    </button>
  );
}

function ResultList({ result }: { result: RoundResult }) {
  return (
    <ol className="online-list">
      {result.scores.map(({ player, score, isYou }) => (
        <li key={player.id} className={isYou ? "online-list-current" : undefined}>
          <PlayerAvatarPreview avatar={player.avatar} seedColor={colorToHex(player.color)} size={24} />
          <span>{player.name}</span>
          <strong>{score.toLocaleString()}</strong>
        </li>
      ))}
    </ol>
  );
}

function resultTitle(result: RoundResult): string {
  const winner = result.scores.find(({ player }) => player.id === result.winnerId);
  if (winner) return winner.isYou ? "You win" : `${winner.player.name} wins`;
  return result.reason === "error" ? "The round stopped because of a server problem" : "No winner";
}
