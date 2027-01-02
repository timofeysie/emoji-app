import 'reflect-metadata';
import path from 'path';
import { existsSync } from 'fs';
import express from 'express';
import cors from 'cors';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { WebSocketServer } from 'ws';
import { AppModule } from './app.module';
import { BadgeStateService } from './badge-state.service';
import { LAND_GRAB_MAX_MESSAGE_BYTES, LAND_GRAB_WS_PATH, LandGrabGateway } from './land-grab/land-grab.gateway';
import { serveLandGrabPage } from './land-grab/land-grab-page';
import { routeWebSocketUpgrades } from './ws-upgrade-router';
import { requestLoggingMiddleware } from './request-logging.middleware';
import { APP_VERSION } from './app-version';
import { CHAT_BODY_LIMIT_BYTES } from './chat/chat-context';

async function bootstrap(): Promise<void> {
  const host = process.env['HOST'] ?? 'localhost';
  const port = process.env['PORT'] ? Number(process.env['PORT']) : 3000;
  const openAiApiKey = process.env['OPENAI_API_KEY'];
  if (!openAiApiKey) {
    throw new Error('OPENAI_API_KEY is not set');
  }

  const expressApp = express();
  expressApp.use(cors());
  // The chat resends its whole history, which can hold chapter-sized tool calls
  // (docs/hashbrown/creating-games-with-hashbrown.md). Parsed first, so the
  // default 100 kB parser below skips it.
  expressApp.use('/api/chat', express.json({ limit: CHAT_BODY_LIMIT_BYTES }));
  expressApp.use(express.json());
  expressApp.use(requestLoggingMiddleware);

  serveLandGrabPage(expressApp, path.join(__dirname, 'land-grab-web', 'index.html'));

  // Serve the Vite-built SPA BEFORE Nest attaches its router. Otherwise Nest handles
  // unmatched GET routes first and returns JSON 404 ("Cannot GET /") instead of index.html.
  const staticPath = path.join(__dirname, 'client-react');
  if (existsSync(staticPath)) {
    expressApp.use(express.static(staticPath));
    expressApp.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path === '/ws' || req.path.startsWith('/ws/')) {
        next();
        return;
      }
      res.sendFile(path.join(staticPath, 'index.html'));
    });
  }

  const nestApp = await NestFactory.create(
    AppModule,
    new ExpressAdapter(expressApp),
    { bodyParser: false },
  );
  await nestApp.init();

  const httpServer = nestApp.getHttpServer();
  const wsServer = new WebSocketServer({ noServer: true });
  const landGrabWsServer = new WebSocketServer({ noServer: true, maxPayload: LAND_GRAB_MAX_MESSAGE_BYTES });
  routeWebSocketUpgrades(httpServer, { '/ws': wsServer, [LAND_GRAB_WS_PATH]: landGrabWsServer });
  const badgeStateService = nestApp.get(BadgeStateService);
  badgeStateService.setWebSocketServer(wsServer);
  nestApp.get(LandGrabGateway).setWebSocketServer(landGrabWsServer);

  await nestApp.listen(port, host);
  console.log(`[ ready ] http://${host}:${port} (v${APP_VERSION})`);
}

void bootstrap();
