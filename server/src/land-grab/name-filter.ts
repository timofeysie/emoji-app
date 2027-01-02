import { randomInt } from 'crypto';
import { defaultGameName } from '@emoji-app/land-grab-protocol';

/**
 * Keeps bad words out of player and game names, in English and Korean
 * (docs/landgrab/multiplayer/multiplayer-plan.md, "Names and avatars"). A word
 * list can't catch everything: the referee can also remove a player.
 */

/** Bad wherever they appear, even inside a longer word. */
const ANYWHERE = [
  'fuck', 'shit', 'nigger', 'nigga', 'faggot', 'bitch', 'whore', 'asshole', 'pussy', 'slut', 'dildo', 'bastard',
  'retard', 'hitler', 'blowjob', 'penis', 'vagina', 'porno',
  '씨발', '시발', '씨팔', '씨빨', '쌍년', '썅', '병신', '븅신', '개새끼', '개새기', '개색기', '지랄', '좆', '섹스',
  '니애미', '느금마', '엠창', '창녀', '걸레년', '미친년', '미친놈', '한남충', '김치녀', '쪽바리', '짱깨',
  'ㅅㅂ', 'ㅆㅂ', 'ㅂㅅ', 'ㅈㄹ', 'ㄱㅅㄲ',
];

/** Bad only as a whole word: they are also part of harmless ones, like "class" or "보지마" (don't look). */
const WHOLE_WORD = [
  'ass', 'cunt', 'cunts', 'cock', 'cocks', 'cum', 'anal', 'anus', 'tit', 'tits', 'boobs', 'sex', 'sexy', 'porn',
  'fag', 'fags', 'rape', 'rapist', 'nazi', 'nazis', 'kkk', 'jizz', 'wank', 'wanker', 'twat', 'kike', 'spic',
  'chink', 'gook', 'coon', 'tranny', 'dyke',
  '보지', '자지', '강간', '야동', '씹',
];

const LOOKALIKES: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i',
};

/** One form for the different ways to write the same text: case, width, accents and Korean jamo. */
function normalise(text: string): string {
  return text.normalize('NFKD').replace(/[\p{C}\u0300-\u036f]/gu, '').toLowerCase().normalize('NFC');
}

/** Each character may repeat, so "fuuuck" matches "fuck". */
function pattern(word: string): string {
  return [...normalise(word)].map((char) => `${char}+`).join('');
}

const BAD_WORD = new RegExp(
  `${ANYWHERE.map(pattern).join('|')}|^(?:${WHOLE_WORD.map(pattern).join('|')})$`,
  'u',
);

/** The words in a name. Single characters in a row count as one word, so "f.u c k" is seen. */
function wordsOf(text: string): string[] {
  const words: string[] = [];
  let spelled = '';
  for (const part of text.split(/[^\p{L}\p{N}]+/u)) {
    if ([...part].length === 1) {
      spelled += part;
      continue;
    }
    words.push(spelled, part);
    spelled = '';
  }
  words.push(spelled);
  return words.filter(Boolean);
}

export function hasBadWord(name: string): boolean {
  const text = normalise(name);
  // Digits stand for letters only next to real ones: "455" is just a number.
  const decoded = text.replace(/[^\s._-]+/gu, (word) =>
    /\p{L}/u.test(word) ? word.replace(/[013457@$!]/g, (char) => LOOKALIKES[char]) : word,
  );
  return [...wordsOf(text), ...wordsOf(decoded)].some((word) => BAD_WORD.test(word));
}

const INVISIBLE = /[\p{C}\u115f\u1160\u3164\uffa0]/gu;

/** Without invisible characters, which could hide words or reverse the text around them. */
function visible(name: string): string {
  return name.replace(INVISIBLE, '').trim();
}

/** The name to show for a player, or one like `Player482` instead of a bad one. */
export function cleanPlayerName(name: string): string {
  const shown = visible(name);
  return shown && !hasBadWord(shown) ? shown : `Player${randomInt(100, 1000)}`;
}

/** The name to show for a game: its creation time when there is none, or a bad one. */
export function cleanGameName(name = ''): string {
  const shown = visible(name);
  return shown && !hasBadWord(shown) ? shown : defaultGameName();
}
