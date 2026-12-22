/**
 * Runs a page in headless Chromium and records what happens at runtime:
 * every dataLayer push (with timing), every tracking request the tags try to send,
 * an optional click on the consent banner (accept or reject), cookies, and the rendered DOM.
 *
 * Tracking requests are answered locally with 204 and never reach Google, Meta and co.,
 * so scans don't pollute the scanned site's analytics or ad data.
 *
 * Security: when Chromium is launched here, all its traffic goes through a local proxy that
 * resolves every hostname and refuses private, loopback and reserved addresses at connect time
 * (covering redirects, subresources, fetch/XHR and WebSockets). WebRTC is limited to proxied
 * traffic. With BROWSER_WS_ENDPOINT, the remote browser service provides the isolation instead.
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { Browser, BrowserContext, HTTPRequest, Page } from 'puppeteer-core';
import { DEFAULT_PORTS, guardedLookup, isPublicAddress, ProxyError, USER_AGENTS, validateTarget } from './page-proxy.ts';
import type {
    ApiErrorBody,
    ApiErrorCode,
    CapturedCookie,
    CapturedPush,
    CapturedRequest,
    CapturePhase,
    CaptureResult,
    ConsentChoice,
    UserAgentChoice,
} from '../../src/shared/api-types.ts';
import { trackingVendor } from '../../src/shared/vendors.ts';

export interface CaptureOptions {
    userAgent?: UserAgentChoice;
    /** Which button to click on the cookie banner. Left alone when omitted. */
    consent?: ConsentChoice;
    /** After the click, load the page again to see what the remembered choice changes. */
    reload?: boolean;
    /** dataLayer variable names to hook (from the static scan); "dataLayer" is always included. */
    dataLayerNames?: string[];
    /** Total time budget. Keep it under the function's own limit (30 s by default on Netlify). */
    budgetMs?: number;
    /** Tests can relax the address policy (production uses isPublicAddress). */
    isAddressAllowed?: (ip: string) => boolean;
    allowedPorts?: string[];
    /** Override how the browser is obtained (tests, local development). */
    launch?: (extraArgs: string[]) => Promise<Browser>;
    /** Stops the capture and closes the browser, e.g. when the visitor cancels. */
    signal?: AbortSignal;
}

const MAX_PUSHES = 500;
const MAX_HITS = 300;
const MAX_BODY = 8_000;
const MAX_HTML = 2_500_000;
const RECORD_BINDING = '__dleRecord';

/** Requests that are tag hits: recorded and answered locally instead of being sent. */
export const isTrackingHit = (url: string) => trackingVendor(url) !== undefined;

const UNSAFE_CHROMIUM_ARGS = new Set(['--disable-web-security', '--allow-running-insecure-content', '--disable-site-isolation-trials']);

/* ------------------------------------------------------------------ */
/* In-page hook (serialised and injected before any page script runs)  */
/* ------------------------------------------------------------------ */

/**
 * Source text that runs `fn` in the page. Some bundlers wrap inner functions in a `__name()` helper
 * that only exists on the server, so a harmless local version is supplied with the code.
 */
export function inPage<A extends unknown[]>(fn: (...args: A) => unknown, ...args: A): string {
    return `(() => { const __name = (f) => f; return (${fn.toString()})(...${JSON.stringify(args)}); })()`;
}

function pageHook(names: string[], binding: string): void {
    const w = window as unknown as Record<string, unknown>;
    const send = (payload: unknown) => {
        try {
            (w[binding] as (p: unknown) => void)(payload);
        } catch {
            /* binding not ready */
        }
    };

    // Block page-level WebSocket and peer connections; capture never needs them.
    try {
        w.WebSocket = undefined;
        w.RTCPeerConnection = undefined;
        w.webkitRTCPeerConnection = undefined;
    } catch {
        /* ignore */
    }
    // Requests made by a service worker can't be intercepted, so tags could send real hits through one.
    try {
        if (navigator.serviceWorker) {
            navigator.serviceWorker.register = () => Promise.reject(new DOMException('Service workers are disabled during audits.', 'SecurityError'));
        }
    } catch {
        /* ignore */
    }

    // Embedded frames (chat widgets, payment forms) can have a dataLayer of their own. Only record the page's.
    if (window !== window.top) return;

    const isArgs = (v: unknown) => Object.prototype.toString.call(v) === '[object Arguments]';
    const describeNode = (n: Node) => {
        const el = n as Element;
        let s = (el.tagName || n.nodeName || 'node').toLowerCase();
        if (el.id) s += `#${el.id}`;
        else if (typeof el.className === 'string' && el.className.trim()) s += `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`;
        return `⟨${s}⟩`;
    };
    const stack: unknown[] = [];
    const serialize = (v: unknown, depth: number): unknown => {
        if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
        if (v === undefined) return null;
        if (typeof v === 'function') return '⟨function⟩';
        if (typeof v !== 'object') return String(v);
        if (depth > 8) return '⟨…⟩';
        if (typeof Node !== 'undefined' && v instanceof Node) return describeNode(v);
        if (v === window) return '⟨window⟩';
        if (stack.includes(v)) return '⟨circular⟩';
        stack.push(v);
        try {
            if (Array.isArray(v) || isArgs(v)) return Array.prototype.slice.call(v, 0, 300).map((x: unknown) => serialize(x, depth + 1));
            if (v instanceof Date) return v.toISOString();
            const out: Record<string, unknown> = {};
            let n = 0;
            for (const k in v) {
                if (n++ >= 200) break;
                try {
                    out[k] = serialize((v as Record<string, unknown>)[k], depth + 1);
                } catch {
                    out[k] = '⟨unreadable⟩';
                }
            }
            return out;
        } finally {
            stack.pop();
        }
    };
    const record = (name: string, item: unknown, initial: boolean) =>
        send({ name, at: Date.now(), kind: isArgs(item) ? 'gtag' : initial ? 'initial' : 'push', data: serialize(item, 0) });

    const wrap = (name: string, arr: unknown): unknown => {
        if (!Array.isArray(arr) || (arr as unknown as { __dle?: boolean }).__dle) return arr;
        Object.defineProperty(arr, '__dle', { value: true });
        arr.forEach((item) => record(name, item, true));
        let inner = arr.push;
        let active = false;
        const wrapped = function (this: unknown[], ...items: unknown[]) {
            // GTM replaces push with its own function that calls the previous push; avoid double counting.
            if (active) return Array.prototype.push.apply(this, items);
            active = true;
            try {
                items.forEach((item) => record(name, item, false));
                return inner.apply(this, items);
            } finally {
                active = false;
            }
        };
        Object.defineProperty(arr, 'push', {
            configurable: true,
            get: () => wrapped,
            set: (fn) => {
                inner = fn;
            },
        });
        return arr;
    };

    for (const name of names) {
        let value = wrap(name, w[name]);
        try {
            Object.defineProperty(window, name, {
                configurable: true,
                enumerable: true,
                get: () => value,
                set: (v) => {
                    value = wrap(name, v);
                },
            });
        } catch {
            /* non-configurable global; pushes before GTM still show up via the snapshot */
        }
    }
}

interface ConsentClick {
    clicked: boolean;
    banner: boolean;
    cmp?: string;
    label?: string;
    at?: number;
}

/** Finds and clicks the "accept all" or "reject all" button of common consent platforms. Runs in the page. */
function clickConsent(choice: ConsentChoice): ConsentClick {
    type Found = Element | null | undefined;
    const visible = (el: Found): el is HTMLElement =>
        !!el && ((el as HTMLElement).offsetWidth > 0 || (el as HTMLElement).offsetHeight > 0 || el.getClientRects().length > 0);
    const q = (sel: string): Found => document.querySelector(sel);
    const shadow = (host: string, sel: string): Found => q(host)?.shadowRoot?.querySelector(sel);
    // Consent platform, its accept button, its reject button.
    const known: Array<[string, () => Found, () => Found]> = [
        ['OneTrust', () => q('#onetrust-accept-btn-handler'), () => q('#onetrust-reject-all-handler')],
        [
            'Cookiebot',
            () => q('#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll, #CybotCookiebotDialogBodyButtonAccept'),
            () => q('#CybotCookiebotDialogBodyButtonDecline, #CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll'),
        ],
        ['Didomi', () => q('#didomi-notice-agree-button'), () => q('#didomi-notice-disagree-button, .didomi-continue-without-agreeing')],
        [
            'Usercentrics',
            () =>
                shadow('#usercentrics-root', '[data-testid="uc-accept-all-button"]') ??
                shadow('#usercentrics-cmp-ui', '#accept') ??
                q('[data-testid="uc-accept-all-button"]'),
            () =>
                shadow('#usercentrics-root', '[data-testid="uc-deny-all-button"]') ??
                shadow('#usercentrics-cmp-ui', '#deny') ??
                q('[data-testid="uc-deny-all-button"]'),
        ],
        // Its second button can be "More options", so rejecting relies on the button text below.
        ['Quantcast', () => q('.qc-cmp2-summary-buttons button[mode="primary"]'), () => null],
        ['TrustArc', () => q('#truste-consent-button'), () => q('#truste-consent-required')],
        ['CookieYes', () => q('.cky-btn-accept'), () => q('.cky-btn-reject')],
        ['Complianz', () => q('.cmplz-btn.cmplz-accept'), () => q('.cmplz-btn.cmplz-deny')],
        ['iubenda', () => q('.iubenda-cs-accept-btn'), () => q('.iubenda-cs-reject-btn')],
        ['Osano', () => q('.osano-cm-accept-all'), () => q('.osano-cm-denyAll, .osano-cm-deny')],
        ['Termly', () => q('[data-tid="banner-accept"]'), () => q('[data-tid="banner-decline"]')],
        ['Axeptio', () => q('#axeptio_btn_acceptAll'), () => q('#axeptio_btn_dismiss')],
        ['Klaro', () => q('.klaro .cm-btn-accept-all, .klaro .cm-btn-success'), () => q('.klaro .cm-btn-decline')],
        ['Shopify', () => q('#shopify-pc__banner__btn-accept'), () => q('#shopify-pc__banner__btn-decline')],
    ];
    let cmp: string | undefined;
    for (const [name, accept, reject] of known) {
        const acceptButton = accept();
        const rejectButton = reject();
        if (!visible(acceptButton) && !visible(rejectButton)) continue;
        cmp = name;
        const button = choice === 'accept' ? acceptButton : rejectButton;
        if (visible(button)) {
            const at = Date.now();
            button.click();
            return { clicked: true, banner: true, cmp, at };
        }
        break;
    }
    const acceptLabel =
        /^(accept|accept all|accept all cookies|accept cookies|allow all|allow all cookies|allow cookies|agree|i agree|agree and close|ok|okay|got it|alle akzeptieren|tout accepter|aceptar|aceptar todo|accetta tutto)$/i;
    const rejectLabel =
        /^(reject|reject all|reject all cookies|reject cookies|reject non-essential( cookies)?|decline|decline all|decline cookies|deny|deny all|disagree|disagree and close|refuse|refuse all|no,? thanks|(accept|use|allow|only)( only)?( strictly)? (necessary|essential)( cookies)?( only)?|(strictly )?(necessary|essential)( cookies)? only|continue without (accepting|agreeing)|(alle |alles )?ablehnen|nur (notwendige|erforderliche)( cookies)?|tout refuser|continuer sans accepter|rechazar( todo| todas)?|rifiuta( tutto)?|alles weigeren|weigeren)$/i;
    const wanted = choice === 'accept' ? acceptLabel : rejectLabel;
    const containers = document.querySelectorAll(
        '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [id*="gdpr" i], [class*="gdpr" i], [id*="qc-cmp" i], [role="dialog"]',
    );
    let banner = cmp !== undefined;
    for (const container of Array.from(containers)) {
        for (const button of Array.from(container.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"]'))) {
            const text = ((button as HTMLElement).innerText || (button as HTMLInputElement).value || '').trim();
            if (!visible(button)) continue;
            if (wanted.test(text)) {
                const at = Date.now();
                button.click();
                return { clicked: true, banner: true, cmp: cmp ?? 'Unrecognised banner', label: text, at };
            }
            if (acceptLabel.test(text)) banner = true;
        }
    }
    return { clicked: false, banner, cmp };
}

/* ------------------------------------------------------------------ */
/* Guard proxy                                                         */
/* ------------------------------------------------------------------ */

/** A local HTTP/CONNECT proxy that only connects to allowed addresses, on web ports. */
export async function startGuardProxy(
    isAllowed: (ip: string) => boolean,
    allowedPorts = DEFAULT_PORTS,
): Promise<{ port: number; close: () => Promise<void>; blocked: () => number }> {
    let blocked = 0;
    const lookup = guardedLookup(isAllowed);
    const hostAllowed = (host: string) => !net.isIP(host) || isAllowed(host);

    const tunnels = new Set<net.Socket>();
    const server = http.createServer((req, res) => {
        let target: URL;
        try {
            target = new URL(req.url ?? '');
        } catch {
            res.writeHead(400).end();
            return;
        }
        const host = target.hostname.replace(/^\[|\]$/g, '');
        if (!hostAllowed(host) || !allowedPorts.includes(target.port)) {
            blocked++;
            res.writeHead(403).end();
            return;
        }
        const upstream = http.request(
            { host, port: target.port || 80, path: `${target.pathname}${target.search}`, method: req.method, headers: req.headers, lookup },
            (up) => {
                res.writeHead(up.statusCode ?? 502, up.headers);
                up.pipe(res);
            },
        );
        upstream.on('error', (error) => {
            if ((error as { code?: string }).code === 'blocked_address') blocked++;
            if (!res.headersSent) res.writeHead(502);
            res.end();
        });
        req.pipe(upstream);
    });

    server.on('connect', (req, client: net.Socket, head) => {
        tunnels.add(client);
        // Attached before anything can return: an unhandled socket error would stop the whole server.
        client.on('error', () => client.destroy());
        client.on('close', () => tunnels.delete(client));
        const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? '');
        if (!match || !hostAllowed(match[1]) || !allowedPorts.includes(match[2])) {
            blocked++;
            client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
            return;
        }
        const socket = net.connect({ host: match[1], port: Number(match[2]), lookup }, () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length) socket.write(head);
            socket.pipe(client);
            client.pipe(socket);
        });
        client.on('close', () => socket.destroy());
        socket.on('error', (error) => {
            if ((error as { code?: string }).code === 'blocked_address') blocked++;
            client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    return {
        port,
        blocked: () => blocked,
        close: () =>
            new Promise((resolve) => {
                server.closeAllConnections?.();
                // CONNECT tunnels aren't covered by closeAllConnections() and would keep close() waiting.
                for (const socket of tunnels) socket.destroy();
                server.close(() => resolve());
            }),
    };
}

/* ------------------------------------------------------------------ */
/* Browser                                                             */
/* ------------------------------------------------------------------ */

/** Must match the installed @sparticuz/chromium-min (checked by a test). */
export const DEFAULT_CHROMIUM_VERSION = '158.0.1';

const LOCAL_CHROME_PATHS: Partial<Record<NodeJS.Platform, string[]>> = {
    darwin: [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ],
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
    win32: [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
};

/** CHROME_EXECUTABLE_PATH, or an installed Chrome in its usual place. */
export function findLocalChrome(): string | undefined {
    return process.env.CHROME_EXECUTABLE_PATH || LOCAL_CHROME_PATHS[process.platform]?.find((p) => fs.existsSync(p));
}

async function defaultLaunch(extraArgs: string[]): Promise<Browser> {
    const puppeteer = (await import('puppeteer-core')).default;
    const local = findLocalChrome();
    if (local) {
        return puppeteer.launch({ executablePath: local, headless: true, args: extraArgs });
    }
    if (process.platform !== 'linux') {
        throw new Error('Chrome was not found. Install it, or set CHROME_EXECUTABLE_PATH to its location');
    }
    const chromium = (await import('@sparticuz/chromium-min')).default;
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const pack =
        process.env.CHROMIUM_PACK_URL ??
        `https://github.com/Sparticuz/chromium/releases/download/v${DEFAULT_CHROMIUM_VERSION}/chromium-v${DEFAULT_CHROMIUM_VERSION}-pack.${arch}.tar`;
    const args = [...chromium.args.filter((a) => !UNSAFE_CHROMIUM_ARGS.has(a)), ...extraArgs];
    return puppeteer.launch({
        args: await puppeteer.defaultArgs({ args, headless: 'shell' }),
        executablePath: await chromium.executablePath(pack),
        headless: 'shell',
    });
}

async function connectRemote(): Promise<Browser | undefined> {
    const endpoint = process.env.BROWSER_WS_ENDPOINT;
    if (!endpoint) return undefined;
    const puppeteer = (await import('puppeteer-core')).default;
    return puppeteer.connect({ browserWSEndpoint: endpoint });
}

/** Closes the browser, killing it if a stuck page keeps it from closing. Never takes more than ~2 s. */
async function closeBrowser(browser: Browser, remote: boolean, context?: BrowserContext): Promise<void> {
    // A remote browser may be shared, so only this audit's context is closed there.
    const work = remote ? Promise.resolve(context?.close()).then(() => browser.disconnect()) : browser.close();
    const closed = await Promise.race([
        work.then(
            () => true,
            () => false,
        ),
        sleep(2_000).then(() => false),
    ]);
    if (closed) return;
    if (remote) return void browser.disconnect().catch(() => {});
    const child = browser.process();
    if (!child?.pid) return;
    try {
        // Chrome runs as its own process group, so this takes its helper processes too.
        if (process.platform === 'win32') child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
    } catch {
        child.kill('SIGKILL');
    }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Lets the page's script see a normal success, so vendors that send JSON get past the CORS preflight. */
function corsHeaders(req: HTTPRequest): Record<string, string> {
    const origin = req.headers().origin;
    if (!origin) return {};
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': req.headers()['access-control-request-headers'] ?? 'content-type',
    };
}

/* ------------------------------------------------------------------ */
/* Capture                                                             */
/* ------------------------------------------------------------------ */

export async function capturePage(rawUrl: string, options: CaptureOptions = {}): Promise<CaptureResult> {
    const userAgent = options.userAgent ?? 'browser';
    const isAllowed = options.isAddressAllowed ?? isPublicAddress;
    const allowedPorts = options.allowedPorts ?? DEFAULT_PORTS;
    const url = validateTarget(rawUrl, { isAddressAllowed: isAllowed, allowedPorts });
    const budget = options.budgetMs ?? 24_000;
    const started = Date.now();
    const remaining = () => budget - (Date.now() - started);
    const names = [...new Set(['dataLayer', ...(options.dataLayerNames ?? [])])].filter((n) => /^[A-Za-z_$][\w$]*$/.test(n)).slice(0, 6);

    // Phases are assigned at the end from timestamps: events triggered by the consent click can
    // arrive here before the click call returns.
    const pushes: Array<Omit<CapturedPush, 't' | 'phase'> & { at: number }> = [];
    const hits: Array<Omit<CapturedRequest, 't' | 'phase'> & { at: number }> = [];
    let clickAtPage: number | undefined; // page clock, for pushes
    let clickAtNode: number | undefined; // this clock, for requests
    let reloadAtPage: number | undefined;
    let reloadAtNode: number | undefined;
    let landedUrl: string | undefined;
    let cookies: CaptureResult['cookies'];
    const scripts = new Set<string>();
    const errors: string[] = [];
    let navStart = Date.now();

    let browser: Browser | undefined;
    let remote = false;
    let proxy: Awaited<ReturnType<typeof startGuardProxy>> | undefined;
    let page: Page | undefined;
    let context: BrowserContext | undefined;
    let timedOut = false;
    let status: number | undefined;
    let consent: CaptureResult['consent'] = { requested: !!options.consent, clicked: false, choice: options.consent };
    let renderedHtml = '';
    let runtimeIds: string[] = [];
    let finalUrl = url.href;

    let expired = false;

    const run = async () => {
        browser = options.launch ? undefined : await connectRemote();
        remote = !!browser;
        if (!browser) {
            proxy = await startGuardProxy(isAllowed, allowedPorts);
            const args = [
                `--proxy-server=http://127.0.0.1:${proxy.port}`,
                // Without this Chromium sends localhost straight past the proxy.
                '--proxy-bypass-list=<-loopback>',
                '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
                '--webrtc-ip-handling-policy=disable_non_proxied_udp',
            ];
            browser = await (options.launch ?? defaultLaunch)(args);
        }
        // The deadline passed while the browser was starting; nobody else will close it.
        if (expired) return closeBrowser(browser, remote);

        // A page of its own context can't save files to this machine.
        context = await browser.createBrowserContext({ downloadBehavior: { policy: 'deny' } });
        page = await context.newPage();
        // Requests from pop-ups aren't intercepted, and the audit only covers this page.
        page.on('popup', (popup) => void popup?.close().catch(() => {}));
        await page.setUserAgent(USER_AGENTS[userAgent]);
        await page.setViewport(
            userAgent === 'googlebot'
                ? { width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }
                : { width: 1366, height: 900, deviceScaleFactor: 1 },
        );
        await page.exposeFunction(RECORD_BINDING, (payload: { name?: unknown; kind?: unknown; data?: unknown; at?: unknown }) => {
            if (pushes.length >= MAX_PUSHES) return;
            const kind = payload.kind === 'gtag' || payload.kind === 'initial' ? payload.kind : 'push';
            const at = typeof payload.at === 'number' ? payload.at : Date.now();
            pushes.push({ at, name: String(payload.name ?? 'dataLayer'), kind, data: payload.data });
        });
        await page.evaluateOnNewDocument(inPage(pageHook, names, RECORD_BINDING));

        await page.setRequestInterception(true);
        page.on('request', (req: HTTPRequest) => {
            void handleRequest(req).catch(() => {
                if (!req.isInterceptResolutionHandled()) void req.abort('failed').catch(() => {});
            });
        });
        const handleRequest = async (req: HTTPRequest) => {
            if (req.isInterceptResolutionHandled()) return;
            const reqUrl = req.url();
            if (/^(data|blob):/i.test(reqUrl)) return req.continue();
            if (!/^https?:/i.test(reqUrl)) return req.abort('blockedbyclient');
            // The scanned page itself is never a hit, whatever its URL looks like.
            const isPage = req.isNavigationRequest() && req.frame() === page!.mainFrame();
            // Beacons only ever report activity, so ones from unknown vendors are held back too, but not listed.
            const isHit = !isPage && isTrackingHit(reqUrl);
            if (isHit || req.resourceType() === 'ping') {
                if (isHit && req.method() !== 'OPTIONS' && hits.length < MAX_HITS) {
                    let body = req.postData();
                    if (body === undefined && req.hasPostData()) body = await req.fetchPostData().catch(() => undefined);
                    hits.push({ at: Date.now(), url: reqUrl, method: req.method(), type: req.resourceType(), body: body?.slice(0, MAX_BODY) });
                }
                return req.respond({ status: 204, headers: corsHeaders(req), body: '' });
            }
            const type = req.resourceType();
            if (type === 'script' && scripts.size < 300) scripts.add(reqUrl);
            // Images, media and fonts don't affect tracking or markup; skipping them saves seconds.
            if (type === 'image' || type === 'media' || type === 'font') return req.abort('blockedbyclient');
            return req.continue();
        };

        navStart = Date.now();
        try {
            const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: Math.max(3_000, Math.min(15_000, remaining() - 6_000)) });
            status = response?.status();
            landedUrl = response?.url();
        } catch (error) {
            timedOut = true;
            errors.push(`Navigation: ${(error as Error).message}`);
        }

        const settle = async (max: number) => {
            await page!.waitForNetworkIdle({ idleTime: 700, timeout: Math.max(500, Math.min(max, remaining() - 4_000)) }).catch(() => {});
        };
        await settle(6_000);

        // Scrolling triggers scroll-depth triggers and lazy-loaded content.
        await page
            .evaluate(
                inPage(async () => {
                    const h = document.documentElement.scrollHeight;
                    window.scrollTo(0, h * 0.5);
                    await new Promise((r) => setTimeout(r, 300));
                    window.scrollTo(0, h);
                    await new Promise((r) => setTimeout(r, 300));
                }),
            )
            .catch(() => {});
        await settle(1_500);

        const snapshot = async () => {
            renderedHtml = await page!.content().catch(() => renderedHtml);
            runtimeIds = (await page!
                .evaluate(
                    inPage(() =>
                        Object.keys((window as unknown as { google_tag_manager?: object }).google_tag_manager ?? {}).filter((k) =>
                            /^(GTM|G|GT|AW|DC)-/.test(k),
                        ),
                    ),
                )
                .catch(() => runtimeIds)) as string[];
        };
        await snapshot();
        const readCookies = async (): Promise<CapturedCookie[]> =>
            (await context!.cookies().catch(() => [])).slice(0, 200).map(({ name, domain, value }) => ({ name, domain, value: value.slice(0, 200) }));
        cookies = { before: await readCookies() };

        const choice = options.consent;
        if (choice && remaining() > 3_000) {
            const deadline = Date.now() + Math.min(3_000, remaining() - 2_500);
            do {
                const before = Date.now();
                const { at, ...clicked } = (await page.evaluate(inPage(clickConsent, choice)).catch(() => ({ clicked: false, banner: false }))) as ConsentClick;
                consent = { requested: true, choice, ...clicked };
                if (consent.clicked) {
                    clickAtPage = at;
                    clickAtNode = before;
                    break;
                }
                await sleep(500);
            } while (Date.now() < deadline);
            if (consent.clicked) {
                await sleep(300);
                await settle(4_000);
                const ids = runtimeIds;
                await snapshot();
                runtimeIds = [...new Set([...ids, ...runtimeIds])];
                cookies = { ...cookies, after: await readCookies() };
                // Tags that fire on page load only show whether they respect the choice on the next page view.
                if (options.reload && remaining() > 7_000) {
                    reloadAtPage = (await page.evaluate('Date.now()').catch(() => Date.now())) as number;
                    reloadAtNode = Date.now();
                    await page.reload({ waitUntil: 'domcontentloaded', timeout: Math.max(2_000, remaining() - 3_000) }).catch((error: Error) => {
                        errors.push(`Loading the page again: ${error.message}`);
                    });
                    await settle(5_000);
                    cookies = { ...cookies, after: await readCookies() };
                }
            }
        }
        if (remaining() <= 0) timedOut = true;
    };

    // Calls into the page can hang when its own scripts never yield, so the budget is enforced from
    // outside: at the deadline, whatever was captured so far is returned and the browser is closed.
    let deadline: NodeJS.Timeout | undefined;
    let onCancel: (() => void) | undefined;
    try {
        await Promise.race([
            run(),
            new Promise<void>((resolve) => {
                deadline = setTimeout(() => {
                    expired = true;
                    timedOut = true;
                    resolve();
                }, budget);
            }),
            new Promise<void>((resolve) => {
                onCancel = () => {
                    expired = true;
                    resolve();
                };
                if (options.signal?.aborted) onCancel();
                options.signal?.addEventListener('abort', onCancel, { once: true });
            }),
        ]);
    } finally {
        clearTimeout(deadline);
        if (onCancel) options.signal?.removeEventListener('abort', onCancel);
        const [openPage, openBrowser] = [page as Page | undefined, browser as Browser | undefined];
        const current = openPage?.url() ?? '';
        if (/^https?:/.test(current)) finalUrl = current;
        if (openBrowser) await closeBrowser(openBrowser, remote, context);
        await proxy?.close();
    }
    if (options.signal?.aborted) throw new ProxyError('cancelled', 'The scan was cancelled.', 499);
    if (expired && !page) throw new ProxyError('timeout', "The browser didn't start in time. Try again.", 504);

    const phaseOf = (at: number, clickAt: number | undefined, reloadAt: number | undefined): CapturePhase => {
        if (!options.consent) return 'load';
        if (reloadAt !== undefined && at >= reloadAt) return 'next-page';
        return clickAt !== undefined && at >= clickAt ? 'after-consent' : 'before-consent';
    };
    const htmlTruncated = renderedHtml.length > MAX_HTML;
    return {
        requestedUrl: rawUrl,
        landedUrl,
        finalUrl,
        status,
        fetchedAs: userAgent,
        elapsedMs: Date.now() - started,
        pushes: pushes.map(({ at, ...p }) => ({ ...p, t: at - navStart, phase: phaseOf(at, clickAtPage, reloadAtPage) })),
        hits: hits.map(({ at, ...h }) => ({ ...h, t: at - navStart, phase: phaseOf(at, clickAtNode, reloadAtNode) })),
        scripts: [...scripts],
        consent,
        cookies,
        runtimeIds,
        renderedHtml: htmlTruncated ? renderedHtml.slice(0, MAX_HTML) : renderedHtml,
        htmlTruncated,
        blockedRequests: proxy?.blocked() ?? 0,
        timedOut,
        errors,
    };
}

/* ------------------------------------------------------------------ */
/* HTTP handler                                                        */
/* ------------------------------------------------------------------ */

function json(body: unknown, status: number): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
}

const errorResponse = (code: ApiErrorCode, message: string, status: number) =>
    json({ ok: false, error: { code, message }, message } satisfies ApiErrorBody, status);

/** GET ?url=<target>&ua=browser|googlebot&consent=accept|reject&reload=1&names=dataLayer,dl2 → CaptureResult JSON. */
export async function handleCaptureRequest(req: Request, opts: Partial<CaptureOptions> = {}): Promise<Response> {
    if (req.method !== 'GET') return errorResponse('method_not_allowed', 'Use GET.', 405);
    const site = req.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') {
        return errorResponse('forbidden', 'Cross-site requests are not allowed.', 403);
    }
    const params = new URL(req.url).searchParams;
    const target = params.get('url');
    if (!target) return errorResponse('invalid_url', 'Add a ?url= parameter.', 400);
    const consent = params.get('consent');

    try {
        const result = await capturePage(target, {
            ...opts,
            userAgent: params.get('ua') === 'googlebot' ? 'googlebot' : 'browser',
            signal: req.signal,
            consent: consent === 'accept' || consent === 'reject' ? consent : undefined,
            reload: params.get('reload') === '1',
            dataLayerNames: (params.get('names') ?? '').split(',').filter(Boolean),
        });
        return json(result, 200);
    } catch (error) {
        if (error instanceof ProxyError) return errorResponse(error.code, error.message, error.httpStatus);
        return errorResponse('capture_failed', `The browser capture failed: ${(error as Error).message}`, 502);
    }
}
