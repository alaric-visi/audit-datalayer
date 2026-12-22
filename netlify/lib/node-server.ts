/**
 * Runs the API handlers under plain Node: the standalone server (server.mjs) and Vite's dev server.
 * Netlify provides rate limits, HTTPS and header rules itself; here they are applied in code.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { ApiErrorBody, ApiErrorCode } from '../../src/shared/api-types.ts';
import { handleCaptureRequest } from './browser-capture.ts';
import { handleProxyRequest } from './page-proxy.ts';

type ApiHandler = (req: Request) => Promise<Response>;

export const API_ROUTES: Record<string, ApiHandler> = {
    '/api/fetch-page': (req) => handleProxyRequest(req),
    '/api/capture-page': (req) => handleCaptureRequest(req, { budgetMs: 24_000 }),
};

const pathOf = (req: IncomingMessage) => (req.url ?? '/').split('?')[0] || '/';

export function sendJsonError(res: ServerResponse, status: number, code: ApiErrorCode, message: string, headers: Record<string, string> = {}): void {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify({ ok: false, error: { code, message }, message } satisfies ApiErrorBody));
}

/** Converts a Node request to a web Request, aborted if the visitor disconnects, and writes the Response back. */
export async function runApi(handler: ApiHandler, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const abort = new AbortController();
    res.on('close', () => {
        if (!res.writableFinished) abort.abort();
    });
    try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
            if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
        }
        // The host is irrelevant to the handlers, and the visitor controls the Host header.
        const response = await handler(new Request(new URL(req.url ?? '/', 'http://localhost'), { method: req.method, headers, signal: abort.signal }));
        const body = await response.text();
        if (res.destroyed) return;
        response.headers.forEach((value, name) => res.setHeader(name, value));
        res.statusCode = response.status;
        res.end(body);
    } catch (error) {
        if (res.destroyed) return;
        console.error(error);
        if (res.headersSent) res.end();
        else sendJsonError(res, 500, 'upstream_error', 'The server hit an unexpected error.');
    }
}

/** Connect-style middleware for Vite's dev and preview servers. */
export function apiMiddleware() {
    return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
        const handler = API_ROUTES[pathOf(req)];
        if (handler) void runApi(handler, req, res);
        else next();
    };
}

/* ------------------------------------------------------------------ */
/* Limits                                                              */
/* ------------------------------------------------------------------ */

/** Fixed-window counter per client. take() counts one use; both return the seconds to wait, or 0 if allowed. */
export function rateLimiter(limit: number, windowMs = 60_000, now: () => number = Date.now) {
    const windows = new Map<string, { count: number; resetAt: number }>();
    const wait = (client: string): number => {
        const current = windows.get(client);
        const left = current ? current.resetAt - now() : 0;
        return current && left > 0 && current.count >= limit ? Math.ceil(left / 1000) : 0;
    };
    const take = (client: string): number => {
        const time = now();
        const current = windows.get(client);
        if (!current || current.resetAt <= time) {
            // Drop finished windows so the map can't grow without bound.
            if (windows.size > 1_000) for (const [key, w] of windows) if (w.resetAt <= time) windows.delete(key);
            windows.set(client, { count: 1, resetAt: time + windowMs });
            return 0;
        }
        const seconds = wait(client);
        if (!seconds) current.count++;
        return seconds;
    };
    return { take, wait };
}

/** An IPv6 visitor usually controls a whole /64, so it counts as one client. */
export function clientKey(address: string): string {
    const ip = address.replace(/^::ffff:(?=\d+\.)/i, '');
    if (!ip.includes(':')) return ip;
    const [head, tail] = ip.toLowerCase().split('::');
    const start = head ? head.split(':') : [];
    const end = tail ? tail.split(':') : [];
    const groups = tail === undefined ? start : [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end];
    return `${groups.slice(0, 4).join(':')}::/64`;
}

/* ------------------------------------------------------------------ */
/* Standalone server                                                   */
/* ------------------------------------------------------------------ */

/** Keep in step with netlify.toml (checked by a test). */
export const SECURITY_HEADERS: Record<string, string> = {
    'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' https:; form-action 'self'; base-uri 'none'; frame-ancestors 'self'",
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
};

const MIME_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
};

export interface ServerOptions {
    distDir: string;
    /** Asked for with HTTP Basic auth (any user name) on every request when set. */
    password?: string;
    /** Set behind a reverse proxy: take the visitor's address from X-Forwarded-For and accept any Host. */
    trustProxy?: boolean;
    /** True when listening on this computer only. Then only local host names are accepted. */
    localOnly?: boolean;
    /** Browser captures allowed at once, across all visitors. */
    maxCaptures?: number;
    fetchesPerMinute?: number;
    capturesPerMinute?: number;
    routes?: Record<string, ApiHandler>;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const digest = (text: string) => crypto.createHash('sha256').update(text).digest();

function passwordMatches(header: string | undefined, password: string): boolean {
    const encoded = /^Basic\s+(\S+)$/i.exec(header ?? '')?.[1];
    if (!encoded) return false;
    const given = Buffer.from(encoded, 'base64').toString('utf8');
    return crypto.timingSafeEqual(digest(given.slice(given.indexOf(':') + 1)), digest(password));
}

export function createAuditServer(options: ServerOptions): http.Server {
    const { distDir, password, trustProxy = false, localOnly = false, maxCaptures = 2, routes = API_ROUTES } = options;
    const limits: Record<string, ReturnType<typeof rateLimiter>> = {
        '/api/fetch-page': rateLimiter(options.fetchesPerMinute ?? 60),
        '/api/capture-page': rateLimiter(options.capturesPerMinute ?? 6),
    };
    const wrongPassword = rateLimiter(10);
    let captures = 0;

    const addressOf = (req: IncomingMessage) => {
        // The last entry is the one our own proxy added; earlier ones can be made up by the visitor.
        const forwarded = trustProxy
            ? String(req.headers['x-forwarded-for'] ?? '')
                  .split(',')
                  .pop()
                  ?.trim()
            : '';
        return clientKey(forwarded || req.socket.remoteAddress || 'unknown');
    };

    return http.createServer((req, res) => {
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
        const pathname = pathOf(req);
        const client = addressOf(req);

        // Stops other websites reaching a local server by pointing their own domain at 127.0.0.1.
        if (localOnly && !trustProxy && !LOCAL_HOST.test(req.headers.host ?? '')) {
            return sendJsonError(res, 403, 'forbidden', 'This server only accepts local requests.');
        }
        if (password) {
            // Checked first, so guesses made while locked out reveal nothing, even a right one.
            const locked = wrongPassword.wait(client);
            if (locked) return sendJsonError(res, 429, 'rate_limited', `Too many attempts. Try again in ${locked} seconds.`, { 'Retry-After': String(locked) });
        }
        if (password && !passwordMatches(req.headers.authorization, password)) {
            // A browser's first request never carries a password, so only real attempts count.
            if (req.headers.authorization) wrongPassword.take(client);
            return sendJsonError(res, 401, 'unauthorized', 'A password is required.', { 'WWW-Authenticate': 'Basic realm="Audit DataLayer", charset="UTF-8"' });
        }

        const handler = routes[pathname];
        if (!handler) return serveStatic(distDir, pathname, req, res);

        const wait = limits[pathname]?.take(client) ?? 0;
        if (wait) return sendJsonError(res, 429, 'rate_limited', `Too many scans. Try again in ${wait} seconds.`, { 'Retry-After': String(wait) });
        if (pathname !== '/api/capture-page') return void runApi(handler, req, res);
        if (captures >= maxCaptures) return sendJsonError(res, 503, 'busy', 'Other browser scans are running. Try again in a moment.', { 'Retry-After': '10' });
        captures++;
        void runApi(handler, req, res).finally(() => captures--);
    });
}

function serveStatic(distDir: string, pathname: string, req: IncomingMessage, res: ServerResponse): void {
    const plain = (status: number, text: string) => void res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(405, 'Method not allowed');

    let decoded: string;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        return plain(400, 'Bad request');
    }
    if (decoded.includes('\0')) return plain(400, 'Bad request');
    const root = path.resolve(distDir);
    const wanted = path.resolve(root, `.${path.posix.normalize(`/${decoded}`)}`);
    if (wanted !== root && !wanted.startsWith(root + path.sep)) return plain(403, 'Forbidden');

    const isFile = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
    const file = isFile(wanted) ? wanted : path.join(root, 'index.html');
    // A missing asset is an error; any other path belongs to the app.
    if (file !== wanted && path.extname(wanted)) return plain(404, 'Not found');
    if (!isFile(file)) return plain(404, 'Not found. Run `npm run build` first.');

    res.writeHead(200, {
        'Content-Type': MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        // Vite puts a content hash in asset names, so they never change.
        'Cache-Control': decoded.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') return void res.end();
    fs.createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res);
}
