import express from 'express';
import { createServer, request, type Server } from 'http';
import type { AddressInfo } from 'net';
import { serveLandGrabPage } from './land-grab-page';

describe('serveLandGrabPage', () => {
  let server: Server;

  beforeEach(async () => {
    const app = express();
    serveLandGrabPage(app, __filename, 'landgrab.example.com');
    app.get('*', (_, res) => void res.send('emoji-app'));
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  function get(host: string, path: string): Promise<string> {
    const { port } = server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port, path, headers: { host }, agent: false }, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk)).on('end', () => resolve(body));
      }).on('error', reject).end();
    });
  }

  it.each(['/', '/anything'])('serves the player page at %s on the LandGrab host', async (path) => {
    expect(await get('landgrab.example.com', path)).toContain('serveLandGrabPage');
  });

  it.each([
    ['landgrab.example.com', '/api/land-grab/games'],
    ['emoji.example.com', '/'],
  ])('leaves %s%s alone', async (host, path) => {
    expect(await get(host, path)).toBe('emoji-app');
  });
});
