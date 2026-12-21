/**
 * Scan orchestration. Everything here reads the page; nothing from the scanned site is executed.
 *
 *  scanUrl()      fetch (with fallbacks) → analyse → decode GTM containers → cross-checks
 *  scanHtml()     the same for HTML the user pasted or uploaded
 *  analyzeHtml()  pure analysis of an HTML string
 */
import type {
    BlockInfo,
    RuntimeResult,
    FetchInfo,
    GtmContainerSummary,
    Issue,
    LogLevel,
    Method,
    PastedUrlSource,
    ScanResult,
    SchemaResult,
    TagId,
    TrackingResult,
    UserAgentChoice,
} from './types';
import { detectBlockPage, documentBaseUrl, isAbortError, LineIndex, normalizeNewlines } from './html-utils';
import { extractSchema, plural } from './schema-extraction';
import { extractTracking } from './tracking-extraction';
import { decodeGtmContainer, emptyContainer } from './gtm-container';
import { loadAcorn } from './js-literal';
import { type Fetcher, fetchWithFallback } from './fetchers';
import { validateSchema } from './schema-validation';
import { validateAgainstContainers, validateTracking } from './tracking-validation';
import { analyzeRuntime, fetchBrowserCapture, fromBrowserCapture } from './runtime-capture';

export { normalizeUrl } from './html-utils';
export { extractSchema, parseJsonLenient } from './schema-extraction';
export { extractTracking } from './tracking-extraction';
export { decodeGtmContainer } from './gtm-container';

export interface ScanOptions {
    /** Tried in order for the page. */
    fetchers: Fetcher[];
    /** Tried in order for gtm.js. Defaults to `fetchers`. */
    containerFetchers?: Fetcher[];
    userAgent?: UserAgentChoice;
    signal?: AbortSignal;
    /** Per request. */
    timeoutMs?: number;
    /** Containers to decode at most, so a page with many GTM IDs can't fan out into dozens of requests. */
    maxContainers?: number;
    onProgress?: (text: string) => void;
    onLog?: (message: string, level: LogLevel) => void;
}

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;

/** Analyses an HTML string. Pure apart from lazily loading the JS parser. */
export async function analyzeHtml(rawHtml: string, pageUrl: string): Promise<{ schema: SchemaResult; tracking: TrackingResult }> {
    const html = normalizeNewlines(rawHtml);
    // DOMParser documents are inert: scripts don't run and resources don't load.
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const base = documentBaseUrl(doc, pageUrl);
    const lines = new LineIndex(html);
    const schema = extractSchema(doc, base, lines);
    const tracking = await extractTracking(doc, base, lines);

    // Validation runs on what was extracted and annotates items/entries in place.
    schema.issues.push(...validateSchema(schema.items));
    const trackingChecks = validateTracking(tracking, pageUrl);
    tracking.issues.push(...trackingChecks.issues);
    tracking.methods.push(trackingChecks.method);
    return { schema, tracking };
}

/* ------------------------------------------------------------------ */
/* URL scans                                                           */
/* ------------------------------------------------------------------ */

export async function scanUrl(url: string, options: ScanOptions): Promise<ScanResult> {
    const { signal, timeoutMs = 25_000, userAgent = 'browser' } = options;
    const progress = options.onProgress ?? (() => {});
    const log = options.onLog ?? (() => {});
    const fetchIssues: Issue[] = [];

    progress('Fetching the page');
    log(`Fetching ${url}${userAgent === 'googlebot' ? ' as Googlebot' : ''}`, 'info');
    const page = await fetchWithFallback(url, options.fetchers, {
        signal,
        timeoutMs,
        userAgent,
        onLog: log,
        retryIf: (p) => {
            const block = detectBlockPage(p.text, p.status);
            return block ? `got a ${block.vendor === 'Unknown' ? 'refusal' : `${block.vendor} challenge`} (HTTP ${p.status})` : undefined;
        },
    });

    const finalUrl = page.finalUrl ?? url;
    const bytes = new Blob([page.text]).size;
    log(`Received ${formatBytes(bytes)} via ${page.via} (HTTP ${page.status})`, page.ok ? 'info' : 'warning');

    const fetch: FetchInfo = {
        via: page.via,
        viaPublic: page.viaPublic,
        finalUrl,
        redirects: page.redirects,
        fetchedAs: page.fetchedAs,
        truncated: page.truncated,
        failedAttempts: page.failedAttempts,
    };

    const blocked = detectBlockPage(page.text, page.status);
    if (blocked) {
        const message = page.failedAttempts.length ? `${blocked.message} Every fetch method was blocked.` : blocked.message;
        log(message, 'error');
        fetchIssues.push({ severity: 'error', area: 'fetch', message: `${message} Use Paste HTML with the page source from your own browser instead.` });
    } else if (!page.ok) {
        fetchIssues.push({
            severity: 'warning',
            area: 'fetch',
            message: `The page returned HTTP ${page.status}, so this may be an error page rather than the real content.`,
        });
    }
    if (page.truncated) {
        fetchIssues.push({ severity: 'warning', area: 'fetch', message: 'The page was too large and was cut off, so markup near the end may be missing.' });
    }
    if (page.redirects.length) {
        const chain = [...page.redirects.map((r) => `${r.url} (${r.status})`), finalUrl].join(' → ');
        fetchIssues.push({
            severity: page.redirects.length >= 3 ? 'warning' : 'info',
            area: 'fetch',
            message: `${page.redirects.length >= 3 ? 'Long redirect chain' : 'Redirected'}: ${chain}${
                page.redirects.length >= 3 ? '. Each hop slows users and crawlers; link straight to the final URL.' : ''
            }`,
        });
    } else if (page.finalUrl && page.finalUrl !== url) {
        fetchIssues.push({ severity: 'info', area: 'fetch', message: `Redirected to ${page.finalUrl}.` });
    }
    if (userAgent === 'googlebot' && page.fetchedAs !== 'googlebot') {
        fetchIssues.push({
            severity: 'info',
            area: 'fetch',
            message: `The page was fetched by ${page.via}, which can't send the Googlebot user agent, so this shows what a normal visitor gets.`,
        });
    }
    if (page.viaPublic) {
        fetchIssues.push({
            severity: 'info',
            area: 'fetch',
            message: page.failedAttempts.length
                ? `Fetched through ${page.via} after: ${page.failedAttempts.join('; ')}.`
                : `Fetched through ${page.via}, so a third party saw this URL. Deploy the proxy function to keep scans private.`,
        });
    }
    if (!page.text.trim()) throw new Error(`The page came back empty (HTTP ${page.status}).`);

    return completeScan(page.text, {
        source: 'url',
        url,
        baseUrl: finalUrl,
        fetch,
        httpStatus: page.status,
        blocked,
        fetchIssues,
        options,
    });
}

/* ------------------------------------------------------------------ */
/* Pasted HTML                                                         */
/* ------------------------------------------------------------------ */

/** Reads <link rel="canonical"> or og:url so relative links in pasted HTML can be resolved. */
export function inferPageUrl(html: string): { url: string; source: PastedUrlSource } {
    const head = html.slice(0, 300_000);
    const attr = (tag: string | undefined, name: string) =>
        tag ? new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag)?.[1] : undefined;
    const absolute = (value: string | undefined) => (value && /^https?:\/\//i.test(value.trim()) ? value.trim() : undefined);

    const canonical = absolute(attr(/<link\b[^>]*\brel\s*=\s*["']?canonical\b[^>]*>/i.exec(head)?.[0], 'href'));
    if (canonical) return { url: canonical, source: 'canonical' };
    const og = absolute(attr(/<meta\b[^>]*\bproperty\s*=\s*["']og:url["'][^>]*>/i.exec(head)?.[0], 'content'));
    if (og) return { url: og, source: 'og:url' };
    return { url: '', source: 'none' };
}

/** Checks pasted text before scanning. Returns an error message, or undefined if it looks like HTML. */
export function validatePastedHtml(text: string): string | undefined {
    const trimmed = text.trim();
    if (!trimmed) return 'Paste the page source, or load a saved .html file.';
    if (/^https?:\/\/\S+$/i.test(trimmed)) return 'That looks like a URL. Switch to Scan URL to fetch it.';
    if (!/<[a-z!][\s\S]*>/i.test(trimmed)) return "That doesn't look like HTML. Paste the page source (View Source, select all, copy).";
    return undefined;
}

export async function scanHtml(html: string, options: ScanOptions & { pageUrl?: string; sourceLabel?: string }): Promise<ScanResult> {
    const inferred = options.pageUrl ? { url: options.pageUrl, source: 'given' as PastedUrlSource } : inferPageUrl(html);
    const log = options.onLog ?? (() => {});
    log(`Analysing ${formatBytes(new Blob([html]).size)} of ${options.sourceLabel ?? 'pasted HTML'}`, 'info');

    const fetchIssues: Issue[] = [];
    if (inferred.source === 'canonical' || inferred.source === 'og:url') {
        log(`Using ${inferred.url} (from ${inferred.source}) to resolve relative links`, 'info');
    } else if (inferred.source === 'none') {
        fetchIssues.push({
            severity: 'info',
            area: 'fetch',
            message: 'No page URL was given or found in the HTML, so relative links are shown as they appear in the source.',
        });
    }
    const blocked = detectBlockPage(html);
    if (blocked) {
        fetchIssues.push({ severity: 'error', area: 'fetch', message: `The pasted HTML is a ${blocked.vendor} challenge page, not the site.` });
    }

    return completeScan(html, {
        source: 'paste',
        url: inferred.url,
        baseUrl: inferred.url,
        paste: { urlSource: inferred.source },
        blocked,
        fetchIssues,
        options,
    });
}

/* ------------------------------------------------------------------ */
/* Shared second half                                                  */
/* ------------------------------------------------------------------ */

interface CompleteContext {
    source: 'url' | 'paste';
    url: string;
    baseUrl: string;
    fetch?: FetchInfo;
    paste?: { urlSource: PastedUrlSource };
    httpStatus?: number;
    blocked?: BlockInfo;
    fetchIssues: Issue[];
    options: ScanOptions;
}

async function completeScan(html: string, ctx: CompleteContext): Promise<ScanResult> {
    const { options } = ctx;
    const { signal, timeoutMs = 25_000, maxContainers = 5 } = options;
    const progress = options.onProgress ?? (() => {});
    const log = options.onLog ?? (() => {});
    const fetchIssues = [...ctx.fetchIssues];

    /* Analyse */
    progress('Reading structured data and tracking code');
    const { schema, tracking } = await analyzeHtml(html, ctx.baseUrl);
    log(
        schema.items.length
            ? `Found ${plural(schema.items.length, 'structured data entity', 'structured data entities')}`
            : 'No structured data in the HTML',
        schema.items.length ? 'success' : 'info'
    );
    if (tracking.ids.length) log(`Found tag IDs: ${tracking.ids.map((t) => t.id).join(', ')}`, 'success');
    if (tracking.entries.length) log(`Found ${plural(tracking.entries.length, 'dataLayer/gtag call')} in the HTML`, 'success');

    /* Decode GTM containers */
    const ids = new Map<string, TagId>(tracking.ids.map((t) => [t.id, { ...t, foundIn: [...t.foundIn] }]));
    const containerIds = [
        ...new Set([
            ...tracking.snippets.map((s) => s.containerId),
            ...tracking.ids.filter((t) => t.platform === 'Google Tag Manager').map((t) => t.id),
        ]),
    ];
    if (containerIds.length > maxContainers) {
        fetchIssues.push({
            severity: 'info',
            area: 'tracking',
            message: `Found ${containerIds.length} GTM containers; decoded the first ${maxContainers}.`,
        });
    }

    const containerFetchers = options.containerFetchers ?? options.fetchers;
    const containers: GtmContainerSummary[] = [];
    for (const id of containerIds.slice(0, maxContainers)) {
        if (signal?.aborted) break;
        progress(`Decoding GTM container ${id}`);
        const snippet = tracking.snippets.find((s) => s.containerId === id);
        const params = `${snippet && snippet.dataLayerName !== 'dataLayer' ? `&l=${encodeURIComponent(snippet.dataLayerName)}` : ''}${snippet?.extraParams ?? ''}`;
        const gtmUrl = `https://www.googletagmanager.com/gtm.js?id=${id}${params}`;
        try {
            const res = await fetchWithFallback(gtmUrl, containerFetchers, {
                signal,
                timeoutMs,
                userAgent: 'browser',
                onLog: (message, level) => log(`${id}: ${message}`, level),
                retryIf: (p) => (p.status === 404 ? undefined : !p.ok ? `HTTP ${p.status}` : p.text.includes('resource') ? undefined : 'no container data in the response'),
            });
            if (res.status === 404) throw new Error('container not found (unpublished or removed)');
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const acorn = await loadAcorn();
            const summary = decodeGtmContainer(res.text, id, acorn, ids);
            containers.push(summary);
            if (summary.error) log(`${id}: ${summary.error}`, 'warning');
            else log(`Decoded ${id}${summary.version ? ` v${summary.version}` : ''}: ${plural(summary.tags.length, 'tag')}`, 'success');
        } catch (error) {
            if (isAbortError(error)) throw error;
            const message = `Couldn't download ${id}: ${error instanceof Error ? error.message : 'unknown error'}`;
            containers.push(emptyContainer(id, message));
            log(message, 'warning');
        }
    }

    /* Cross-checks */
    const crossIssues = [...crossCheck(tracking, containers), ...validateAgainstContainers(tracking, containers)];
    const decoded = containers.filter((c) => c.fetched && !c.error);
    const containerMethod: Method = {
        name: 'GTM container',
        found: decoded.length > 0,
        details: decoded.length
            ? `${plural(decoded.reduce((n, c) => n + c.tags.length, 0), 'tag')} in ${plural(decoded.length, 'container')}`
            : undefined,
    };

    const mergedTracking: TrackingResult = {
        ...tracking,
        ids: [...ids.values()],
        containers,
        methods: [...tracking.methods, containerMethod],
        issues: [...tracking.issues, ...crossIssues],
    };

    // On a challenge page, "nothing found" notes are noise; the block itself is the finding.
    const pageIssues = [...schema.issues, ...mergedTracking.issues].filter((i) => !ctx.blocked || i.severity !== 'info');
    const issues = [...fetchIssues, ...pageIssues].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

    return {
        source: ctx.source,
        url: ctx.url,
        scannedAt: new Date().toISOString(),
        fetch: ctx.fetch,
        paste: ctx.paste,
        httpStatus: ctx.httpStatus,
        htmlBytes: new Blob([html]).size,
        blocked: ctx.blocked,
        schema,
        tracking: mergedTracking,
        issues,
    };
}

function crossCheck(tracking: TrackingResult, containers: GtmContainerSummary[]): Issue[] {
    const issues: Issue[] = [];

    // The same GA4 property configured in the page and in GTM double-counts page views.
    const inlineConfigs = new Set(
        tracking.entries
            .filter((e) => e.kind === 'gtag' && e.timing === 'load' && Array.isArray(e.data) && e.data[0] === 'config')
            .map((e) => (e.data as unknown[])[1])
            .filter((id): id is string => typeof id === 'string' && /^G-/.test(id))
    );
    for (const container of containers) {
        for (const tag of container.tags) {
            if (tag.paused || !tag.detail) continue;
            if ((tag.fn === '__googtag' || tag.fn === '__gaawc') && inlineConfigs.has(tag.detail)) {
                issues.push({
                    severity: 'warning',
                    area: 'tracking',
                    message: `${tag.detail} is configured both in the page (gtag) and in ${container.containerId}. Page views are probably counted twice.`,
                });
            }
        }

        if (container.injectsJsonLd) {
            issues.push({
                severity: 'warning',
                area: 'schema',
                message: `${container.containerId} injects JSON-LD through a Custom HTML tag. That markup isn't in the page source, so it's missing from the structured data results, and search engines only see it if they render JavaScript. Adding it to the page template is more reliable.`,
            });
        }

        const uaTags = container.tags.filter((t) => t.fn === '__ua' && !t.paused);
        if (uaTags.length) {
            issues.push({
                severity: 'warning',
                area: 'tracking',
                message: `${container.containerId} still has ${plural(uaTags.length, 'Universal Analytics tag')}. UA no longer processes data, so ${
                    uaTags.length === 1 ? 'it can' : 'they can'
                } be removed.`,
            });
        }

        const paused = container.tags.filter((t) => t.paused).length;
        if (paused) {
            issues.push({ severity: 'info', area: 'tracking', message: `${container.containerId} has ${plural(paused, 'paused tag')}.` });
        }
    }
    return issues;
}

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/* ------------------------------------------------------------------ */
/* Runtime capture                                                     */
/* ------------------------------------------------------------------ */

function attachRuntime(result: ScanResult, runtime: RuntimeResult): ScanResult {
    result.runtime = runtime;
    result.issues = [...result.issues, ...runtime.issues].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
    return result;
}

/**
 * The normal URL scan, then the same page in headless Chromium via the capture function.
 * If the browser step fails, the static result is still returned with an error noted.
 */
export async function scanUrlWithBrowser(
    url: string,
    options: ScanOptions & { captureEndpoint: string; acceptConsent: boolean }
): Promise<ScanResult> {
    const result = await scanUrl(url, options);
    const progress = options.onProgress ?? (() => {});
    const log = options.onLog ?? (() => {});
    progress('Running the page in a real browser (up to 30 seconds)');
    log(`Starting a headless browser${options.acceptConsent ? ' (will accept the cookie banner)' : ''}`, 'info');
    try {
        const capture = await fetchBrowserCapture(options.captureEndpoint, result.fetch?.finalUrl ?? url, {
            userAgent: options.userAgent ?? 'browser',
            acceptConsent: options.acceptConsent,
            dataLayerNames: result.tracking.dataLayerNames,
            signal: options.signal,
        });
        log(
            `Browser captured ${plural(capture.pushes.length, 'dataLayer push', 'dataLayer pushes')} and ${plural(capture.hits.length, 'tag request')} in ${(capture.elapsedMs / 1000).toFixed(1)} s`,
            'success'
        );
        progress('Analysing what the browser saw');
        return attachRuntime(result, await analyzeRuntime(fromBrowserCapture(capture), result, analyzeHtml));
    } catch (error) {
        if (isAbortError(error)) throw error;
        const message = `The browser capture failed: ${error instanceof Error ? error.message : 'unknown error'}. The source scan below is unaffected.`;
        log(message, 'error');
        result.issues = [{ severity: 'error' as const, area: 'runtime' as const, message }, ...result.issues];
        return result;
    }
}
