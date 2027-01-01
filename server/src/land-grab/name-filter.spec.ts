import { cleanGameName, cleanPlayerName, hasBadWord } from './name-filter';

describe('name filter', () => {
  it.each([
    'fuck', 'FUCK you', 'xXfuckerXx', 'fuuuuck', 'f.u.c.k', 'f u c k', 'sh1t', 'sh!t', 'a$$', 'ＦＵＣＫ', 'fück',
    'f\u200buck', 'big ass', '씨발', '시발놈', '씨이발'.replace('이', ''), '개새끼야', '병신', 'ㅅㅂ', 'ㅅ ㅂ', '자지', '씨발'.normalize('NFD'),
  ])('refuses %s', (name) => expect(hasBadWord(name)).toBe(true));

  it.each([
    'Ada', 'Player 455', 'Class 4B', 'Cassandra', 'Essex', 'Scunthorpe', 'Therapist', 'Peacock', 'Swank', 'Title',
    '티모', '김민준', '자지마', '보지마', '2026-12-31-23-15', 'José', '🚀',
  ])('allows %s', (name) => expect(hasBadWord(name)).toBe(false));

  it('gives a player a safe name instead', () => {
    expect(cleanPlayerName('José')).toBe('José');
    expect(cleanPlayerName('shit')).toMatch(/^Player\d{3}$/);
    expect(cleanPlayerName('\u200b\u3164')).toMatch(/^Player\d{3}$/);
    expect(cleanPlayerName('\u202eadA')).toBe('adA');
  });

  it('names a game after its creation time instead', () => {
    const timestamp = /^\d{4}-\d\d-\d\d-\d\d-\d\d$/;
    expect(cleanGameName('Friday 반')).toBe('Friday 반');
    for (const name of [undefined, '  ', 'shit']) expect(cleanGameName(name)).toMatch(timestamp);
  });
});
