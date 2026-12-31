/**
 * Shared LAN HTTP server for phone setup. The Luna registration entry point
 * lives in index.ts; lan/service.ts passes the resolved data directory and
 * fans change events out over Luna.
 */

import * as http from 'http';
import type * as net from 'net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { bufferFrom, isSafeInteger, parseUrl } from '../compat';
import {
  parseSetupAction,
  SetupActionStore,
} from '../setup/actions';
import { parseSetupState, SetupStateStore } from '../setup/state';
import type { ServiceInfo } from '../shared/setup';
import { ROUTES } from '../shared/routes';
import { createLogger } from '../logger';
import {
  newSetupCredentials,
  pairingSucceeded,
  resetSetupCredentials,
  startPairingAttempt,
  type SetupCredentials,
} from './credentials';

const log = createLogger('lan');

export type ServiceChangeEvent = 'setup-changed';

const PAIRING_MAX_FAILURES = 5;
const PAIRING_LOCK_MS = 60 * 1000;

function getLanIp(): string {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return 'localhost';
}

function send(res: http.ServerResponse, status: number, contentType: string, body: string | Buffer): void {
  const buf = typeof body === 'string' ? bufferFrom(body, 'utf-8') : body;
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': buf.length,
  });
  res.end(buf);
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

// The TV's address, a local name, or a single-label name: a page on a public
// domain re-pointed at the TV (DNS rebinding) carries its own name instead.
// Router DHCP domains too; none can be registered publicly.
const LOCAL_SUFFIXES = ['.local', '.lan', '.home', '.home.arpa', '.internal', '.localdomain'];
export function isLocalHostName(hostHeader: string): boolean {
  const name = hostHeader.replace(/:\d+$/, '').toLowerCase().replace(/\.$/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name === 'localhost') return true;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(name)) return false;
  if (name.indexOf('.') < 0) return true;
  for (let i = 0; i < LOCAL_SUFFIXES.length; i++) {
    const suffix = LOCAL_SUFFIXES[i];
    if (name.length > suffix.length && name.slice(-suffix.length) === suffix) return true;
  }
  return false;
}

function isLoopback(req: http.IncomingMessage): boolean {
  const address = req.socket.remoteAddress || '';
  return address === '127.0.0.1' || address === '::1' ||
    address === '::ffff:127.0.0.1';
}

function readBody(req: http.IncomingMessage, limitBytes = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

// The phone page: bundled-service/src/phone-page, which
// scripts/build-phone-page.mjs builds into one file beside this module.
let _phonePageCache: string | null = null;
function phonePageHtml(): string {
  if (_phonePageCache !== null) return _phonePageCache;
  _phonePageCache = fs.readFileSync(path.join(__dirname, '../phone-page/index.html'), 'utf-8');
  return _phonePageCache;
}

/**
 * Bind the HTTP server on all interfaces. Pass `0` to let the OS assign a
 * free ephemeral port (typical production use — the bound port is returned
 * via the resolved promise and reported to the in-app client through Luna).
 *
 * `dataDir` stores `.setup-token` and `.lan-port`; pass the result of
 * resolveDataDir() (or any writable directory for tests).
 *
 * `onChange` is invoked synchronously after a successful setup-action
 * submission (POST /setup-actions). Use it to fan out a push notification to
 * subscribers through the `serviceEvents` channel.
 */
export function startServer(
  port: number,
  dataDir: string,
  onChange?: (event: ServiceChangeEvent) => void,
  setupActions = new SetupActionStore(),
  setupState = new SetupStateStore(),
  credentials: SetupCredentials = newSetupCredentials(),
): Promise<{ server: http.Server; port: number }> {
  let boundPort = port;
  const pairingAttempts = Object.create(null) as {
    [client: string]: { failures: number; blockedUntil: number; last: number } | undefined;
  };
  // A client quiet for a lock's length, or whose lock is over, starts over.
  const expired = (entry: { blockedUntil: number; last: number }, now: number): boolean =>
    entry.blockedUntil > 0 ? entry.blockedUntil <= now || entry.blockedUntil - now > PAIRING_LOCK_MS
      : now - entry.last > PAIRING_LOCK_MS || now < entry.last;

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const urlObj = parseUrl(req.url || '/', 'http://' + (req.headers.host || 'localhost'));
    const pathname = urlObj.pathname;
    const query = urlObj.query;
    const host = req.headers.host || ('localhost:' + boundPort);
    // The app reads loopback routes from its own origin; the phone page is
    // same-origin, so no other page on the LAN may read a phone route.
    if (isLoopback(req)) res.setHeader('Access-Control-Allow-Origin', '*');
    if (!isLocalHostName(host)) {
      sendJson(res, 403, { error: 'Open the phone page by the TV\'s address' });
      return;
    }

    try {
      if (pathname === ROUTES.info) {
        if (!isLoopback(req)) {
          sendJson(res, 403, { error: 'Local access only' });
          return;
        }
        const ip = getLanIp();
        const hostPort = host.indexOf(':') >= 0 ? host.split(':')[1] : String(boundPort);
        const info: ServiceInfo = {
          ip,
          port: parseInt(hostPort, 10) || boundPort,
          setupUrl: 'http://' + ip + ':' + hostPort + '/?token=' + credentials.token,
          manualUrl: 'http://' + ip + ':' + hostPort,
          pairingCode: credentials.pairingCode,
          dataDir,
        };
        sendJson(res, 200, info);
      } else if (pathname === '/' && req.method === 'GET') {
        send(res, 200, 'text/html; charset=utf-8', phonePageHtml());
      } else if (pathname === ROUTES.pair && req.method === 'POST') {
        const origin = req.headers.origin;
        if (origin && origin !== 'http://' + host) {
          sendJson(res, 403, { error: 'Pairing only from the setup page' });
          return;
        }
        const client = req.socket.remoteAddress || 'unknown';
        const now = Date.now();
        // Counted before the body is read, so requests in flight together all count.
        let current = pairingAttempts[client];
        if (current && expired(current, now)) current = undefined;
        const blockedFor = current && current.blockedUntil > now
          ? current.blockedUntil - now
          : startPairingAttempt(credentials, now);
        if (blockedFor > 0) {
          sendJson(res, 429, { error: 'Too many pairing attempts', retryAfter: Math.ceil(blockedFor / 1000) });
          return;
        }
        if (!current) {
          for (const key of Object.keys(pairingAttempts)) {
            if (expired(pairingAttempts[key]!, now)) delete pairingAttempts[key];
          }
        }
        const attempt = current || { failures: 0, blockedUntil: 0, last: now };
        attempt.last = now;
        attempt.failures++;
        if (attempt.failures >= PAIRING_MAX_FAILURES) attempt.blockedUntil = now + PAIRING_LOCK_MS;
        pairingAttempts[client] = attempt;
        let submitted = '';
        try {
          const body = JSON.parse(await readBody(req, 1024)) as { code?: unknown };
          submitted = typeof body.code === 'string' ? body.code : '';
        } catch {
          sendJson(res, 400, { error: 'Invalid pairing request' });
          return;
        }
        if (submitted !== credentials.pairingCode) {
          sendJson(res, attempt.blockedUntil ? 429 : 401, {
            error: attempt.blockedUntil ? 'Too many pairing attempts' : 'Invalid pairing code',
            retryAfter: attempt.blockedUntil ? Math.ceil(PAIRING_LOCK_MS / 1000) : undefined,
          });
          return;
        }
        delete pairingAttempts[client];
        pairingSucceeded(credentials);
        sendJson(res, 200, { token: credentials.token });
      } else if (pathname === ROUTES.pairReset && req.method === 'POST') {
        if (!isLoopback(req)) {
          sendJson(res, 403, { error: 'Local access only' });
          return;
        }
        const saved = resetSetupCredentials(credentials, dataDir);
        sendJson(res, saved ? 200 : 500, { reset: saved });
      } else if (pathname === ROUTES.setupState && req.method === 'PUT') {
        if (!isLoopback(req)) {
          sendJson(res, 403, { error: 'Local access only' });
          return;
        }
        try {
          setupState.set(parseSetupState(JSON.parse(await readBody(req, 64 * 1024))));
          sendJson(res, 200, { updated: true });
        } catch (e) {
          sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
        }
      } else if (pathname === ROUTES.setupState && req.method === 'GET') {
        if (query('token') !== credentials.token) {
          sendJson(res, 403, { error: 'Invalid setup token' });
          return;
        }
        sendJson(res, 200, setupState.get());
      } else if (pathname === ROUTES.setupActions && req.method === 'POST') {
        if (query('token') !== credentials.token) {
          sendJson(res, 403, { error: 'Invalid setup token' });
          return;
        }
        try {
          const action = setupActions.add(parseSetupAction(JSON.parse(await readBody(req, 64 * 1024))));
          try { onChange?.('setup-changed'); } catch (cbErr) {
            log.error('onChange callback threw:', cbErr);
          }
          sendJson(res, 201, { id: action.id, type: action.type });
        } catch (e) {
          sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
        }
      } else if (pathname === ROUTES.setupActions && req.method === 'GET') {
        if (!isLoopback(req)) {
          sendJson(res, 403, { error: 'Local access only' });
          return;
        }
        sendJson(res, 200, setupActions.list());
      } else if (pathname.indexOf(ROUTES.setupActions + '/') === 0 && req.method === 'GET') {
        if (query('token') !== credentials.token) {
          sendJson(res, 403, { error: 'Invalid setup token' });
          return;
        }
        const id = Number(pathname.slice((ROUTES.setupActions + '/').length));
        const pending = isSafeInteger(id) &&
          setupActions.list().some(action => action.id === id);
        sendJson(res, 200, { id, pending });
      } else if (pathname.indexOf(ROUTES.setupActions + '/') === 0 && req.method === 'DELETE') {
        if (!isLoopback(req)) {
          sendJson(res, 403, { error: 'Local access only' });
          return;
        }
        const id = Number(pathname.slice((ROUTES.setupActions + '/').length));
        const deleted = isSafeInteger(id) && setupActions.remove(id);
        sendJson(res, deleted ? 200 : 404, { deleted, id });
      } else {
        send(res, 404, 'text/plain; charset=utf-8',
          'Not found. Use /, /setup-actions, or /info');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.indexOf('EPIPE') >= 0 || msg.indexOf('ECONNRESET') >= 0) return;
      try { send(res, 500, 'text/plain; charset=utf-8', 'Internal error: ' + msg); } catch { /* ignore */ }
    }
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      handleRequest(req, res).catch(() => {
        try { res.writeHead(500); res.end('Internal Server Error'); } catch { /* ignore */ }
      });
    });
    // A closed server also ends its open connections: a kept-alive socket
    // must not reach it after stop.
    const sockets: net.Socket[] = [];
    server.on('connection', (socket: net.Socket) => {
      sockets.push(socket);
      socket.on('close', () => {
        const index = sockets.indexOf(socket);
        if (index >= 0) sockets.splice(index, 1);
      });
    });
    const close = server.close.bind(server);
    server.close = (callback?: (err?: Error) => void): http.Server => {
      close(callback);
      sockets.slice().forEach(socket => socket.destroy());
      return server;
    };
    const onError = (err: NodeJS.ErrnoException): void => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : port;
      boundPort = actualPort;
      log.info('listening on http://0.0.0.0:' + actualPort);
      log.info('phone page: http://' + getLanIp() + ':' + actualPort + '/');
      // Permanent error handler so post-listen errors don't crash the process.
      server.on('error', (e) => log.error('server error:', e));
      resolve({ server, port: actualPort });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '0.0.0.0');
  });
}
