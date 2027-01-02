import { existsSync } from 'fs';
import type { Express } from 'express';

/**
 * On the host named by `LAND_GRAB_HOST`, every page is the LandGrab player page
 * (one HTML file, built by `apps/land-grab-web`). `/api` and `/ws` work as on any
 * other host, so the page plays on the server it came from.
 */
export function serveLandGrabPage(app: Express, file: string, host = process.env['LAND_GRAB_HOST']): void {
  if (!host || !existsSync(file)) return;
  app.get('*', (req, res, next) => {
    if (req.hostname !== host || /^\/(api|ws)(\/|$)/.test(req.path)) next();
    else res.sendFile(file);
  });
}
