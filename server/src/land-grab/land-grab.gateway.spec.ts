import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { WebSocket, WebSocketServer } from 'ws';
import { PROTOCOL_VERSION, serverMessageSchema, type ServerMessage } from '@emoji-app/land-grab-protocol';
import { BadgeStateService } from '../badge-state.service';
import { routeWebSocketUpgrades } from '../ws-upgrade-router';
import type { LandGrabGame } from './land-grab-game';
import { LandGrabGamesService } from './land-grab-games.service';
import { LAND_GRAB_MAX_MESSAGE_BYTES, LAND_GRAB_WS_PATH, LandGrabGateway } from './land-grab.gateway';

/** Real sockets, wired the way `main.ts` does it. */
describe('WebSocket paths', () => {
  let httpServer: Server;
  let wsServers: WebSocketServer[];
  let games: LandGrabGamesService;
  let game: LandGrabGame;
  let badges: BadgeStateService;
  let sockets: WebSocket[];
  let hello: Record<string, unknown>;

  beforeEach(async () => {
    sockets = [];
    httpServer = createServer();
    const badgeWs = new WebSocketServer({ noServer: true });
    const landGrabWs = new WebSocketServer({ noServer: true, maxPayload: LAND_GRAB_MAX_MESSAGE_BYTES });
    wsServers = [badgeWs, landGrabWs];
    routeWebSocketUpgrades(httpServer, { '/ws': badgeWs, [LAND_GRAB_WS_PATH]: landGrabWs });
    badges = new BadgeStateService();
    badges.setWebSocketServer(badgeWs);
    games = new LandGrabGamesService();
    game = games.create('Test');
    game.open();
    hello = { type: 'lg.hello', gameId: game.id, protocolVersion: PROTOCOL_VERSION, clientVersion: 'test' };
    new LandGrabGateway(games).setWebSocketServer(landGrabWs);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    for (const socket of sockets) socket.terminate();
    games.onModuleDestroy();
    for (const server of wsServers) server.close();
    await new Promise((resolve) => httpServer.close(resolve));
  });

  function open(path: string) {
    const { port } = httpServer.address() as AddressInfo;
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    sockets.push(socket);
    const received: unknown[] = [];
    let wake = (): void => undefined;
    socket.on('message', (raw) => {
      received.push(JSON.parse(String(raw)));
      wake();
    });
    const opened = new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.on('error', reject);
    });
    const closed = new Promise<number>((resolve) => socket.once('close', resolve));
    /** The first message, already here or still to come, that matches. */
    async function next<T>(match: (message: unknown) => T | undefined): Promise<T> {
      for (;;) {
        for (const message of received) {
          const found = match(message);
          if (found !== undefined) return found;
        }
        await new Promise<void>((resolve) => (wake = resolve));
      }
    }
    return { socket, received, opened, closed, next, send: (message: unknown) => socket.send(JSON.stringify(message)) };
  }

  function ofType<T extends ServerMessage['type']>(type: T) {
    return (raw: unknown): Extract<ServerMessage, { type: T }> | undefined => {
      const message = serverMessageSchema.parse(raw);
      return message.type === type ? (message as Extract<ServerMessage, { type: T }>) : undefined;
    };
  }

  it('lets a client join, steer and see ticks, without the badge channel hearing of it', async () => {
    const dashboard = open('/ws');
    const player = open(LAND_GRAB_WS_PATH);
    await Promise.all([dashboard.opened, player.opened]);

    player.send(hello);
    await player.next(ofType('lg.welcome'));
    player.send({ type: 'lg.join', name: 'Ada', avatar: null });
    const { playerId } = await player.next(ofType('lg.joined'));
    game.start();
    const { head } = (await player.next(ofType('lg.snapshot'))).players.find((p) => p.id === playerId)!;

    player.send({ type: 'lg.input', seq: 1, tick: 1, direction: 'right' });
    const moved = await player.next((raw) => {
      const tick = ofType('lg.tick')(raw);
      return tick?.players.find((p) => p.id === playerId && p.ackSeq === 1);
    });
    expect(moved.head).toEqual({ row: head.row, col: head.col + 1 });

    badges.broadcastDashboard({ type: 'game.deleted', gameId: 'x', serverTime: 'now' } as never);
    await dashboard.next((message) => message as object);
    expect(dashboard.received).toHaveLength(1);
    expect(player.received.every((m) => serverMessageSchema.safeParse(m).success)).toBe(true);
  }, 15_000); // sits through the real countdown

  it('still answers controller.hello on /ws', async () => {
    const controller = open('/ws?from=zero');
    await controller.opened;
    controller.send({ type: 'controller.hello', pairName: 'green', badgeNames: ['green'] });
    expect(await controller.next((message) => message as object)).toMatchObject({
      type: 'controller.welcome',
      pairName: 'green',
    });
  });

  it('refuses other paths with a 400', async () => {
    await expect(open('/ws/other').opened).rejects.toThrow('400');
  });

  it.each([
    ['an old protocol', { protocolVersion: PROTOCOL_VERSION - 1 }, 'update_required'],
    ['an unknown game', { gameId: 'nope' }, 'game_not_found'],
    ['joining before hello', { type: 'lg.join', name: 'Ada', avatar: null }, 'invalid_message'],
    ['nonsense', { type: 'lg.win' }, 'invalid_message'],
  ])('refuses %s and closes the socket', async (_, message, reason) => {
    const client = open(LAND_GRAB_WS_PATH);
    await client.opened;
    client.send({ ...hello, ...message });
    expect((await client.next(ofType('lg.rejected'))).reason).toBe(reason);
    expect(await client.closed).toBe(1008);
  });

  it('hangs up on a client that floods the lobby, and frees its place', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const watcher = open(LAND_GRAB_WS_PATH);
    const flooder = open(LAND_GRAB_WS_PATH);
    await Promise.all([watcher.opened, flooder.opened]);
    watcher.send(hello);
    await watcher.next(ofType('lg.welcome'));
    flooder.send(hello);
    for (let i = 0; i < 500; i++) {
      flooder.send({ type: 'lg.join', name: 'Flood', avatar: null });
      flooder.send({ type: 'lg.leave' });
    }
    await flooder.closed;
    // The server may notice the hang-up just after the client does.
    while (game.info().players.length > 0) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(watcher.socket.readyState).toBe(WebSocket.OPEN);
    expect(watcher.received.length).toBeLessThan(200);
  });

  it('hangs up on a client that stops reading', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stalled = open(LAND_GRAB_WS_PATH);
    await stalled.opened;
    stalled.send(hello);
    await stalled.next(ofType('lg.welcome'));
    stalled.socket.pause();
    const [serverSide] = wsServers[1].clients;
    const closed = new Promise((resolve) => serverSide.once('close', resolve));

    const busy = { bufferedAmount: 0, send: () => undefined, terminate: () => undefined, close: () => undefined };
    game.connect(busy);
    const avatar = new Array<string>(64).fill('#aabbcc');
    // Straight to the game, past the message limit, until the real socket's queue is full.
    for (let i = 0; i < 20_000 && serverSide.readyState === WebSocket.OPEN; i++) {
      game.join(busy, 'Busy', avatar);
      game.leave(busy);
    }
    expect(serverSide.readyState).not.toBe(WebSocket.OPEN);
    expect(serverSide.bufferedAmount).toBeLessThan(2 * 1024 * 1024);
    await closed;
  });

  it('gives a boat back to a player whose connection dropped', async () => {
    const first = open(LAND_GRAB_WS_PATH);
    await first.opened;
    first.send(hello);
    first.send({ type: 'lg.join', name: 'fuck', avatar: null });
    const { playerId, resumeToken } = await first.next(ofType('lg.joined'));
    expect(game.info().players[0].name).toMatch(/^Player\d{3}$/);
    game.start();
    first.socket.terminate();
    while (!game.info().players[0].isBot) await new Promise((resolve) => setTimeout(resolve, 5));

    const second = open(LAND_GRAB_WS_PATH);
    await second.opened;
    second.send({ ...hello, resumeToken });
    expect((await second.next(ofType('lg.welcome'))).playerId).toBe(playerId);
    expect(game.info().players[0].isBot).toBe(false);
  });

  it('survives an oversized message', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = open(LAND_GRAB_WS_PATH);
    await client.opened;
    client.socket.send('x'.repeat(LAND_GRAB_MAX_MESSAGE_BYTES + 1));
    expect(await client.closed).toBe(1009);
    await open(LAND_GRAB_WS_PATH).opened;
  });
});
