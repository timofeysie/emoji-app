import { Injectable } from '@nestjs/common';
import type { RawData, WebSocket, WebSocketServer } from 'ws';
import {
  parseClientMessage,
  PROTOCOL_VERSION,
  type ClientMessage,
  type RejectReason,
} from '@emoji-app/land-grab-protocol';
import { CLOSE_POLICY, type LandGrabGame } from './land-grab-game';
import { LandGrabGamesService } from './land-grab-games.service';
import { cleanPlayerName } from './name-filter';

export { LAND_GRAB_WS_PATH } from '@emoji-app/land-grab-protocol';

/** Room for a join with a full avatar (about 800 bytes), and little more. */
export const LAND_GRAB_MAX_MESSAGE_BYTES = 4 * 1024;

/** Short, so a bot takes over within 5–10 seconds of a network dropping silently. */
const HEARTBEAT_MS = 5_000;
/** How long a new socket has to say `lg.hello`. */
const HELLO_TIMEOUT_MS = 10_000;

/**
 * `/ws/land-grab`: checks messages and hands them to the socket's game. Shares
 * nothing with the badge game's `/ws` (docs/landgrab/multiplayer/multiplayer-plan.md).
 */
@Injectable()
export class LandGrabGateway {
  constructor(private readonly games: LandGrabGamesService) {}

  setWebSocketServer(wsServer: WebSocketServer): void {
    const answered = new WeakSet<WebSocket>();

    // Keeps the load balancer from closing quiet sockets, and drops dead ones so
    // a bot takes over their boat.
    const heartbeat = setInterval(() => {
      for (const socket of wsServer.clients) {
        if (!answered.delete(socket)) {
          socket.terminate();
        } else {
          socket.ping();
        }
      }
    }, HEARTBEAT_MS);
    wsServer.on('close', () => clearInterval(heartbeat));

    wsServer.on('connection', (socket: WebSocket) => {
      answered.add(socket);
      socket.on('pong', () => answered.add(socket));
      this.handleConnection(socket);
    });
  }

  private handleConnection(socket: WebSocket): void {
    let game: LandGrabGame | null = null;
    const helloTimer = setTimeout(() => socket.close(CLOSE_POLICY, 'no hello'), HELLO_TIMEOUT_MS);

    socket.on('message', (raw: RawData) => {
      // Frames already queued when we closed the socket still arrive.
      if (socket.readyState !== socket.OPEN) return;
      const message = parseClientMessage(String(raw));
      if (!message) {
        refuse(socket, 'invalid_message');
      } else if (game) {
        this.handleGameMessage(socket, game, message);
      } else if (message.type !== 'lg.hello') {
        refuse(socket, 'invalid_message');
      } else if (message.protocolVersion !== PROTOCOL_VERSION) {
        refuse(socket, 'update_required');
      } else {
        game = this.games.get(message.gameId) ?? null;
        if (!game) {
          refuse(socket, 'game_not_found');
          return;
        }
        clearTimeout(helloTimer);
        game.connect(socket, message.resumeToken);
      }
    });

    // Without a listener, a bad or oversized frame would crash the process. `ws`
    // closes the socket itself afterwards.
    socket.on('error', (error) => console.warn(`[LANDGRAB] server | socket_error | ${error.message}`));

    socket.on('close', () => {
      clearTimeout(helloTimer);
      game?.disconnect(socket);
    });
  }

  private handleGameMessage(socket: WebSocket, game: LandGrabGame, message: ClientMessage): void {
    if (!game.allowMessage(socket)) return;
    switch (message.type) {
      case 'lg.join': {
        const reason = game.join(socket, cleanPlayerName(message.name), message.avatar);
        if (reason) reject(socket, reason);
        return;
      }
      case 'lg.input':
        game.input(socket, message.seq, message.tick, message.direction);
        return;
      case 'lg.ping':
        game.pong(socket, message.id);
        return;
      case 'lg.leave':
        game.leave(socket);
        return;
      case 'lg.hello':
        refuse(socket, 'invalid_message');
        return;
    }
  }
}

function reject(socket: WebSocket, reason: RejectReason): void {
  socket.send(JSON.stringify({ type: 'lg.rejected', reason }));
}

/** Reject and hang up: the client can't carry on from here. */
function refuse(socket: WebSocket, reason: RejectReason): void {
  reject(socket, reason);
  socket.close(CLOSE_POLICY, reason);
}
