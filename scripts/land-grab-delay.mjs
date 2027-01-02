#!/usr/bin/env node
/**
 * Puts a slow network in front of a local server, to feel what players far from
 * Sydney feel. Passes HTTP and WebSocket traffic through, each way late by half the round trip.
 *
 *   npm run delay:land-grab -- --rtt 150 --jitter 20
 *   VITE_LAND_GRAB_SERVER_URL=http://localhost:3001 npm run dev:land-grab-web
 *
 * --rtt ms (150), --jitter ms (20): up to this much more each way, --port (3001), --target port (3000)
 */
import net from 'node:net';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    rtt: { type: 'string', default: '150' },
    jitter: { type: 'string', default: '20' },
    port: { type: 'string', default: '3001' },
    target: { type: 'string', default: '3000' },
  },
});
const [rtt, jitter, port, target] = [values.rtt, values.jitter, values.port, values.target].map(Number);

/** Pass chunks on late, but in order, as TCP does. */
function passOn(from, to) {
  // Timers can fire slightly out of order, so each one runs whatever is next in line.
  const queue = [];
  let last = 0;
  const later = (run) => {
    queue.push(run);
    last = Math.max(last, performance.now() + rtt / 2 + Math.random() * jitter);
    setTimeout(() => queue.shift()(), last - performance.now());
  };
  from.on('data', (chunk) => later(() => to.writable && to.write(chunk)));
  from.on('end', () => later(() => to.end()));
  from.on('error', () => to.destroy());
  from.on('close', () => later(() => to.destroy()));
}

net
  .createServer({ noDelay: true }, (client) => {
    const server = net.connect({ port: target, host: 'localhost', noDelay: true });
    passOn(client, server);
    passOn(server, client);
  })
  .listen(port, 'localhost', () => {
    console.log(`http://localhost:${port} → :${target}, round trip ${rtt} ms + up to ${2 * jitter} ms`);
  });
