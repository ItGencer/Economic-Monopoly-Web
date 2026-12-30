import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
import { createServer, Server } from 'node:http';
import { attachGameSync } from '../server/game-sync.mjs';
import { join } from 'node:path';
import { accessApi } from '../server/access.mjs';
import { openDatabase } from '../server/db/postgres.mjs';

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
const angularApp = new AngularNodeAppEngine();

// E05. Пререндер і публічні маршрути не відкривають підключення до PostgreSQL.
let pool: ReturnType<typeof openDatabase> | undefined;
const database = () => (pool ??= openDatabase());
const attached = new WeakSet<Server>();
let publishGame: ((id: string) => Promise<void>) | undefined;
function attach(server: Server) {
  if (attached.has(server)) return;
  publishGame = attachGameSync(server, database).publishGame;
  attached.add(server);
}

// Під час ng serve HTTP-сервер належить Angular CLI.
app.use((req, _res, next) => {
  if ('server' in req.socket && req.socket.server instanceof Server) attach(req.socket.server);
  next();
});
app.use(
  '/api',
  accessApi(database, (id) => void publishGame?.(id)),
);

/**
 * Serve static files from /browser
 */
app.use(
  express.static(browserDistFolder, {
    maxAge: '1y',
    index: false,
    redirect: false,
  }),
);

/**
 * Handle all other requests by rendering the Angular application.
 */
app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
    .catch(next);
});

/**
 * Start the server if this module is the main entry point, or it is ran via PM2.
 * The server listens on the port defined by the `PORT` environment variable, or defaults to 4000.
 */
if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 4000;
  const server = createServer(app);
  attach(server);
  server.listen(port, () => {
    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

/**
 * Request handler used by the Angular CLI (for dev-server and during build) or Firebase Cloud Functions.
 */
export const reqHandler = createNodeRequestHandler(app);
