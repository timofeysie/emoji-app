import { STATUS_CODES, type Server } from 'http';
import type { WebSocketServer } from 'ws';

/**
 * Sends each WebSocket upgrade to the server for its path. The servers must be
 * created with `noServer: true`: a `ws` server attached to the HTTP server
 * itself answers every other path with a 400, so two can't share one.
 */
export function routeWebSocketUpgrades(httpServer: Server, servers: Record<string, WebSocketServer>): void {
  const byPath = new Map(Object.entries(servers));
  httpServer.on('upgrade', (req, socket, head) => {
    const wsServer = byPath.get((req.url ?? '').split('?')[0]);
    if (!wsServer) {
      socket.on('error', () => socket.destroy());
      socket.end(`HTTP/1.1 400 ${STATUS_CODES[400]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    wsServer.handleUpgrade(req, socket, head, (client) => wsServer.emit('connection', client, req));
  });
}
