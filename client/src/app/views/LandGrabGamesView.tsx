import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, Plus } from 'lucide-react';
import { defaultGameName, MAX_NAME_LENGTH, type GameSummary } from '@emoji-app/land-grab-protocol';
import { createLandGrabGame, listLandGrabGames } from '../land-grab/land-grab-api';
import { PHASE_LABEL } from '../land-grab/phases';
import { Button } from '../shared/button';
import { Input } from '../shared/input';
import { Label } from '../shared/label';

const REFRESH_MS = 3_000;

/** `/land-grab`: every LandGrab game, and a form for a new one (docs/landgrab/multiplayer). */
export function LandGrabGamesView() {
  const navigate = useNavigate();
  const [games, setGames] = useState<GameSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [name, setName] = useState(() => defaultGameName());
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const next = await listLandGrabGames();
        if (stopped) return;
        setGames(next);
        setListError(null);
      } catch (error) {
        if (stopped) return;
        setListError(error instanceof Error ? error.message : 'Could not reach server.');
      }
      timer = setTimeout(() => void refresh(), REFRESH_MS);
    };
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  const onCreate = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setCreateError(null);
    try {
      const game = await createLandGrabGame(name);
      navigate(`/land-grab/${game.id}`);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Could not create the game.');
      setCreating(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-bold">LandGrab games</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Create a game, open it for joining, then start the round. Games are only kept until the server restarts.
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void onCreate(event)}>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="land-grab-name">Name</Label>
          <Input
            id="land-grab-name"
            className="w-64"
            value={name}
            maxLength={MAX_NAME_LENGTH}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <Button type="submit" disabled={creating}>
          {creating ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
          Create game
        </Button>
      </form>

      {(createError ?? listError) && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {createError ?? listError}
        </div>
      )}
      {games?.length === 0 && (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No games yet.</div>
      )}
      {games && games.length > 0 && (
        <div className="flex flex-col gap-2">
          {games.map((game) => (
            <button
              key={game.id}
              type="button"
              className="flex w-full items-center gap-3 rounded-lg border bg-card px-4 py-3 text-left hover:bg-accent"
              onClick={() => navigate(`/land-grab/${game.id}`)}
            >
              <span className="min-w-0 flex-1 truncate font-semibold">{game.name}</span>
              <span className="text-xs text-muted-foreground">
                {game.playerCount} {game.playerCount === 1 ? 'player' : 'players'}
              </span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                {PHASE_LABEL[game.phase]}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
