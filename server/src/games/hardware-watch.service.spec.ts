import { BadgeStateService } from '../badge-state.service';
import type { GameDataRepository, HardwareFault, WatchedGame } from '../persistence/game-data.repository';
import { BADGE_LOST_GRACE_MS, HardwareWatchService } from './hardware-watch.service';

const GAME_ID = '6650f00000000000000000f0';
const OTHER_GAME_ID = '6650f00000000000000000f1';

describe('HardwareWatchService', () => {
  let games: WatchedGame[];
  let badges: BadgeStateService;
  let watch: HardwareWatchService;
  let broadcast: jest.SpyInstance;
  const autoPause = jest.fn<Promise<void>, [string, HardwareFault[]]>();
  const repository = {
    listWatchedGames: jest.fn(async () => games.map((game) => ({ ...game, badges: [...game.badges] }))),
    getWatchedGame: jest.fn(async (gameId: string) => games.find((game) => game.gameId === gameId) ?? null),
    updatePauseFaults: jest.fn(async () => null),
  };

  function game(state: WatchedGame['state'], gameId = GAME_ID, badgeNames = ['purple'], joined = true): WatchedGame {
    return { gameId, state, badges: badgeNames.map((badgeName) => ({ stationName: 'white', badgeName, joined })) };
  }

  function post(badgeName: string, bleStatus: 'connected' | 'disconnected' | 'scanning', extra: Record<string, unknown> = {}) {
    badges.recordStatus({
      controllerId: 'zero-1',
      badgeId: `badge-${badgeName}`,
      bleStatus,
      pairName: 'white',
      badgeName,
      badgeNames: ['purple', 'spare'],
      ...extra,
    });
  }

  const hardwareEvents = () =>
    broadcast.mock.calls.map(([event]) => event).filter((event) => event.type === 'game.hardware.changed');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-27T09:00:00Z'));
    jest.clearAllMocks();
    games = [game('active')];
    badges = new BadgeStateService();
    broadcast = jest.spyOn(badges, 'broadcastDashboard');
    watch = new HardwareWatchService(repository as unknown as GameDataRepository, badges);
    watch.onModuleInit();
    autoPause.mockImplementation(async (gameId) => {
      const paused = games.find((candidate) => candidate.gameId === gameId);
      if (paused) paused.state = 'paused';
    });
    watch.setAutoPause(autoPause);
  });

  afterEach(() => {
    watch.onModuleDestroy();
    jest.useRealTimers();
  });

  it('pauses an active game when a bound badge reports its NFC reader failed', async () => {
    post('purple', 'connected', { nfcStatus: 'ok' });
    await watch.refresh();
    expect(autoPause).not.toHaveBeenCalled();

    post('purple', 'connected', { nfcStatus: 'failed', nfcError: 'EIO' });
    await watch.refresh();

    expect(autoPause).toHaveBeenCalledTimes(1);
    expect(autoPause).toHaveBeenCalledWith(GAME_ID, [
      expect.objectContaining({ kind: 'nfc-failed', stationName: 'white', badgeName: 'purple', detail: 'EIO' }),
    ]);
    expect(hardwareEvents()).toEqual([
      expect.objectContaining({
        gameId: GAME_ID,
        faults: [expect.objectContaining({ kind: 'nfc-failed' })],
        warnings: [],
      }),
    ]);
  });

  it('reports a reader missing at boot as nfc-missing', async () => {
    post('purple', 'connected', { nfcStatus: 'missing', nfcError: 'EIO' });
    await watch.refresh();

    expect(autoPause).toHaveBeenCalledWith(GAME_ID, [expect.objectContaining({ kind: 'nfc-missing' })]);
  });

  it('ignores a badge that is not bound to the game, or bound to another game', async () => {
    games = [game('active'), game('lobby', OTHER_GAME_ID, ['other'])];
    post('spare', 'connected', { nfcStatus: 'failed' });
    await watch.refresh();

    expect(autoPause).not.toHaveBeenCalled();
    expect(hardwareEvents()).toEqual([]);
  });

  it('ignores a bound slot that never joined once the game is playing, but shows it in the lobby', async () => {
    games = [game('active', GAME_ID, ['purple'], false)];
    post('purple', 'connected', { nfcStatus: 'failed' });
    await watch.refresh();
    expect(autoPause).not.toHaveBeenCalled();
    expect(hardwareEvents()).toEqual([]);

    games = [game('lobby', GAME_ID, ['purple'], false)];
    await watch.refresh();
    expect(hardwareEvents()).toEqual([
      expect.objectContaining({ faults: [expect.objectContaining({ badgeName: 'purple' })] }),
    ]);
    // Start checks only the badges that will play.
    expect((await watch.getGameHardware(GAME_ID, { playing: true })).faults).toEqual([]);
  });

  it('never treats an unknown or missing NFC status as a fault', async () => {
    post('purple', 'connected', { nfcStatus: 'unknown' });
    post('purple', 'connected');
    await watch.refresh();

    expect(autoPause).not.toHaveBeenCalled();
    expect(await watch.getGameHardware(GAME_ID)).toEqual({ faults: [], warnings: [] });
  });

  it('warns at once when a link drops, and forgets it when the badge is back within the grace period', async () => {
    post('purple', 'connected', { nfcStatus: 'ok' });
    post('purple', 'disconnected');
    await watch.refresh();

    expect(autoPause).not.toHaveBeenCalled();
    expect(hardwareEvents()).toEqual([
      expect.objectContaining({
        faults: [],
        warnings: [
          { kind: 'badge-link-dropping', stationName: 'white', badgeName: 'purple', since: '2026-12-27T09:00:00.000Z' },
        ],
      }),
    ]);

    jest.advanceTimersByTime(3_000);
    post('purple', 'connected', { nfcStatus: 'ok' });
    await watch.refresh();
    jest.advanceTimersByTime(BADGE_LOST_GRACE_MS);
    await watch.refresh();

    expect(autoPause).not.toHaveBeenCalled();
    expect(hardwareEvents().at(-1)).toEqual(expect.objectContaining({ faults: [], warnings: [] }));
  });

  it('pauses with badge-lost when the link is still down after the grace period', async () => {
    post('purple', 'connected', { nfcStatus: 'ok' });
    post('purple', 'disconnected');
    post('purple', 'scanning');
    await watch.refresh();

    jest.advanceTimersByTime(BADGE_LOST_GRACE_MS);
    await watch.refresh();

    expect(autoPause).toHaveBeenCalledWith(GAME_ID, [
      expect.objectContaining({ kind: 'badge-lost', badgeName: 'purple' }),
    ]);
  });

  it('does not count a badge that never connected as lost', async () => {
    post('purple', 'scanning');
    jest.advanceTimersByTime(BADGE_LOST_GRACE_MS * 2);
    await watch.refresh();

    expect(autoPause).not.toHaveBeenCalled();
  });

  it('reports controller-lost when the station stops posting for 90 s', async () => {
    post('purple', 'connected', { nfcStatus: 'ok' });
    await watch.refresh();

    jest.advanceTimersByTime(91_000);
    await watch.refresh();

    expect(autoPause).toHaveBeenCalledWith(GAME_ID, [
      expect.objectContaining({ kind: 'controller-lost', stationName: 'white', badgeName: 'purple' }),
    ]);
  });

  it('tells the referee about a fault in the lobby without changing the game', async () => {
    games = [game('lobby')];
    post('purple', 'connected', { nfcStatus: 'failed', nfcError: 'EIO' });
    await watch.refresh();

    expect(autoPause).not.toHaveBeenCalled();
    expect(hardwareEvents()).toEqual([
      expect.objectContaining({ gameId: GAME_ID, faults: [expect.objectContaining({ kind: 'nfc-failed' })] }),
    ]);
  });

  it('keeps a paused game paused when the badge recovers, and marks the fault fixed', async () => {
    post('purple', 'connected', { nfcStatus: 'failed', nfcError: 'EIO' });
    await watch.refresh();
    expect(games[0].state).toBe('paused');

    post('purple', 'connected', { nfcStatus: 'ok' });
    await watch.refresh();

    expect(repository.updatePauseFaults).toHaveBeenLastCalledWith(GAME_ID, []);
    expect(autoPause).toHaveBeenCalledTimes(1);
    expect(games[0].state).toBe('paused');
    expect(hardwareEvents().at(-1)).toEqual(expect.objectContaining({ faults: [], warnings: [] }));
  });

  it('does not pause again for faults the referee started anyway with, but does for a new one', async () => {
    post('purple', 'connected', { nfcStatus: 'failed', nfcError: 'EIO' });
    post('spare', 'connected', { nfcStatus: 'ok' });
    games = [game('lobby', GAME_ID, ['purple', 'spare'])];
    await watch.refresh();

    const { faults } = await watch.getGameHardware(GAME_ID);
    watch.acknowledge(GAME_ID, faults);
    games[0].state = 'active';
    await watch.refresh();
    expect(autoPause).not.toHaveBeenCalled();

    post('spare', 'connected', { nfcStatus: 'failed', nfcError: 'ETIMEDOUT' });
    await watch.refresh();

    expect(autoPause).toHaveBeenCalledWith(GAME_ID, [
      expect.objectContaining({ badgeName: 'purple' }),
      expect.objectContaining({ badgeName: 'spare', detail: 'ETIMEDOUT' }),
    ]);
  });

  it('keeps detectedAt from when the fault was first seen', async () => {
    games = [game('lobby')];
    post('purple', 'connected', { nfcStatus: 'failed' });
    await watch.refresh();
    jest.advanceTimersByTime(20_000);
    post('purple', 'connected', { nfcStatus: 'failed' });

    const { faults } = await watch.getGameHardware(GAME_ID);
    expect(faults[0].detectedAt).toBe('2026-12-27T09:00:00.000Z');
  });
});
