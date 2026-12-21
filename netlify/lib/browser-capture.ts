/**
 * Runs a page in headless Chromium and records what happens at runtime:
 * every dataLayer push (with timing), every tracking request the tags try to send,
 * an optional click on the consent banner, and the rendered DOM.
 *
 * Tracking requests are answered locally with 204 and never reach Google, Meta and co.,
 * so scans don't pollute the scanned site's analytics or ad data.
 *
 * Security: when Chromium is launched here, all its traffic goes through a local proxy that
 * resolves every hostname and refuses private, loopback and reserved addresses at connect time
 * (covering redirects, subresources, fetch/XHR and WebSockets). WebRTC is limited to proxied
 * traffic. With BROWSER_WS_ENDPOINT, the remote browser service provides the isolation instead.
 */
import http from 'node:http';
import net from 'node:net';
import type { Browser, HTTPRequest, Page } from 'puppeteer-core';
import {
    guardedLookup,
    isPublicAddress,
    ProxyError,
    type ProxyErrorCode,
    USER_AGENTS,
    type UserAgentChoice,
    validateTarget,
} from './page-proxy';

/* ------------------------------------------------------------------ */
/* Types (mirrored in the browser bundle's runtime-capture.ts)         */
/* ------------------------------------------------------------------ */

export type CapturePhase = 'load' | 'before-consent' | 'after-consent';

export interface CapturedPush {
    /** Milliseconds since navigation started. */
    t: number;
    phase: CapturePhase;
    /** The dataLayer variable name. */
    name: string;
    /** gtag() calls arrive as Arguments objects. */
    kind: 'push' | 'gtag' | 'initial';
    data: unknown;
}

export interface CapturedRequest {
    t: number;
    phase: CapturePhase;
    url: string;
    method: string;
    type: string;
    body?: string;
}

export interface CaptureResult {
    requestedUrl: string;
    finalUrl: string;
    status?: number;
    fetchedAs: UserAgentChoice;
    elapsedMs: number;
    pushes: CapturedPush[];
    hits: CapturedRequest[];
    /** Script URLs the page loaded (for vendor and consent platform detection). */
    scripts: string[];
    consent: { requested: boolean; clicked: boolean; cmp?: string; label?: string };
    /** IDs registered in window.google_tag_manager (containers and Google tags actually loaded). */
    runtimeIds: string[];
    renderedHtml: string;
    htmlTruncated: boolean;
    blockedRequests: number;
    timedOut: boolean;
    errors: string[];
}

export interface CaptureOptions {
    userAgent?: UserAgentChoice;
    acceptConsent?: boolean;
    /** dataLayer variable names to hook (from the static scan); "dataLayer" is always included. */
    dataLayerNames?: string[];
    /** Total time budget. Keep it under the function's own limit (30 s by default on Netlify). */
    budgetMs?: number;
    /** Tests can relax the address policy (production uses isPublicAddress). */
    isAddressAllowed?: (ip: string) => boolean;
    allowedPorts?: string[];
    /** Override how the browser is obtained (tests, local development). */
    launch?: (extraArgs: string[]) => Promise<Browser>;
}

const MAX_PUSHES = 500;
const MAX_HITS = 300;
const MAX_BODY = 8_000;
const MAX_HTML = 2_500_000;
const RECORD_BINDING = '__dleRecord';

/** Requests that are tag hits: recorded and answered locally instead of being sent. */
export const HIT_PATTERNS: RegExp[] = [
    /\/g\/collect(\?|$)/, // GA4, including server-side tagging on first-party domains
    /^https?:\/\/([a-z0-9-]+\.)*google-analytics\.com\/([rj]\/)?collect/,
    /^https?:\/\/([a-z0-9-]+\.)*analytics\.google\.com\/g\/collect/,
    /^https?:\/\/(www\.)?facebook\.com\/tr/,
    /^https?:\/\/([a-z0-9-]+\.)*doubleclick\.net\/(pagead|activity|ddm|g\/collect)/,
    /^https?:\/\/(www\.)?googleadservices\.com\/pagead\//,
    /^https?:\/\/www\.google\.[a-z.]+\/(pagead|ads\/ga-audiences|ccm\/collect)/,
    /^https?:\/\/analytics\.tiktok\.com\/api\//,
    /^https?:\/\/px\.ads\.linkedin\.com\//,
    /^https?:\/\/bat\.bing\.com\/action/,
    /^https?:\/\/ct\.pinterest\.com\//,
    /^https?:\/\/tr\.snapchat\.com\//,
    /^https?:\/\/([a-z0-9-]+\.)*clarity\.ms\/collect/,
];

export const isTrackingHit = (url: string) => HIT_PATTERNS.some((re) => re.test(url));

const UNSAFE_CHROMIUM_ARGS = new Set(['--disable-web-security', '--allow-running-insecure-content', '--disable-site-isolation-trials']);

/* ------------------------------------------------------------------ */
/* In-page hook (serialised and injected before any page script runs)  */
/* ------------------------------------------------------------------ */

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

/** Finds and clicks the "accept all" button of common consent platforms. Runs in the page. */
function clickConsent(): { clicked: boolean; cmp?: string; label?: string; at?: number } {
    const visible = (el: Element | null | undefined): el is HTMLElement =>
        !!el && ((el as HTMLElement).offsetWidth > 0 || (el as HTMLElement).offsetHeight > 0 || el.getClientRects().length > 0);
    const q = (sel: string) => document.querySelector(sel);
    const known: Array<[string, () => Element | null | undefined]> = [
        ['OneTrust', () => q('#onetrust-accept-btn-handler')],
        ['Cookiebot', () => q('#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll, #CybotCookiebotDialogBodyButtonAccept')],
        ['Didomi', () => q('#didomi-notice-agree-button')],
        ['Usercentrics', () => q('#usercentrics-root')?.shadowRoot?.querySelector('[data-testid="uc-accept-all-button"]') ?? q('[data-testid="uc-accept-all-button"]')],
        ['Quantcast', () => q('.qc-cmp2-summary-buttons button[mode="primary"]')],
        ['TrustArc', () => q('#truste-consent-button')],
        ['CookieYes', () => q('.cky-btn-accept')],
        ['Complianz', () => q('.cmplz-btn.cmplz-accept')],
        ['iubenda', () => q('.iubenda-cs-accept-btn')],
        ['Osano', () => q('.osano-cm-accept-all')],
        ['Termly', () => q('[data-tid="banner-accept"]')],
        ['Axeptio', () => q('#axeptio_btn_acceptAll')],
        ['Klaro', () => q('.klaro .cm-btn-accept-all, .klaro .cm-btn-success')],
        ['Shopify', () => q('#shopify-pc__banner__btn-accept')],
    ];
    for (const [cmp, find] of known) {
        const el = find();
        if (visible(el)) {
            const at = Date.now();
            el.click();
            return { clicked: true, cmp, at };
        }
    }
    const label = /^(accept|accept all|accept all cookies|accept cookies|allow all|allow all cookies|allow cookies|agree|i agree|agree and close|ok|okay|got it|alle akzeptieren|tout accepter|aceptar|aceptar todo|accetta tutto)$/i;
    const containers = document.querySelectorAll(
        '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [id*="gdpr" i], [class*="gdpr" i], [role="dialog"]'
    );
    for (const container of Array.from(containers)) {
        for (const button of Array.from(container.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"]'))) {
            const text = ((button as HTMLElement).innerText || (button as HTMLInputElement).value || '').trim();
            if (label.test(text) && visible(button)) {
                const at = Date.now();
                button.click();
                return { clicked: true, cmp: 'Unrecognised banner', label: text, at };
            }
        }
    }
    return { clicked: false };
}

/* ------------------------------------------------------------------ */
/* Guard proxy                                                         */
/* ------------------------------------------------------------------ */

/** A local HTTP/CONNECT proxy that only connects to allowed addresses. */
export async function startGuardProxy(isAllowed: (ip: string) => boolean): Promise<{ port: number; close: () => Promise<void>; blocked: () => number }> {
    let blocked = 0;
    const lookup = guardedLookup(isAllowed);
    const hostAllowed = (host: string) => !net.isIP(host) || isAllowed(host);

    const server = http.createServer((req, res) => {
        let target: URL;
        try {
            target = new URL(req.url ?? '');
        } catch {
            res.writeHead(400).end();
            return;
        }
        const host = target.hostname.replace(/^\[|\]$/g, '');
        if (!hostAllowed(host)) {
            blocked++;
            res.writeHead(403).end();
            return;
        }
        const upstream = http.request(
            { host, port: target.port || 80, path: `${target.pathname}${target.search}`, method: req.method, headers: req.headers, lookup },
            (up) => {
                res.writeHead(up.statusCode ?? 502, up.headers);
                up.pipe(res);
            }
        );
        upstream.on('error', (error) => {
            if ((error as { code?: string }).code === 'blocked_address') blocked++;
            if (!res.headersSent) res.writeHead(502);
            res.end();
        });
        req.pipe(upstream);
    });

    server.on('connect', (req, client: net.Socket, head) => {
        const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? '');
        if (!match || !hostAllowed(match[1])) {
            blocked++;
            client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
            return;
        }
        const upstream = net.connect({ host: match[1], port: Number(match[2]), lookup }, () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length) upstream.write(head);
            upstream.pipe(client);
            client.pipe(upstream);
        });
        upstream.on('error', (error) => {
            if ((error as { code?: string }).code === 'blocked_address') blocked++;
            client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        });
        client.on('error', () => upstream.destroy());
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    return {
        port,
        blocked: () => blocked,
        close: () =>
            new Promise((resolve) => {
                server.closeAllConnections?.();
                server.close(() => resolve());
            }),
    };
}

/* ------------------------------------------------------------------ */
/* Browser                                                             */
/* ------------------------------------------------------------------ */

const DEFAULT_CHROMIUM_VERSION = '153.0.0';

async function defaultLaunch(extraArgs: string[]): Promise<Browser> {
    const puppeteer = (await import('puppeteer-core')).default;
    const local = process.env.CHROME_EXECUTABLE_PATH;
    if (local) {
        return puppeteer.launch({ executablePath: local, headless: true, args: extraArgs });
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/* ------------------------------------------------------------------ */
/* Capture                                                             */
/* ------------------------------------------------------------------ */

export async function capturePage(rawUrl: string, options: CaptureOptions = {}): Promise<CaptureResult> {
    const userAgent = options.userAgent ?? 'browser';
    const isAllowed = options.isAddressAllowed ?? isPublicAddress;
    const url = validateTarget(rawUrl, { isAddressAllowed: isAllowed, allowedPorts: options.allowedPorts ?? ['', '80', '443'] });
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
    const scripts = new Set<string>();
    const errors: string[] = [];
    let navStart = Date.now();

    let browser: Browser | undefined;
    let remote = false;
    let proxy: Awaited<ReturnType<typeof startGuardProxy>> | undefined;
    let page: Page | undefined;
    let timedOut = false;
    let status: number | undefined;
    let consent: CaptureResult['consent'] = { requested: !!options.acceptConsent, clicked: false };
    let renderedHtml = '';
    let runtimeIds: string[] = [];
    let finalUrl = url.href;

    try {
        browser = options.launch ? undefined : await connectRemote();
        remote = !!browser;
        if (!browser) {
            proxy = await startGuardProxy(isAllowed);
            const args = [
                `--proxy-server=http://127.0.0.1:${proxy.port}`,
                // Without this Chromium sends localhost straight past the proxy.
                '--proxy-bypass-list=<-loopback>',
                '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
                '--webrtc-ip-handling-policy=disable_non_proxied_udp',
            ];
            browser = await (options.launch ?? defaultLaunch)(args);
        }

        page = await browser.newPage();
        await page.setUserAgent(USER_AGENTS[userAgent]);
        await page.setViewport(
            userAgent === 'googlebot'
                ? { width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }
                : { width: 1366, height: 900, deviceScaleFactor: 1 }
        );
        await page.exposeFunction(RECORD_BINDING, (payload: { name?: unknown; kind?: unknown; data?: unknown; at?: unknown }) => {
            if (pushes.length >= MAX_PUSHES) return;
            const kind = payload.kind === 'gtag' || payload.kind === 'initial' ? payload.kind : 'push';
            const at = typeof payload.at === 'number' ? payload.at : Date.now();
            pushes.push({ at, name: String(payload.name ?? 'dataLayer'), kind, data: payload.data });
        });
        await page.evaluateOnNewDocument(pageHook, names, RECORD_BINDING);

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
            if (isTrackingHit(reqUrl)) {
                if (hits.length < MAX_HITS) {
                    let body = req.postData();
                    if (body === undefined && req.hasPostData()) body = await req.fetchPostData().catch(() => undefined);
                    hits.push({ at: Date.now(), url: reqUrl, method: req.method(), type: req.resourceType(), body: body?.slice(0, MAX_BODY) });
                }
                return req.respond({ status: 204, body: '' });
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
            .evaluate(async () => {
                const h = document.documentElement.scrollHeight;
                window.scrollTo(0, h * 0.5);
                await new Promise((r) => setTimeout(r, 300));
                window.scrollTo(0, h);
                await new Promise((r) => setTimeout(r, 300));
            })
            .catch(() => {});
        await settle(1_500);

        const snapshot = async () => {
            renderedHtml = await page!.content().catch(() => renderedHtml);
            runtimeIds = await page!
                .evaluate(() => Object.keys((window as unknown as { google_tag_manager?: object }).google_tag_manager ?? {}).filter((k) => /^(GTM|G|GT|AW|DC)-/.test(k)))
                .catch(() => runtimeIds);
        };
        await snapshot();

        if (options.acceptConsent && remaining() > 3_000) {
            const deadline = Date.now() + Math.min(3_000, remaining() - 2_500);
            do {
                const before = Date.now();
                const { at, ...clicked } = await page.evaluate(clickConsent).catch(() => ({ clicked: false, at: undefined }));
                consent = { requested: true, ...clicked };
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
            }
        }
        if (remaining() <= 0) timedOut = true;
    } finally {
        if (page) {
            const current = page.url();
            if (/^https?:/.test(current)) finalUrl = current;
            await page.close().catch(() => {});
        }
        if (browser) await (remote ? browser.disconnect() : browser.close()).catch(() => {});
        await proxy?.close();
    }

    const phaseOf = (at: number, clickAt: number | undefined): CapturePhase =>
        !options.acceptConsent ? 'load' : clickAt !== undefined && at >= clickAt ? 'after-consent' : 'before-consent';
    const htmlTruncated = renderedHtml.length > MAX_HTML;
    return {
        requestedUrl: rawUrl,
        finalUrl,
        status,
        fetchedAs: userAgent,
        elapsedMs: Date.now() - started,
        pushes: pushes.map(({ at, ...p }) => ({ ...p, t: at - navStart, phase: phaseOf(at, clickAtPage) })),
        hits: hits.map(({ at, ...h }) => ({ ...h, t: at - navStart, phase: phaseOf(at, clickAtNode) })),
        scripts: [...scripts],
        consent,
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

const errorResponse = (code: ProxyErrorCode | 'capture_failed', message: string, status: number) => json({ error: { code, message } }, status);

/** GET ?url=<target>&ua=browser|googlebot&consent=1&names=dataLayer,dl2 → CaptureResult JSON. */
export async function handleCaptureRequest(req: Request, opts: Partial<CaptureOptions> = {}): Promise<Response> {
    if (req.method !== 'GET') return errorResponse('method_not_allowed', 'Use GET.', 405);
    const site = req.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') {
        return errorResponse('forbidden', 'Cross-site requests are not allowed.', 403);
    }
    const params = new URL(req.url).searchParams;
    const target = params.get('url');
    if (!target) return errorResponse('invalid_url', 'Add a ?url= parameter.', 400);

    try {
        const result = await capturePage(target, {
            ...opts,
            userAgent: params.get('ua') === 'googlebot' ? 'googlebot' : 'browser',
            acceptConsent: params.get('consent') === '1',
            dataLayerNames: (params.get('names') ?? '').split(',').filter(Boolean),
        });
        return json(result, 200);
    } catch (error) {
        if (error instanceof ProxyError) return errorResponse(error.code, error.message, error.httpStatus);
        return errorResponse('capture_failed', `The browser capture failed: ${(error as Error).message}`, 502);
    }
}
