import { Checkbox } from '../shared/checkbox';
import { Label } from '../shared/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../shared/select';
import { GAME_LIMITS } from './game-limits';

export type RoundSettings = { autoAdvance: boolean; revealSeconds: number };

const REVEAL_CHOICES = Array.from(
  { length: GAME_LIMITS.maxRevealSeconds - GAME_LIMITS.minRevealSeconds + 1 },
  (_, i) => GAME_LIMITS.minRevealSeconds + i,
);

/**
 * "Rounds open by themselves" and the answer reveal time
 * (docs/hashbrown/creating-games-with-hashbrown-improvements.md, Improvement 3),
 * on the Draft Game page and the game page. The reveal stops at 9 s: the
 * badge shows the countdown as one digit.
 */
export function RoundSettingsFields({
  idPrefix,
  value,
  onChange,
  disabled = false,
  autoAdvanceLocked = false,
  note,
}: {
  idPrefix: string;
  value: RoundSettings;
  onChange: (next: RoundSettings) => void;
  disabled?: boolean;
  /** Leitner games always open their rounds by themselves. */
  autoAdvanceLocked?: boolean;
  /** Why the fields can't change now, or anything else to say under them. */
  note?: string;
}) {
  const autoId = `${idPrefix}-auto-advance`;
  const revealId = `${idPrefix}-reveal`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Checkbox
          id={autoId}
          checked={value.autoAdvance}
          disabled={disabled || autoAdvanceLocked}
          onCheckedChange={(checked) => onChange({ ...value, autoAdvance: checked === true })}
        />
        <Label htmlFor={autoId}>Rounds open by themselves</Label>
      </div>
      <div className="flex items-center gap-2 text-sm">
        <Label htmlFor={revealId} className="font-normal">
          Reveal answers for
        </Label>
        <Select
          value={String(value.revealSeconds)}
          disabled={disabled}
          onValueChange={(seconds) => onChange({ ...value, revealSeconds: Number(seconds) })}
        >
          <SelectTrigger id={revealId} className="h-8 w-16">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {REVEAL_CHOICES.map((seconds) => (
              <SelectItem key={seconds} value={String(seconds)}>
                {seconds}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span>seconds</span>
      </div>
      <p className="text-xs text-muted-foreground">
        {value.autoAdvance
          ? 'After each answer reveal, the next round opens by itself, and the game ends after the last round. Pause the game to hold the class.'
          : 'You open each round. The reveal time applies once rounds open by themselves.'}
        {note ? ` ${note}` : ''}
      </p>
    </div>
  );
}
