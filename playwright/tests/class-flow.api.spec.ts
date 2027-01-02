import { expect, test, type GameSetup } from '../fixtures/game';
import type { Api } from '../fixtures/api';

/**
 * Class games whose rounds open by themselves
 * (docs/hashbrown/creating-games-with-hashbrown-improvements.md, Improvement 3):
 * the Leitner continuous flow, switched on per game, with the game's own
 * reveal time. These tests wait the real countdowns.
 */

const START_COUNTDOWN_MS = 5_000;
/** The shortest reveal, to keep the test quick. */
const REVEAL_S = 3;

type PlayView = {
  state: string;
  countdown: { reason: 'start' | 'next'; opensAt: string; opensInMs: number } | null;
  currentQuestion: { id: string; sequence: number } | null;
};

async function playView(api: Api, gameId: string): Promise<PlayView> {
  const response = await api.request.get(`/api/games/${gameId}/play`);
  expect(response.status()).toBe(200);
  return (await response.json()) as PlayView;
}

async function waitForRound(api: Api, setup: GameSetup, sequence: number, withinMs: number): Promise<number> {
  const started = Date.now();
  await expect
    .poll(async () => (await playView(api, setup.gameId)).currentQuestion?.sequence ?? null, {
      timeout: withinMs + 5_000,
      intervals: [250],
      message: `round ${sequence} should open by itself`,
    })
    .toBe(sequence);
  return Date.now() - started;
}

async function answerRound(api: Api, setup: GameSetup, index: number): Promise<void> {
  await api.guess({
    gameId: setup.gameId,
    questionId: setup.roundIds[index],
    station: setup.station,
    badgeName: setup.badges['red'],
    slotLabel: 'A',
  });
  // The only badge answered: the round closes by itself.
  await expect
    .poll(async () => (await api.getGame(setup.gameId)).questions.find((q) => q.id === setup.roundIds[index])?.state)
    .toBe('closed');
}

test.describe('class games whose rounds open by themselves', () => {
  test.setTimeout(90_000);

  test('count down into round 1, open the next after the reveal time, and end after the last', async ({ api, games }) => {
    const setup = await games.withStation({ badges: ['red'], rounds: 2 });
    await api.setRoundSettings(setup.gameId, { autoAdvance: true, revealSeconds: REVEAL_S });
    expect(await api.getGame(setup.gameId)).toMatchObject({ autoAdvance: true, revealSeconds: REVEAL_S });

    await api.startGame(setup.gameId);
    const atStart = await playView(api, setup.gameId);
    expect(atStart.currentQuestion).toBeNull();
    expect(atStart.countdown?.reason).toBe('start');
    expect(atStart.countdown!.opensInMs).toBeLessThanOrEqual(START_COUNTDOWN_MS);
    await waitForRound(api, setup, 1, START_COUNTDOWN_MS);

    // Changing the settings mid-game is refused.
    expect((await api.setRoundSettingsRaw(setup.gameId, { autoAdvance: false })).status()).toBe(409);

    await answerRound(api, setup, 0);
    const reveal = await playView(api, setup.gameId);
    expect(reveal.countdown?.reason).toBe('next');
    expect(reveal.countdown!.opensInMs).toBeLessThanOrEqual(REVEAL_S * 1000);
    const nextWait = await waitForRound(api, setup, 2, REVEAL_S * 1000);
    expect(nextWait).toBeGreaterThan(REVEAL_S * 1000 - 1_500);

    // The final round: after the reveal the game ends by itself. A class
    // game isn't exported or deleted: it stays, completed.
    await answerRound(api, setup, 1);
    await expect
      .poll(async () => (await api.getGame(setup.gameId)).state, { timeout: REVEAL_S * 1000 + 5_000 })
      .toBe('completed');
  });

  test('leave a class game without the setting to the referee', async ({ api, games }) => {
    const setup = await games.withStation({ badges: ['red'], rounds: 2 });
    expect(await api.getGame(setup.gameId)).toMatchObject({ autoAdvance: false, revealSeconds: 5 });

    await api.startGame(setup.gameId);
    expect((await playView(api, setup.gameId)).countdown).toBeNull();
    await api.setRoundState(setup.gameId, setup.roundIds[0], 'open');
    await answerRound(api, setup, 0);
    expect((await playView(api, setup.gameId)).countdown).toBeNull();

    // Longer than any countdown: round 2 is still the referee's to open.
    await new Promise((resolve) => setTimeout(resolve, START_COUNTDOWN_MS + 1_000));
    const game = await api.getGame(setup.gameId);
    expect(game.state).toBe('active');
    expect(game.questions.filter((q) => q.state === 'open')).toEqual([]);
  });
});
