import { useEffect, useState } from 'react';
import {
  LAND_GRAB_WS_PATH,
  PROTOCOL_VERSION,
  serverMessageSchema,
  type ClientMessage,
  type GameInfo,
  type ServerMessage,
} from '@emoji-app/land-grab-protocol';
import { getWsUrl } from '../shared/ws-url';

const RETRY_MS = 2_000;
/** WebSocket close code for "policy violation": the game is gone, so don't try again. */
const CLOSE_POLICY = 1008;

export type RoundEnd = Extract<ServerMessage, { type: 'lg.ended' }>;

export type LiveLandGrabGame = {
  game: GameInfo | null;
  /** The round just played, during `results`. */
  ended: RoundEnd | null;
  connected: boolean;
  /** The game was closed, or never existed. */
  gone: boolean;
};

const INITIAL: LiveLandGrabGame = { game: null, ended: null, connected: false, gone: false };

/** Follow a game live, as a player would, but without joining it. */
export function useLandGrabGame(gameId: string): LiveLandGrabGame {
  const [live, setLive] = useState(INITIAL);

  useEffect(() => {
    let socket: WebSocket;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setLive(INITIAL);

    const open = () => {
      socket = new WebSocket(new URL(LAND_GRAB_WS_PATH, getWsUrl()));
      socket.onopen = () => {
        const hello: ClientMessage = {
          type: 'lg.hello',
          gameId,
          protocolVersion: PROTOCOL_VERSION,
          clientVersion: `referee-${__APP_VERSION__}`,
        };
        socket.send(JSON.stringify(hello));
      };
      socket.onmessage = (event) => {
        const parsed = serverMessageSchema.safeParse(JSON.parse(String(event.data)));
        if (!parsed.success) return;
        const message = parsed.data;
        if (message.type === 'lg.welcome' || message.type === 'lg.game') {
          const { game } = message;
          setLive((current) => ({
            game,
            ended: game.phase === 'results' ? current.ended : null,
            connected: true,
            gone: false,
          }));
        } else if (message.type === 'lg.ended') {
          setLive((current) => ({ ...current, ended: message }));
        }
      };
      socket.onclose = (event) => {
        const gone = event.code === CLOSE_POLICY;
        setLive((current) => ({ ...current, connected: false, gone }));
        if (!gone) retry = setTimeout(open, RETRY_MS);
      };
    };
    open();

    return () => {
      clearTimeout(retry);
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    };
  }, [gameId]);

  return live;
}
