import type { Response } from 'express';
import { BadgeStateService } from './badge-state.service';
import { HardwareController } from './hardware.controller';
import type { HardwareWatchService } from './games/hardware-watch.service';
import type { GameDataRepository, GameDetail } from './persistence/game-data.repository';
import type { PlayerRepository } from './persistence/player.repository';

// The real guard loads `auth.ts` (ESM-only `jose`); handlers are called directly here.
jest.mock('./referee.guard', () => ({ RefereeGuard: class {} }));

const closeIfAllAnswered = jest.fn().mockResolvedValue(false);
jest.mock('./question-closer', () => ({
  QuestionCloser: jest.fn().mockImplementation(() => ({ closeIfAllAnswered })),
}));

const GAME = '507f1f77bcf86cd799439011';
const STUDENT = '507f1f77bcf86cd7994390aa';

function createResponse() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
}

function detail(overrides: Partial<GameDetail> = {}): GameDetail {
  return {
    id: GAME,
    title: 'Demo Night',
    state: 'paused',
    kind: 'class',
    leitner: null,
    origin: null,
    exportError: null,
    exportAttemptedAt: null,
    autoAdvance: false,
    revealSeconds: 5,
    onlyOneCorrect: false,
    keepTrying: false,
    createdAt: '2026-12-27T09:00:00.000Z',
    startedAt: '2026-12-27T09:00:00.000Z',
    endedAt: null,
    pause: null,
    questions: [],
    boundPairs: [
      { pairName: 'purple', stationName: 'white', joined: true, readyForNextQuestion: null },
    ],
    ...overrides,
  };
}

describe('HardwareController', () => {
  let badges: BadgeStateService;
  let controller: HardwareController;
  const repository = {
    getGameDetail: jest.fn(),
    getBadgeGameBindings: jest.fn(),
    swapBadge: jest.fn(),
    removeBadge: jest.fn(),
    resolvePauseFaults: jest.fn(),
    getBinding: jest.fn(),
  };
  const players = {
    findActivePlayerId: jest.fn(),
    bindPlayer: jest.fn(),
    unbindPlayer: jest.fn(),
  };
  const watch = { refresh: jest.fn().mockResolvedValue(undefined) };

  function post(stationName: string, badgeName: string, extra: Record<string, unknown> = {}) {
    badges.recordStatus({
      controllerId: `zero-${stationName}`,
      badgeId: `badge-${badgeName}`,
      bleStatus: 'connected',
      pairName: stationName,
      badgeName,
      nfcStatus: 'ok',
      ...extra,
    });
  }

  const swap = (body: Record<string, unknown>) => {
    const res = createResponse();
    return controller
      .swapBadge(GAME, { fromBadgeName: 'purple', toStationName: 'black', ...body }, res as unknown as Response)
      .then(() => res);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    badges = new BadgeStateService();
    jest.spyOn(badges, 'broadcastDashboard');
    jest.spyOn(badges, 'sendToPairNames');
    controller = new HardwareController(
      repository as unknown as GameDataRepository,
      players as unknown as PlayerRepository,
      badges,
      watch as unknown as HardwareWatchService,
    );
    repository.getGameDetail.mockResolvedValue(detail());
    repository.getBadgeGameBindings.mockResolvedValue(new Map());
    repository.swapBadge.mockResolvedValue({ fromStationName: 'white' });
    repository.removeBadge.mockResolvedValue({ stationName: 'white' });
    repository.resolvePauseFaults.mockResolvedValue(null);
    repository.getBinding.mockResolvedValue(null);
    players.findActivePlayerId.mockResolvedValue('507f1f77bcf86cd7994390bb');
    players.unbindPlayer.mockResolvedValue(true);
    post('white', 'purple', { nfcStatus: 'failed' });
    post('black', 'spare-1');
    post('black', 'spare-2', { nfcStatus: 'unknown' });
    post('black', 'spare-3', { bleStatus: 'scanning' });
    post('black', 'busy');
  });

  describe('GET /games/:id/spare-badges', () => {
    it('lists only live badges with a working NFC reader that are not playing elsewhere', async () => {
      repository.getBadgeGameBindings.mockResolvedValue(
        new Map([
          ['busy', { gameId: '507f1f77bcf86cd7994390ff', gameState: 'active', joined: true }],
        ]),
      );
      const res = createResponse();

      await controller.getSpareBadges(GAME, res as unknown as Response);

      expect(res.json).toHaveBeenCalledWith({ gameId: GAME, spares: [{ stationName: 'black', badgeName: 'spare-1' }] });
    });

    it('counts a badge bound to this game that never joined, or to a finished game, as spare', async () => {
      repository.getBadgeGameBindings.mockResolvedValue(
        new Map([
          ['spare-1', { gameId: GAME, gameState: 'paused', joined: false }],
          ['busy', { gameId: '507f1f77bcf86cd7994390ff', gameState: 'completed', joined: true }],
        ]),
      );
      const res = createResponse();

      await controller.getSpareBadges(GAME, res as unknown as Response);

      expect(res.json.mock.calls[0][0].spares.map((spare: { badgeName: string }) => spare.badgeName)).toEqual([
        'spare-1',
        'busy',
      ]);
    });

    it('leaves out badges on a controller that stopped reporting', async () => {
      jest.useFakeTimers({ now: Date.now() + 120_000 });
      const res = createResponse();
      await controller.getSpareBadges(GAME, res as unknown as Response);
      jest.useRealTimers();

      expect(res.json).toHaveBeenCalledWith({ gameId: GAME, spares: [] });
    });
  });

  describe('POST /games/:id/badge-swaps', () => {
    it('moves the player to the spare, marks the fault swapped and re-syncs both stations', async () => {
      const res = await swap({ toBadgeName: 'spare-1' });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(repository.swapBadge).toHaveBeenCalledWith({
        gameId: GAME,
        fromBadgeName: 'purple',
        toBadgeName: 'spare-1',
        toStationName: 'black',
      });
      expect(players.bindPlayer).toHaveBeenCalledWith({
        gameId: GAME,
        badgeName: 'spare-1',
        playerId: '507f1f77bcf86cd7994390bb',
        reason: 'replacement',
      });
      expect(repository.resolvePauseFaults).toHaveBeenCalledWith(GAME, 'purple', 'swap', 'spare-1');
      expect(badges.broadcastDashboard).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'game.bindings.changed', added: ['spare-1'], removed: ['purple'] }),
      );
      expect(repository.getBinding).toHaveBeenCalledWith('white');
      expect(repository.getBinding).toHaveBeenCalledWith('black');
      expect(watch.refresh).toHaveBeenCalled();
    });

    it('refuses a spare that is not live, has NFC not ok, or is in another game', async () => {
      repository.getBadgeGameBindings.mockResolvedValue(
        new Map([['busy', { gameId: '507f1f77bcf86cd7994390ff', gameState: 'paused', joined: true }]]),
      );
      for (const toBadgeName of ['spare-3', 'spare-2', 'busy', 'nobody']) {
        const res = await swap({ toBadgeName });
        expect(res.status).toHaveBeenCalledWith(409);
      }
      expect(repository.swapBadge).not.toHaveBeenCalled();
    });

    it('refuses a badge that is not in the game, and a game that is over', async () => {
      expect((await swap({ fromBadgeName: 'green', toBadgeName: 'spare-1' })).status).toHaveBeenCalledWith(404);
      repository.getGameDetail.mockResolvedValue(detail({ state: 'completed' }));
      expect((await swap({ toBadgeName: 'spare-1' })).status).toHaveBeenCalledWith(409);
      expect(repository.swapBadge).not.toHaveBeenCalled();
    });

    it("binds a Leitner game's student to the spare even if they were never bound to a badge", async () => {
      players.findActivePlayerId.mockResolvedValue(null);
      repository.getGameDetail.mockResolvedValue(
        detail({ kind: 'leitner-solo', leitner: { playerId: STUDENT, book: 'b', chapter: '1', scope: 'chapter' } }),
      );

      const res = await swap({ toBadgeName: 'spare-1' });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(players.bindPlayer).toHaveBeenCalledWith(
        expect.objectContaining({ badgeName: 'spare-1', playerId: STUDENT, reason: 'replacement' }),
      );
    });

    it('moves only the badge when nobody is bound to it (class game)', async () => {
      players.findActivePlayerId.mockResolvedValue(null);

      expect((await swap({ toBadgeName: 'spare-1' })).status).toHaveBeenCalledWith(200);
      expect(players.bindPlayer).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /games/:id/badges/:badgeName', () => {
    it('removes the player, marks the fault removed and closes the round if everyone else answered', async () => {
      const res = createResponse();

      await controller.removeBadge(GAME, 'purple', res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(repository.removeBadge).toHaveBeenCalledWith(GAME, 'purple');
      expect(players.unbindPlayer).toHaveBeenCalledWith({ gameId: GAME, badgeName: 'purple' });
      expect(repository.resolvePauseFaults).toHaveBeenCalledWith(GAME, 'purple', 'removed');
      expect(closeIfAllAnswered).toHaveBeenCalledWith(GAME);
    });

    it("refuses to remove a Leitner game's only player", async () => {
      repository.getGameDetail.mockResolvedValue(detail({ kind: 'leitner-solo' }));
      const res = createResponse();

      await controller.removeBadge(GAME, 'purple', res as unknown as Response);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(repository.removeBadge).not.toHaveBeenCalled();
    });
  });
});
