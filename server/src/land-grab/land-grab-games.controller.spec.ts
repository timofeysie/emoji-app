import 'reflect-metadata';
import type { AddressInfo } from 'net';
import { UnauthorizedException, type ExecutionContext, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { COUNTDOWN_MS } from '@emoji-app/land-grab-core';
import { LandGrabGamesController } from './land-grab-games.controller';
import { LandGrabGamesService } from './land-grab-games.service';

// The real ones are covered in referee.guard.spec.ts; importing them needs Cognito env.
jest.mock('../auth', () => ({ authenticate: (header?: string) => Promise.resolve({ ok: header === 'Bearer good' }) }));
jest.mock('../referee.guard', () => ({
  RefereeGuard: class {
    canActivate(context: ExecutionContext): boolean {
      if (context.switchToHttp().getRequest().headers.authorization === 'Bearer good') return true;
      throw new UnauthorizedException({ error: 'Missing token' });
    }
  },
}));

@Module({ controllers: [LandGrabGamesController], providers: [LandGrabGamesService] })
class TestModule {}

/** Over real HTTP, so the routes and the guard are checked too. */
describe('LandGrabGamesController', () => {
  let app: INestApplication;
  let games: LandGrabGamesService;

  beforeEach(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    games = app.get(LandGrabGamesService);
  });
  afterEach(() => app.close());

  async function call(method: string, path = '', body?: unknown, token: string | null = 'good') {
    const { port } = app.getHttpServer().address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/land-grab/games${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  }

  const join = (gameId: string, name: string) => {
    const client = { bufferedAmount: 0, send: jest.fn(), terminate: jest.fn(), close: jest.fn() };
    games.get(gameId)!.connect(client);
    expect(games.get(gameId)!.join(client, name, null)).toBeNull();
    return client;
  };

  it('lets a referee create, open, start, end and close a game', async () => {
    const created = await call('POST', '', { name: ' Friday ' });
    expect(created).toMatchObject({ status: 201, body: { name: 'Friday', phase: 'ready', playerCount: 0 } });
    const path = `/${created.body.id}`;
    const act = (action: string) => call('POST', `${path}/state`, { action });

    expect(await act('open')).toMatchObject({ status: 200, body: { phase: 'lobby' } });
    expect(await act('start')).toEqual({ status: 409, body: { error: 'At least one person must join first' } });
    join(created.body.id, 'Ada');
    expect(await act('end')).toMatchObject({ status: 409 });

    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    games.get(created.body.id)!.start();
    jest.advanceTimersByTime(COUNTDOWN_MS);
    jest.useRealTimers();
    expect((await call('DELETE', path)).status).toBe(409);
    expect(await act('end')).toMatchObject({ status: 200, body: { phase: 'results' } });
    expect((await call('DELETE', path)).status).toBe(204);
    expect((await call('GET')).body).toEqual({ games: [] });
  });

  it('lets guests see open games and control nothing', async () => {
    const { body: hidden } = await call('POST', '', {});
    const { body: shown } = await call('POST', '', { name: 'Open' });
    await call('POST', `/${shown.id}/state`, { action: 'open' });
    join(shown.id, 'Ada');

    for (const token of [null, 'bad']) {
      const list = await call('GET', '', undefined, token);
      expect(list.body).toEqual({ games: [{ id: shown.id, name: 'Open', phase: 'lobby', playerCount: 1 }] });
      expect((await call('POST', '', {}, token)).status).toBe(401);
      expect((await call('POST', `/${shown.id}/state`, { action: 'cancel' }, token)).status).toBe(401);
      expect((await call('DELETE', `/${shown.id}/players/p1`, undefined, token)).status).toBe(401);
      expect((await call('DELETE', `/${hidden.id}`, undefined, token)).status).toBe(401);
    }
    expect((await call('GET')).body.games.map((game: { id: string }) => game.id)).toEqual([shown.id, hidden.id]);
  });

  it('keeps games apart', async () => {
    const a = games.create('A');
    const b = games.create('A');
    a.open();
    b.open();
    join(a.id, 'Ada');
    expect((await call('DELETE', `/${b.id}/players/p1`)).status).toBe(404);
    expect((await call('DELETE', `/${a.id}/players/p1`)).status).toBe(204);
    expect(a.summary().playerCount).toBe(0);
  });

  it.each([
    ['an unknown action', 'POST', '/x/state', { action: 'win' }, 400],
    ['a long name', 'POST', '', { name: 'x'.repeat(25) }, 400],
    ['an unknown game', 'POST', '/x/state', { action: 'open' }, 404],
  ])('refuses %s', async (_, method, path, body, status) => {
    expect((await call(method, path, body)).status).toBe(status);
  });
});
