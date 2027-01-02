import { useEffect, useState } from 'react';
import { authFetch } from '../../auth/authFetch';
import { RoundSettingsFields, type RoundSettings } from '../../game-authoring/RoundSettingsFields';
import { GAME_LIMITS } from '../../game-authoring/game-limits';

/**
 * The referee's round settings on the game page
 * (docs/hashbrown/creating-games-with-hashbrown-improvements.md, R6): saved
 * at once with `POST /api/games/:id/settings`, and locked while the game is
 * being played. Leitner games always open their rounds by themselves.
 */
export function GameRoundSettings({
  gameId,
  state,
  isLeitner,
  autoAdvance,
  revealSeconds,
  onlyOneCorrect,
  keepTrying,
  onSaved,
}: {
  gameId: string;
  state: string;
  isLeitner: boolean;
  /** Absent on older servers. */
  autoAdvance?: boolean;
  revealSeconds?: number;
  /** Absent on older servers and games made before it: off. */
  onlyOneCorrect?: boolean;
  keepTrying?: boolean;
  onSaved: () => void;
}) {
  const stored: RoundSettings = {
    autoAdvance: isLeitner || autoAdvance === true,
    revealSeconds: revealSeconds ?? GAME_LIMITS.defaultRevealSeconds,
    onlyOneCorrect: onlyOneCorrect === true,
    keepTrying: keepTrying === true,
  };
  const [value, setValue] = useState(stored);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Follow the game when it reloads.
  useEffect(() => {
    setValue(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored.autoAdvance, stored.revealSeconds, stored.onlyOneCorrect, stored.keepTrying]);

  const active = state === 'active';

  const save = async (next: RoundSettings) => {
    const previous = value;
    setValue(next);
    setSaving(true);
    setError(null);
    try {
      const body: Partial<RoundSettings> = { revealSeconds: next.revealSeconds };
      if (!isLeitner) {
        body.autoAdvance = next.autoAdvance;
        body.onlyOneCorrect = next.onlyOneCorrect;
        body.keepTrying = next.keepTrying;
      }
      const res = await authFetch(`/api/games/${gameId}/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const failed = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(failed.error ?? `Server returned ${res.status}`);
      }
      onSaved();
    } catch (err) {
      setValue(previous);
      setError(err instanceof Error ? err.message : 'Could not save the settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mb-4 rounded-lg border bg-background p-3" data-testid="round-settings">
      <p className="mb-2 text-sm font-semibold">Rounds</p>
      <RoundSettingsFields
        idPrefix="game"
        value={value}
        disabled={active || saving}
        autoAdvanceLocked={isLeitner}
        answerRulesHidden={isLeitner}
        note={
          active
            ? 'Pause the game to change this.'
            : isLeitner
              ? 'Leitner games always run on their own.'
              : undefined
        }
        onChange={(next) => void save(next)}
      />
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
    </div>
  );
}
