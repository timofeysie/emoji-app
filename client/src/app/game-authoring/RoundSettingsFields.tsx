import { Checkbox } from '../shared/checkbox';
import { Label } from '../shared/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../shared/select';
import { GAME_LIMITS } from './game-limits';

export type RoundSettings = {
  autoAdvance: boolean;
  revealSeconds: number;
  /** The first correct scan wins the round and ends it (docs/real-time-game/only-one-correct-answer-option.md). */
  onlyOneCorrect: boolean;
  /** A wrong scan doesn't use up the badge's answer. */
  keepTrying: boolean;
};

const REVEAL_CHOICES = Array.from(
  { length: GAME_LIMITS.maxRevealSeconds - GAME_LIMITS.minRevealSeconds + 1 },
  (_, i) => GAME_LIMITS.minRevealSeconds + i,
);

/**
 * "Rounds open by themselves" and the answer reveal time
 * (docs/hashbrown/creating-games-with-hashbrown-improvements.md, Improvement 3),
 * and who can answer a round: "Only one correct" and "Keep trying"
 * (docs/real-time-game/only-one-correct-answer-option.md), on the Draft Game
 * page and the game page. The reveal stops at 9 s: the badge shows the
 * countdown as one digit.
 */
export function RoundSettingsFields({
  idPrefix,
  value,
  onChange,
  disabled = false,
  autoAdvanceLocked = false,
  answerRulesHidden = false,
  note,
}: {
  idPrefix: string;
  value: RoundSettings;
  onChange: (next: RoundSettings) => void;
  disabled?: boolean;
  /** Leitner games always open their rounds by themselves. */
  autoAdvanceLocked?: boolean;
  /** Leitner games have one player: no "only one correct" or "keep trying". */
  answerRulesHidden?: boolean;
  /** Why the fields can't change now, or anything else to say under them. */
  note?: string;
}) {
  const autoId = `${idPrefix}-auto-advance`;
  const revealId = `${idPrefix}-reveal`;
  const onlyOneId = `${idPrefix}-only-one-correct`;
  const keepTryingId = `${idPrefix}-keep-trying`;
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
      {!answerRulesHidden && (
        <>
          <div className="mt-1 flex items-center gap-2">
            <Checkbox
              id={onlyOneId}
              checked={value.onlyOneCorrect}
              disabled={disabled}
              onCheckedChange={(checked) => onChange({ ...value, onlyOneCorrect: checked === true })}
            />
            <Label htmlFor={onlyOneId}>Only one correct</Label>
          </div>
          <p className="text-xs text-muted-foreground">
            {value.onlyOneCorrect
              ? "The first badge to scan the correct card wins the round, and the round ends. Badges that hadn't scanned are shown an orange X."
              : 'Every badge can find the correct card. The round ends when every badge has answered.'}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <Checkbox
              id={keepTryingId}
              checked={value.keepTrying}
              disabled={disabled}
              onCheckedChange={(checked) => onChange({ ...value, keepTrying: checked === true })}
            />
            <Label htmlFor={keepTryingId}>Keep trying after a wrong answer</Label>
          </div>
          <p className="text-xs text-muted-foreground">
            {value.keepTrying
              ? 'A wrong scan shows the red X, then the badge can scan again.'
              : 'Each badge gets one answer per round.'}
          </p>
        </>
      )}
    </div>
  );
}
