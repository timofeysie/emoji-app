#!/usr/bin/env node
/**
 * LandGrab load test (docs/landgrab/multiplayer/multiplayer-plan.md, "Measurements").
 * Runs more and more games at once with steering players, and reports how well the
 * server keeps time, for LandGrab and for emoji-app's own API beside it.
 *
 *   npm run load:land-grab -- --url https://landgrab.kogs.link --games 1,2,4,8
 *
 * --url (http://localhost:3000), --games stages (1,2,4), --people per game (4),
 * --seconds per stage (15). Where sign-in is on, put a referee's Cognito access
 * token in LAND_GRAB_TOKEN. The games it makes are ended and closed afterwards.
 */
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';

const { LAND_GRAB_GAMES_PATH, LAND_GRAB_WS_PATH, PROTOCOL_VERSION } = createRequire(import.meta.url)(
  '@emoji-app/land-grab-protocol',
);

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    games: { type: 'string', default: '1,2,4' },
    people: { type: 'string', default: '4' },
    seconds: { type: 'string', default: '15' },
  },
});
const stages = values.games.split(',').map(Number);
const people = Number(values.people);
const seconds = Number(values.seconds);
const token = process.env.LAND_GRAB_TOKEN;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)] ?? NaN;

const games = [];
let sample = newSample();

function newSample() {
  return { gaps: [], roundTrips: [], api: [], bytes: 0, rounds: 0 };
}

async function api(method, path, body) {
  const response = await fetch(new URL(path, values.url), {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

const act = (game, action) => api('POST', `${LAND_GRAB_GAMES_PATH}/${game.id}/state`, { action });

/** One player who turns at random and pings once a second. */
function addPlayer(game, index) {
  const url = new URL(LAND_GRAB_WS_PATH, values.url);
  url.protocol = url.protocol.replace('http', 'ws');
  const socket = new WebSocket(url);
  const send = (message) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(message));
  let seq = 0;
  let lastTickAt = null;
  const pings = new Map();
  const pinger = setInterval(() => {
    pings.set(pings.size + 1, performance.now());
    send({ type: 'lg.ping', id: pings.size });
  }, 1000);
  socket.on('close', () => clearInterval(pinger));
  const joined = new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.on('open', () =>
      send({ type: 'lg.hello', gameId: game.id, protocolVersion: PROTOCOL_VERSION, clientVersion: 'load-test' }),
    );
    socket.on('message', (raw) => {
      const now = performance.now();
      sample.bytes += raw.length;
      const message = JSON.parse(raw);
      if (message.type === 'lg.welcome') send({ type: 'lg.join', name: `Load ${index}`, avatar: null });
      if (message.type === 'lg.joined') resolve();
      if (message.type === 'lg.rejected') reject(new Error(`Rejected: ${message.reason}`));
      if (message.type === 'lg.pong') sample.roundTrips.push(now - pings.get(message.id));
      if (message.type === 'lg.ended') {
        lastTickAt = null;
        if (index === 0) sample.rounds += 1;
      }
      if (message.type !== 'lg.tick') return;
      if (lastTickAt !== null) sample.gaps.push(now - lastTickAt);
      lastTickAt = now;
      if (Math.random() < 0.3) {
        const direction = ['up', 'down', 'left', 'right'][Math.floor(Math.random() * 4)];
        send({ type: 'lg.input', seq: (seq += 1), tick: message.tick + 2, direction });
      }
    });
  });
  game.sockets.push(socket);
  return joined;
}

async function addGame() {
  const game = { ...(await api('POST', LAND_GRAB_GAMES_PATH, { name: `Load ${games.length + 1}` })), sockets: [] };
  games.push(game);
  await act(game, 'open');
  await Promise.all(Array.from({ length: people }, (_, index) => addPlayer(game, index)));
  await act(game, 'start');
}

async function cleanUp() {
  for (const game of games.splice(0)) {
    await act(game, 'end').catch(() => undefined); // its round may be over
    await act(game, 'cancel').catch(() => undefined); // or never have started
    await api('DELETE', `${LAND_GRAB_GAMES_PATH}/${game.id}`).catch((error) => console.error(error.message));
    for (const socket of game.sockets) socket.terminate();
  }
}

process.on('SIGINT', () => void cleanUp().finally(() => process.exit(130)));

const rows = [];
try {
  for (const count of stages) {
    await Promise.all(Array.from({ length: Math.max(0, count - games.length) }, addGame));
    await sleep(6_000); // the countdown
    sample = newSample();
    const endsAt = performance.now() + seconds * 1000;
    while (performance.now() < endsAt) {
      const startedAt = performance.now();
      await fetch(new URL('/api/badges', values.url)).then((response) => response.arrayBuffer());
      sample.api.push(performance.now() - startedAt);
      await sleep(250);
    }
    const ms = (list, q) => Math.round(quantile(list, q));
    rows.push({
      games: count,
      players: count * people,
      ticks: sample.gaps.length,
      'tick gap p50': ms(sample.gaps, 0.5),
      'p99 ': ms(sample.gaps, 0.99),
      'max ': ms(sample.gaps, 1),
      'round trip p50': ms(sample.roundTrips, 0.5),
      ' p99': ms(sample.roundTrips, 0.99),
      '/api/badges p50': ms(sample.api, 0.5),
      ' p99 ': ms(sample.api, 0.99),
      'KB/s per player': Number((sample.bytes / 1024 / seconds / (count * people)).toFixed(1)),
      'rounds over': sample.rounds,
    });
    console.log(`${count} games done`);
  }
} finally {
  await cleanUp();
}
console.log('Times in ms. Tick gaps should stay near the tick length (160 ms) as games are added.');
console.table(rows);
