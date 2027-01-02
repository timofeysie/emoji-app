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
import { OnlineSession } from "./onlineSession";
import { INITIAL_ONLINE_STATE, type OnlineState, type RoundResult } from "./onlineState";

const REJECT_TEXT: Record<RejectReason, string> = {
  update_required: "Update LandGrab to play online.",
  game_not_found: "This game isn't running any more.",
  not_open: "This round has already started.",
  game_full: "This game is full.",
  already_joined: "You have already joined.",
  invalid_message: "The server didn't understand this version of LandGrab.",
  removed: "The referee took you out of this game.",
  game_closed: "The referee closed this game.",
  replaced: "You are playing this game in another window.",
};

/** For testers: add `?stats` to the address to see the delay and turn prediction off. */
const SHOW_STATS = new URLSearchParams(window.location.search).has("stats");

const RECONNECTING_TEXT = "Connection lost. Reconnecting…";

export interface OnlineGameProps {
  serverUrl: string;
  gameId: string;
  username: string;
  avatar: AvatarGrid | null;
  /** Back to the list of games. */
  onLeave: () => void;
}

/** One online game: lobby, board and results, all following what the server says. */
export function OnlineGame({ serverUrl, gameId, username, avatar, onLeave }: OnlineGameProps) {
  const [state, setState] = useState<OnlineState>(INITIAL_ONLINE_STATE);
  const [attempt, setAttempt] = useState(0);
  const sessionRef = useRef<OnlineSession | null>(null);

  useEffect(() => {
    setState(INITIAL_ONLINE_STATE);
    const session = new OnlineSession(serverUrl, gameId, setState);
    sessionRef.current = session;
    return () => session.close();
  }, [serverUrl, gameId, attempt]);

  const leave = () => {
    sessionRef.current?.leave();
    onLeave();
  };

  const { connection, rejected, removed, game, playerId, round, result } = state;

  const showsResults = game?.phase === "results" && round !== null && result !== null;

  // A game closed after its last round still shows the results.
  if (connection === "closed" && !(showsResults && rejected === "game_closed")) {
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
          <GamesButton onClick={leave} />
        </div>
      </OnlineCard>
    );
  }

  if (!game) {
    return (
      <OnlineCard title="Online">
        <p className="home-copy" role="status">Connecting…</p>
        <div className="home-menu">
          <GamesButton onClick={leave} />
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
        slideMs={state.tickMs}
      >
        {SHOW_STATS && <ConnectionStats session={sessionRef.current} />}
        <button type="button" className="online-leave-button" onClick={leave}>
          Leave
        </button>
        {(connection === "reconnecting" || (playerId === null && game.phase === "playing")) && (
          <p className="online-watching" role="status">
            {connection === "reconnecting"
              ? RECONNECTING_TEXT
              : removed
                ? REJECT_TEXT.removed
                : "Watching. You can join the next round."}
          </p>
        )}
        <AlertDialog open={showsResults} onOpenChange={leave}>
          {result && (
            <AlertDialogContent data-testid="landgrab-online-results" className="dialog result-dialog">
              <AlertDialogHeader>
                <AlertDialogTitle>{resultTitle(result)}</AlertDialogTitle>
              </AlertDialogHeader>
              <ResultList result={result} />
              <p className="online-note">
                {rejected === "game_closed" ? REJECT_TEXT.game_closed : "Stay here to join the next round when the referee opens it."}
              </p>
              <AlertDialogFooter>
                <AlertDialogCancel onClick={leave}>Leave</AlertDialogCancel>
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
      {game.countdownMs !== null && <Countdown ms={game.countdownMs} />}
      {game.phase === "lobby" || game.phase === "countdown" ? (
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
            {connection === "reconnecting"
              ? RECONNECTING_TEXT
              : lobbyText({ removed, rejected, joined, full, counting: game.phase === "countdown" })}
          </p>
        </>
      ) : (
        <p className="home-copy" role="status">
          {game.phase === "playing" ? "Loading the board…" : "Waiting for the referee to open the game."}
        </p>
      )}
      <div className="home-menu">
        {game.phase === "lobby" && (
          <button
            type="button"
            className="home-menu-button home-menu-button-primary"
            disabled={joined || full || removed || connection !== "open"}
            onClick={() => sessionRef.current?.join(username, avatar)}
          >
            {joined ? "Joined" : "Join"}
          </button>
        )}
        <GamesButton onClick={leave} />
      </div>
    </OnlineCard>
  );
}

export function OnlineCard({ title, children }: { title: string; children: ReactNode }) {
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

function ConnectionStats({ session }: { session: OnlineSession | null }) {
  const [predicting, setPredicting] = useState(true);
  useEffect(() => session?.setPredicting(predicting), [session, predicting]);
  const { delayMs, corrections } = session?.stats() ?? { delayMs: null, corrections: 0 };
  return (
    <div className="online-stats" data-testid="landgrab-online-stats">
      <span>
        Delay {delayMs === null ? "…" : `${Math.round(delayMs)} ms`} · {corrections} corrections
      </span>
      <label>
        <input
          type="checkbox"
          checked={predicting}
          onChange={(event) => {
            setPredicting(event.target.checked);
            // The steering keys do nothing while a form control has the focus.
            event.target.blur();
          }}
        />
        Hide delay
      </label>
    </div>
  );
}

function GamesButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="home-menu-button" onClick={onClick}>
      Leave
    </button>
  );
}

/** Whole seconds left, counted down here from what the server said. */
function Countdown({ ms }: { ms: number }) {
  const [left, setLeft] = useState(ms);
  useEffect(() => {
    const endsAt = performance.now() + ms;
    const update = () => setLeft(Math.max(0, endsAt - performance.now()));
    update();
    const timer = setInterval(update, 100);
    return () => clearInterval(timer);
  }, [ms]);
  return (
    <p className="online-countdown" role="timer" aria-label="Seconds until the round starts">
      {Math.ceil(left / 1000)}
    </p>
  );
}

function lobbyText(lobby: {
  removed: boolean;
  rejected: RejectReason | null;
  joined: boolean;
  full: boolean;
  counting: boolean;
}): string {
  if (lobby.removed) return REJECT_TEXT.removed;
  if (lobby.rejected) return REJECT_TEXT[lobby.rejected];
  if (lobby.counting) return lobby.joined ? "Get ready!" : "The round is starting. You can watch, and join the next one.";
  if (lobby.joined) return "You're in. The referee starts the round, and bots fill the empty places.";
  return lobby.full ? REJECT_TEXT.game_full : "Join to play the next round.";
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
