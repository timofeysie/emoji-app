import { expect, test, type Browser, type Page } from '@playwright/test';
import { uniqueId } from '../fixtures/api';

/** LandGrab with a referee (docs/landgrab/multiplayer/multiplayer-plan.md, build step 3). */
const LAND_GRAB_URL = 'http://localhost:5211';

/** A person with their own browser, on the list of online games. */
async function openPlayer(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript((username) => {
    const profile = { schemaVersion: 1, username, avatar: null, setupComplete: true };
    window.localStorage.setItem('landgrab:user-profile', JSON.stringify(profile));
  }, name);
  await page.goto(LAND_GRAB_URL);
  await page.getByRole('button', { name: 'Play online' }).click();
  return page;
}

async function createGame(referee: Page, name: string): Promise<void> {
  await referee.goto('/land-grab');
  await expect(referee.getByLabel('Name')).toHaveValue(/^\d{4}(-\d\d){4}$/);
  await referee.getByLabel('Name').fill(name);
  await referee.getByRole('button', { name: 'Create game' }).click();
  await expect(referee.getByTestId('land-grab-phase')).toHaveText('Not open yet');
}

const pickAndJoin = async (player: Page, game: string) => {
  await player.getByRole('button', { name: game }).click();
  await player.getByRole('button', { name: 'Join' }).click();
  await expect(player.getByText("You're in.")).toBeVisible();
};

test('a referee runs a game from creation to close, and a player drops out and returns', async ({ page: referee, browser }) => {
  test.setTimeout(90_000);
  const name = `Cup ${uniqueId()}`;
  await createGame(referee, name);

  const ada = await openPlayer(browser, 'Ada');
  const bo = await openPlayer(browser, 'shit');
  await expect(ada.getByText('Games', { exact: true })).toBeVisible();
  await expect(ada.getByRole('button', { name })).toHaveCount(0);

  await referee.getByRole('button', { name: 'Open for Joining' }).click();
  await expect(referee.getByRole('button', { name: 'Start' })).toBeDisabled();
  await pickAndJoin(ada, name);
  await pickAndJoin(bo, name);
  const roster = referee.getByTestId('land-grab-roster');
  await expect(roster.getByText('Ada')).toBeVisible();
  await expect(roster.getByText(/^Player\d{3}$/)).toBeVisible();

  await referee.getByRole('button', { name: 'Start' }).click();
  await expect(ada.getByRole('timer')).toBeVisible();
  await expect(referee.getByTestId('land-grab-phase')).toHaveText('Playing', { timeout: 10_000 });
  await expect(ada.locator('canvas')).toHaveCount(1);

  // Ada's page reloads: a bot takes over, until she opens the game again.
  await ada.reload();
  const adaRow = roster.getByRole('listitem').filter({ hasText: 'Ada' });
  await expect(adaRow.getByText('bot')).toBeVisible();
  await ada.getByRole('button', { name: 'Play online' }).click();
  await ada.getByRole('button', { name }).click();
  await expect(ada.locator('canvas')).toHaveCount(1);
  await expect(adaRow.getByText('bot')).toHaveCount(0);
  await expect(ada.getByText('Watching.')).toHaveCount(0);

  referee.on('dialog', (dialog) => void dialog.accept());
  await referee.getByRole('button', { name: /^Remove Player\d{3}$/ }).click();
  await expect(bo.getByText('The referee took you out of this game.')).toBeVisible();

  await referee.getByRole('button', { name: 'End Round' }).click();
  await expect(referee.getByText('No winner.')).toBeVisible();
  await expect(ada.getByTestId('landgrab-online-results')).toContainText('No winner');

  await referee.getByRole('button', { name: 'Open Next Round' }).click();
  await ada.getByRole('button', { name: 'Join' }).click();
  await expect(roster.getByText('Ada')).toBeVisible();
  await referee.getByRole('button', { name: 'Cancel' }).click();
  await referee.getByRole('button', { name: 'Close Game' }).click();
  await expect(referee).toHaveURL(/\/land-grab$/);
  await expect(ada.getByText('The referee closed this game.')).toBeVisible();
});

test('two games run at once, each with its own players', async ({ page: referee, browser }) => {
  test.setTimeout(90_000);
  const names = [`One ${uniqueId()}`, `Two ${uniqueId()}`];
  for (const [index, name] of names.entries()) {
    await createGame(referee, name);
    await referee.getByRole('button', { name: 'Open for Joining' }).click();
    await pickAndJoin(await openPlayer(browser, `Solo${index}`), name);
    await referee.getByRole('button', { name: 'Start' }).click();
    await expect(referee.getByTestId('land-grab-phase')).toHaveText('Playing', { timeout: 10_000 });
    const roster = referee.getByTestId('land-grab-roster');
    await expect(roster.getByRole('listitem')).toHaveCount(8);
    await expect(roster.getByText(`Solo${index}`)).toBeVisible();
    await expect(roster.getByText(`Solo${1 - index}`)).toHaveCount(0);
  }
  await referee.goto('/land-grab');
  for (const name of names) await expect(referee.getByRole('button', { name })).toContainText('Playing');
});
