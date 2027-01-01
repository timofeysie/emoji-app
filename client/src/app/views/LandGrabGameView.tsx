import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, Loader2 } from 'lucide-react';
import { PLAYERS_PER_GAME } from '@emoji-app/land-grab-core';
import type { GameInfo, RefereeAction, RosterPlayer } from '@emoji-app/land-grab-protocol';
import { closeLandGrabGame, removeLandGrabPlayer, setLandGrabState } from '../land-grab/land-grab-api';
import { PHASE_LABEL } from '../land-grab/phases';
import { useLandGrabGame, type RoundEnd } from '../land-grab/useLandGrabGame';
import { Button } from '../shared/button';

/** `/land-grab/:gameId`: run one LandGrab game. Any signed-in referee can. */
export function LandGrabGameView() {
  const { gameId = '' } = useParams();
  const navigate = useNavigate();
  const { game, ended, connected, gone } = useLandGrabGame(gameId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The page itself changes when the server's `lg.game` arrives, not here.
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach server.');
    } finally {
      setBusy(false);
    }
  };
  const setState = (action: RefereeAction) => () => void run(() => setLandGrabState(gameId, action));
  const close = () =>
    void run(async () => {
      await closeLandGrabGame(gameId);
      navigate('/land-grab');
    });
  const remove = (player: RosterPlayer) => {
    if (!window.confirm(`Remove ${player.name} from this game?`)) return;
    void run(() => removeLandGrabPlayer(gameId, player.id));
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button variant="ghost" size="sm" className="-ml-2 mb-1" onClick={() => navigate('/land-grab')}>
          <ChevronLeft className="mr-1 h-4 w-4" aria-hidden /> LandGrab games
        </Button>
        {game && (
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 truncate text-xl font-bold">{game.name}</h1>
            <span
              className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
              data-testid="land-grab-phase"
            >
              {PHASE_LABEL[game.phase]}
            </span>
          </div>
        )}
      </div>

      {gone ? (
        <p className="text-sm text-muted-foreground">This game is closed.</p>
      ) : !connected ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Connecting…
        </p>
      ) : null}
      {error && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {game && !gone && (
        <>
          <PhaseButtons game={game} disabled={busy || !connected} setState={setState} onClose={close} />
          {ended && <p className="font-medium">{endText(game, ended)}</p>}
          {game.phase !== 'ready' && (
            <Roster game={game} ended={ended} disabled={busy || !connected} onRemove={remove} />
          )}
        </>
      )}
    </div>
  );
}

function PhaseButtons({
  game,
  disabled,
  setState,
  onClose,
}: {
  game: GameInfo;
  disabled: boolean;
  setState: (action: RefereeAction) => () => void;
  onClose: () => void;
}) {
  const closeButton = (
    <Button variant="outline" disabled={disabled} onClick={onClose}>
      Close Game
    </Button>
  );
  switch (game.phase) {
    case 'ready':
      return (
        <div className="flex flex-wrap gap-2">
          <Button disabled={disabled} onClick={setState('open')}>
            Open for Joining
          </Button>
          {closeButton}
        </div>
      );
    case 'lobby':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={disabled || game.players.length === 0} onClick={setState('start')}>
            Start
          </Button>
          <Button variant="outline" disabled={disabled} onClick={setState('cancel')}>
            Cancel
          </Button>
          <span className="text-xs text-muted-foreground">
            {game.players.length === 0 ? 'At least one person must join first.' : 'Bots fill the empty places.'}
          </span>
        </div>
      );
    case 'countdown':
      return <p className="text-sm text-muted-foreground">The round starts in a few seconds.</p>;
    case 'playing':
      return (
        <div>
          <Button variant="destructive" disabled={disabled} onClick={setState('end')}>
            End Round
          </Button>
        </div>
      );
    case 'results':
      return (
        <div className="flex flex-wrap gap-2">
          <Button disabled={disabled} onClick={setState('open')}>
            Open Next Round
          </Button>
          {closeButton}
        </div>
      );
  }
}

function Roster({
  game,
  ended,
  disabled,
  onRemove,
}: {
  game: GameInfo;
  ended: RoundEnd | null;
  disabled: boolean;
  onRemove: (player: RosterPlayer) => void;
}) {
  const scores = new Map(ended?.scores.map(({ playerId, score }) => [playerId, score]));
  const players = ended
    ? [...game.players].sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0))
    : game.players;
  return (
    <section aria-label="Players">
      <h2 className="mb-2 text-sm font-semibold">
        Players {game.players.length}/{PLAYERS_PER_GAME}
      </h2>
      <ul className="flex flex-col gap-1" data-testid="land-grab-roster">
        {players.map((player) => (
          <li key={player.id} className="flex min-h-11 items-center gap-3 rounded-md border bg-card px-3 py-1 text-sm">
            <span
              className="h-3 w-3 shrink-0 rounded-full border"
              style={{ backgroundColor: `#${player.color.toString(16).padStart(6, '0')}` }}
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">{player.name}</span>
            {player.isBot && <span className="text-xs text-muted-foreground">bot</span>}
            {scores.has(player.id) && (
              <span className="font-semibold tabular-nums">{scores.get(player.id)?.toLocaleString()}</span>
            )}
            {!player.isBot && game.phase !== 'results' && (
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                aria-label={`Remove ${player.name}`}
                onClick={() => onRemove(player)}
              >
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function endText(game: GameInfo, { reason, winnerId }: RoundEnd): string {
  const winner = game.players.find((player) => player.id === winnerId);
  if (winner) return `${winner.name} wins`;
  if (reason === 'referee') return 'Round ended by the referee. No winner.';
  if (reason === 'no_people') return 'Everyone left. No winner.';
  return 'The round stopped because of a server problem.';
}
