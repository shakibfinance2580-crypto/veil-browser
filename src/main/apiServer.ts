/**
 * Veil local automation API (AdsPower-style).
 *
 * Security model:
 * - Binds 127.0.0.1 only — never reachable from the network.
 * - Every request needs `Authorization: Bearer <token>`; compared in
 *   constant time. No CORS headers are emitted, so browsers on other
 *   origins cannot read responses (and preflights get no approval).
 * - JSON in/out only, request bodies capped at 64 KB, inputs sanitized
 *   here before handlers see them. Handlers are injected by main.ts,
 *   so this module has no Electron imports and is unit-testable.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

export interface ApiHandlers {
  listProfiles(): Promise<unknown>;
  createProfile(body: { name: string; group?: string }): Promise<unknown>;
  startProfile(id: string, url?: string): Promise<unknown>;
  stopProfile(id: string): Promise<unknown>;
  getCookies(id: string): Promise<unknown>;
}

export interface ApiServerOptions {
  /** Default 50325. Tests pass 0 for an ephemeral port. */
  port?: number;
  host?: string;
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_NAME_LENGTH = 80;
const MAX_GROUP_LENGTH = 60;
const MAX_ID_LENGTH = 128;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, error: string): void {
  sendJson(res, status, { ok: false, error });
}

/** Constant-time bearer check; length mismatch still burns a compare. */
function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Compare against itself so timing does not reveal the length class.
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function sanitizeText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return null;
  // Reject control characters (incl. NUL/newlines) in names/ids.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function sanitizeUrl(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function readJsonBody(req: IncomingMessage): Promise<{ body?: unknown; error?: string; status?: number }> {
  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      // Keep draining (discarding) so the client can finish sending and
      // still receive the 413 instead of a reset socket.
      tooLarge = true;
      continue;
    }
    chunks.push(buf);
  }
  if (tooLarge) return { error: 'Request body too large', status: 413 };
  if (total === 0) return { body: {} };
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { error: 'Invalid JSON body', status: 400 };
  }
}

export class VeilApiServer {
  private server: Server | null = null;
  private readonly port: number;
  private readonly host: string;
  private boundPort: number | null = null;

  constructor(
    private readonly handlers: ApiHandlers,
    private readonly getToken: () => string,
    options: ApiServerOptions = {},
  ) {
    this.port = options.port ?? 50325;
    this.host = options.host ?? '127.0.0.1';
  }

  status(): { enabled: boolean; port: number; host: string } {
    return {
      enabled: this.server !== null && this.boundPort !== null,
      port: this.boundPort ?? this.port,
      host: this.host,
    };
  }

  /** Never throws: bind failures (e.g. port in use) come back as {ok:false}. */
  start(): Promise<{ ok: boolean; error?: string; port?: number }> {
    if (this.server) return Promise.resolve({ ok: true, port: this.boundPort ?? this.port });
    return new Promise((resolve) => {
      const server = createServer((req, res) => {
        this.handle(req, res).catch(() => {
          if (!res.headersSent) sendError(res, 500, 'Internal error');
          else res.end();
        });
      });
      const onError = (err: NodeJS.ErrnoException) => {
        this.server = null;
        this.boundPort = null;
        resolve({
          ok: false,
          error: err.code === 'EADDRINUSE'
            ? `Port ${this.port} is already in use`
            : `API server failed to start: ${err.message}`,
        });
      };
      server.once('error', onError);
      server.listen(this.port, this.host, () => {
        server.removeListener('error', onError);
        server.on('error', () => { /* keep process alive on runtime socket errors */ });
        const addr = server.address();
        this.boundPort = addr && typeof addr === 'object' ? addr.port : this.port;
        this.server = server;
        resolve({ ok: true, port: this.boundPort });
      });
    });
  }

  stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.boundPort = null;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      // Drop keep-alive sockets so close() does not hang.
      server.closeAllConnections?.();
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      return sendError(res, 400, 'Bad request URL');
    }

    // Auth first, for every route (including unknown ones).
    const expected = this.getToken();
    const auth = req.headers.authorization ?? '';
    const provided = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    if (!expected || !provided || !tokenMatches(provided, expected)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return sendError(res, 401, 'Unauthorized: missing or invalid bearer token');
    }

    const cookiesMatch = /^\/api\/v1\/profile\/([^/]+)\/cookies$/.exec(pathname);

    type Route = { method: string; run: () => Promise<void> };
    const routes = new Map<string, Route>([
      ['/api/v1/status', {
        method: 'GET',
        run: async () => sendJson(res, 200, {
          ok: true,
          data: { app: 'veil-browser', apiVersion: 1, ...this.status() },
        }),
      }],
      ['/api/v1/profile/list', {
        method: 'GET',
        run: async () => sendJson(res, 200, { ok: true, data: await this.handlers.listProfiles() }),
      }],
      ['/api/v1/profile/create', {
        method: 'POST',
        run: async () => {
          const parsed = await readJsonBody(req);
          if (parsed.error) return sendError(res, parsed.status ?? 400, parsed.error);
          const body = (parsed.body ?? {}) as Record<string, unknown>;
          const name = sanitizeText(body.name, MAX_NAME_LENGTH);
          if (!name) return sendError(res, 400, `name is required (1-${MAX_NAME_LENGTH} chars)`);
          let group: string | undefined;
          if (body.group !== undefined) {
            group = sanitizeText(body.group, MAX_GROUP_LENGTH) ?? undefined;
            if (!group) return sendError(res, 400, `group must be 1-${MAX_GROUP_LENGTH} chars`);
          }
          sendJson(res, 200, { ok: true, data: await this.handlers.createProfile({ name, group }) });
        },
      }],
      ['/api/v1/profile/start', {
        method: 'POST',
        run: async () => {
          const parsed = await readJsonBody(req);
          if (parsed.error) return sendError(res, parsed.status ?? 400, parsed.error);
          const body = (parsed.body ?? {}) as Record<string, unknown>;
          const id = sanitizeText(body.id, MAX_ID_LENGTH);
          if (!id) return sendError(res, 400, 'id is required');
          const url = sanitizeUrl(body.url);
          if (url === null) return sendError(res, 400, 'url must be http(s)');
          sendJson(res, 200, { ok: true, data: await this.handlers.startProfile(id, url) });
        },
      }],
      ['/api/v1/profile/stop', {
        method: 'POST',
        run: async () => {
          const parsed = await readJsonBody(req);
          if (parsed.error) return sendError(res, parsed.status ?? 400, parsed.error);
          const body = (parsed.body ?? {}) as Record<string, unknown>;
          const id = sanitizeText(body.id, MAX_ID_LENGTH);
          if (!id) return sendError(res, 400, 'id is required');
          sendJson(res, 200, { ok: true, data: await this.handlers.stopProfile(id) });
        },
      }],
    ]);

    if (cookiesMatch) {
      if (method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return sendError(res, 405, 'Method not allowed');
      }
      let id: string | null;
      try {
        id = sanitizeText(decodeURIComponent(cookiesMatch[1]), MAX_ID_LENGTH);
      } catch {
        id = null;
      }
      if (!id) return sendError(res, 400, 'Invalid profile id');
      return sendJson(res, 200, { ok: true, data: await this.handlers.getCookies(id) });
    }

    const route = routes.get(pathname);
    if (!route) return sendError(res, 404, 'Not found');
    if (method !== route.method) {
      res.setHeader('Allow', route.method);
      return sendError(res, 405, 'Method not allowed');
    }
    await route.run();
  }
}
