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
    Finding,
    GooglebotComparison,
    GtmContainerSummary,
    GtmSnippet,
    Issue,
    LogLevel,
    Method,
    PageEssentials,
    PageFacts,
    PastedUrlSource,
    RobotsAccess,
    SchemaItem,
    SchemaSuggestion,
    ScanResult,
    SchemaResult,
    TagId,
    TrackingResult,
    UserAgentChoice,
} from './types';
import type { CaptureResult, ConsentChoice } from '../shared/api-types';
import { adsIssues, readAdsSetup, runtimeAdsIssues } from './ads-audit';
import { addClickIds, checkClickIds, withoutClickIds } from './click-ids';
import { compareConsent } from './consent-comparison';
import { checkEssentials, compareEssentials, readEssentials, readFacts } from './page-essentials';
import { checkRobotsTxt, robotsIssues } from './robots-txt';
import { addSuggestions, starterType, suggestFix } from './schema-suggestions';
import { detectBlockPage, documentBaseUrl, isAbortError, LineIndex, normalizeNewlines } from './html-utils';
import { formatBytes, plural } from './format';
import { extractSchema } from './schema-extraction';
import { extractTracking } from './tracking-extraction';
import { decodeGtmContainer, emptyContainer } from './gtm-container';
import { loadAcorn } from './js-literal';
import { type FetchedPage, type Fetcher, FetcherError, fetchWithFallback } from './fetchers';
import { validateSchema } from './schema-validation';
import { validateAgainstContainers, validateTracking } from './tracking-validation';
import { analyzeRuntime, fetchBrowserCapture, fromBrowserCapture } from './runtime-analysis';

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
    /** Fetch the page a second time as Googlebot and report what differs. */
    compareGooglebot?: boolean;
}

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;

/** Analyses an HTML string. Pure apart from lazily loading the JS parser. */
export async function analyzeHtml(
    rawHtml: string,
    pageUrl: string,
    headers?: Record<string, string>,
): Promise<{ schema: SchemaResult; tracking: TrackingResult; essentials: PageEssentials }> {
    const html = normalizeNewlines(rawHtml);
    // DOMParser documents are inert: scripts don't run and resources don't load.
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const base = documentBaseUrl(doc, pageUrl);
    const lines = new LineIndex(html);
    const essentials = readEssentials(doc, base, headers);
    const facts = readFacts(doc, essentials, pageUrl, base);
    const schema = extractSchema(doc, base, lines);
    const tracking = await extractTracking(doc, base, lines);

    // Validation runs on what was extracted and annotates items/entries in place.
    schema.issues.push(...validateSchema(schema.items, undefined, base));
    if (schema.items.length) addSuggestions(schema.items, facts, base);
    else schema.starter = suggestStarter(facts, base);
    const trackingChecks = validateTracking(tracking, pageUrl);
    tracking.issues.push(...trackingChecks.issues);
    tracking.methods.push(trackingChecks.method);
    return { schema, tracking, essentials };
}

/** JSON-LD to start from on a product or article page that has none. */
function suggestStarter(facts: PageFacts, base: string): SchemaSuggestion | undefined {
    const type = starterType(facts);
    if (!type) return undefined;
    const data = { '@type': type, ...(type === 'Product' && { offers: { '@type': 'Offer' } }) };
    const item: SchemaItem = { type: 'json-ld', source: 'Suggestion', types: [type], data };
    validateSchema([item], undefined, base);
    return suggestFix(item, facts, base);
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
        fetchIssues.push({
            ruleId: 'fetch/blocked',
            severity: 'error',
            area: 'fetch',
            message: `${message} Use Paste HTML with the page source from your own browser instead.`,
        });
    } else if (!page.ok) {
        fetchIssues.push({
            ruleId: 'fetch/http-error',
            severity: 'warning',
            area: 'fetch',
            message: `The page returned HTTP ${page.status}, so this may be an error page rather than the real content.`,
        });
    }
    if (page.truncated) {
        fetchIssues.push({
            ruleId: 'fetch/truncated',
            severity: 'warning',
            area: 'fetch',
            message: 'The page was too large and was cut off, so markup near the end may be missing.',
        });
    }
    if (page.redirects.length) {
        const chain = [...page.redirects.map((r) => `${r.url} (${r.status})`), finalUrl].join(' → ');
        fetchIssues.push({
            ruleId: 'fetch/redirect',
            severity: page.redirects.length >= 3 ? 'warning' : 'info',
            area: 'fetch',
            message: `${page.redirects.length >= 3 ? 'Long redirect chain' : 'Redirected'}: ${chain}${
                page.redirects.length >= 3 ? '. Each hop slows users and crawlers; link straight to the final URL.' : ''
            }`,
        });
    } else if (page.finalUrl && page.finalUrl !== url) {
        fetchIssues.push({ ruleId: 'fetch/redirected', severity: 'info', area: 'fetch', message: `Redirected to ${page.finalUrl}.` });
    }
    if (userAgent === 'googlebot' && page.fetchedAs !== 'googlebot') {
        fetchIssues.push({
            ruleId: 'fetch/not-googlebot',
            severity: 'info',
            area: 'fetch',
            message: `The page was fetched by ${page.via}, which can't send the Googlebot user agent, so this shows what a normal visitor gets.`,
        });
    }
    if (page.viaPublic) {
        fetchIssues.push({
            ruleId: 'fetch/public-proxy',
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
        headers: page.headers,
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
    const attr = (tag: string | undefined, name: string) => (tag ? new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag)?.[1] : undefined);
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
            ruleId: 'fetch/no-page-url',
            severity: 'info',
            area: 'fetch',
            message: 'No page URL was given or found in the HTML, so relative links are shown as they appear in the source.',
        });
    }
    const blocked = detectBlockPage(html);
    if (blocked) {
        fetchIssues.push({
            ruleId: 'fetch/pasted-challenge',
            severity: 'error',
            area: 'fetch',
            message: `The pasted HTML is a ${blocked.vendor} challenge page, not the site.`,
        });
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
    headers?: Record<string, string>;
    fetchIssues: Issue[];
    options: ScanOptions;
}

async function completeScan(html: string, ctx: CompleteContext): Promise<ScanResult> {
    const { options } = ctx;
    const { signal, maxContainers = 5 } = options;
    const progress = options.onProgress ?? (() => {});
    const log = options.onLog ?? (() => {});
    const fetchIssues = [...ctx.fetchIssues];

    /* Analyse */
    progress('Reading structured data and tracking code');
    // These need more requests, so they run while the page is analysed.
    const extras = ctx.source === 'url' ? fetchExtras(ctx.baseUrl, options) : undefined;
    extras?.catch(() => {}); // awaited below; an earlier failure must not leave it unhandled
    const { schema, tracking, essentials } = await analyzeHtml(html, ctx.baseUrl, ctx.headers);
    log(
        schema.items.length ? `Found ${plural(schema.items.length, 'structured data entity', 'structured data entities')}` : 'No structured data in the HTML',
        schema.items.length ? 'success' : 'info',
    );
    if (tracking.ids.length) log(`Found tag IDs: ${tracking.ids.map((t) => t.id).join(', ')}`, 'success');
    if (tracking.entries.length) log(`Found ${plural(tracking.entries.length, 'dataLayer/gtag call')} in the HTML`, 'success');

    /* Decode GTM containers */
    const ids = new Map<string, TagId>(tracking.ids.map((t) => [t.id, { ...t, foundIn: [...t.foundIn] }]));
    const containerIds = [
        ...new Set([...tracking.snippets.map((s) => s.containerId), ...tracking.ids.filter((t) => t.platform === 'Google Tag Manager').map((t) => t.id)]),
    ];
    if (containerIds.length > maxContainers) {
        fetchIssues.push({
            ruleId: 'gtm/too-many-containers',
            severity: 'info',
            area: 'tracking',
            message: `Found ${containerIds.length} GTM containers; decoded the first ${maxContainers}.`,
        });
    }

    const wanted = containerIds.slice(0, maxContainers);
    if (wanted.length) progress(wanted.length === 1 ? `Decoding GTM container ${wanted[0]}` : `Decoding ${wanted.length} GTM containers`);
    const downloads = await Promise.all(wanted.map((id) => downloadContainer(id, tracking.snippets, options)));
    if (signal?.aborted) throw new DOMException('The scan was cancelled.', 'AbortError');
    // Decoded in page order, so results don't depend on which download finished first.
    const acorn = downloads.length ? await loadAcorn() : undefined;
    const containers = downloads.map((download): GtmContainerSummary => {
        const summary =
            acorn && download.js !== undefined ? decodeGtmContainer(download.js, download.id, acorn, ids) : emptyContainer(download.id, download.error);
        if (!summary.error)
            log(`Decoded ${summary.containerId}${summary.version ? ` v${summary.version}` : ''}: ${plural(summary.tags.length, 'tag')}`, 'success');
        else log(summary.fetched ? `${summary.containerId}: ${summary.error}` : summary.error, 'warning');
        return summary;
    });

    /* Cross-checks */
    const crossIssues = [...crossCheck(tracking, containers), ...validateAgainstContainers(tracking, containers)];
    const decoded = containers.filter((c) => c.fetched && !c.error);
    const containerMethod: Method = {
        name: 'GTM container',
        found: decoded.length > 0,
        details: decoded.length
            ? `${plural(
                  decoded.reduce((n, c) => n + c.tags.length, 0),
                  'tag',
              )} in ${plural(decoded.length, 'container')}`
            : undefined,
    };

    const mergedTracking: TrackingResult = {
        ...tracking,
        ids: [...ids.values()],
        containers,
        methods: [...tracking.methods, containerMethod],
        issues: [...tracking.issues, ...crossIssues],
    };

    const ads = readAdsSetup(mergedTracking);
    const { robots, googlebotPage } = (await extras) ?? {};
    const googlebot = ctx.blocked ? undefined : googlebotPage && (await compareWithGooglebot(essentials, schema, googlebotPage, ctx.baseUrl));
    const seoIssues = [
        ...(ctx.blocked ? [] : checkEssentials(essentials, ctx.baseUrl)),
        ...(robots ? robotsIssues(robots, essentials.robots.noindex) : []),
        ...(googlebot ? googlebotIssues(googlebot) : []),
    ];

    // On a challenge page, "nothing found" notes are noise; the block itself is the finding.
    const pageIssues = [
        ...schema.issues,
        ...mergedTracking.issues,
        ...adsIssues(
            ads,
            containers.every((c) => c.fetched && !c.error),
        ),
    ].filter((i) => !ctx.blocked || i.severity !== 'info');
    const issues = [...fetchIssues, ...seoIssues, ...pageIssues].sort(bySeverity);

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
        ads,
        essentials,
        robots,
        googlebot,
        issues,
    };
}

type GooglebotPage = { page: FetchedPage } | { failure: string };

interface Extras {
    robots?: RobotsAccess;
    googlebotPage?: GooglebotPage;
}

/** Requests beyond the page itself. Only your own proxy is used, and a failure just leaves the check out. */
async function fetchExtras(pageUrl: string, options: ScanOptions): Promise<Extras> {
    const { signal, onLog } = options;
    const own = options.fetchers.filter((f) => !f.isPublic);
    const request = { signal, timeoutMs: Math.min(options.timeoutMs ?? 25_000, 15_000) };
    const attempt = async <T>(what: string, run: () => Promise<T>): Promise<T | undefined> => {
        try {
            return await run();
        } catch (error) {
            if (isAbortError(error)) throw error;
            onLog?.(`${what}: ${error instanceof Error ? error.message : 'failed'}`, 'warning');
            return undefined;
        }
    };
    const [robots, googlebotPage] = await Promise.all([
        own.length
            ? attempt("Couldn't read robots.txt", async () => {
                  const page = await fetchWithFallback(new URL('/robots.txt', pageUrl).href, own, { ...request, userAgent: 'browser' });
                  // Google ignores anything past 500 KiB.
                  return checkRobotsTxt(page.text.slice(0, 512_000), page.status, pageUrl);
              })
            : undefined,
        options.compareGooglebot ? fetchAsGooglebot(pageUrl, own, request) : undefined,
    ]);
    return { robots, googlebotPage };
}

async function fetchAsGooglebot(url: string, own: Fetcher[], request: { signal?: AbortSignal; timeoutMs: number }): Promise<GooglebotPage> {
    try {
        const page = await fetchWithFallback(url, own, { ...request, userAgent: 'googlebot' });
        if (page.fetchedAs !== 'googlebot') return { failure: "it couldn't be requested as Googlebot" };
        // Sites often refuse a Googlebot that isn't on Google's network, which says nothing about the real one.
        if (detectBlockPage(page.text, page.status)) return { failure: 'the site blocks requests that only claim to be Googlebot' };
        return { page };
    } catch (error) {
        if (isAbortError(error)) throw error;
        return { failure: error instanceof Error ? error.message : 'the request failed' };
    }
}

async function compareWithGooglebot(visitor: PageEssentials, schema: SchemaResult, fetched: GooglebotPage, url: string): Promise<GooglebotComparison> {
    if ('failure' in fetched) return { failure: fetched.failure, differences: [] };
    const seen = await analyzeHtml(fetched.page.text, fetched.page.finalUrl ?? url, fetched.page.headers);
    const differences = compareEssentials(visitor, seen.essentials).map((d) => ({ label: d.label, visitor: d.before, googlebot: d.after }));
    const types = (s: SchemaResult) => [...new Set(s.items.flatMap((i) => i.types))].sort().join(', ') || '(none)';
    if (types(schema) !== types(seen.schema)) differences.push({ label: 'Structured data', visitor: types(schema), googlebot: types(seen.schema) });
    if (!fetched.page.ok) differences.push({ label: 'Status', visitor: 'Loads normally', googlebot: `HTTP ${fetched.page.status}` });
    return { differences };
}

function googlebotIssues({ failure, differences }: GooglebotComparison): Issue[] {
    if (failure) {
        return [
            {
                ruleId: 'seo/googlebot-not-compared',
                severity: 'info',
                area: 'seo',
                message: `Couldn't compare with what Googlebot gets: ${failure.replace(/\.$/, '')}.`,
            },
        ];
    }
    if (!differences.length) return [];
    return [
        {
            ruleId: 'seo/googlebot-differs',
            severity: 'warning',
            area: 'seo',
            message: `Googlebot is served a different page. ${differences.map((d) => `${d.label}: visitors get "${d.visitor}", Googlebot gets "${d.googlebot}"`).join('; ')}.`,
        },
    ];
}

/** Downloads one gtm.js. Failures are returned rather than thrown, so one container can't stop the scan. */
async function downloadContainer(id: string, snippets: GtmSnippet[], options: ScanOptions): Promise<{ id: string; js?: string; error?: string }> {
    const { signal, timeoutMs = 25_000, onLog } = options;
    const snippet = snippets.find((s) => s.containerId === id);
    const params = `${snippet && snippet.dataLayerName !== 'dataLayer' ? `&l=${encodeURIComponent(snippet.dataLayerName)}` : ''}${snippet?.extraParams ?? ''}`;
    try {
        const res = await fetchWithFallback(`https://www.googletagmanager.com/gtm.js?id=${id}${params}`, options.containerFetchers ?? options.fetchers, {
            signal,
            timeoutMs,
            userAgent: 'browser',
            onLog: (message, level) => onLog?.(`${id}: ${message}`, level),
            retryIf: (p) =>
                p.status === 404 ? undefined : !p.ok ? `HTTP ${p.status}` : p.text.includes('resource') ? undefined : 'no container data in the response',
        });
        if (res.status === 404) throw new Error('container not found (unpublished or removed)');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return { id, js: res.text };
    } catch (error) {
        if (isAbortError(error)) throw error;
        return { id, error: `Couldn't download ${id}: ${error instanceof Error ? error.message : 'unknown error'}` };
    }
}

function crossCheck(tracking: TrackingResult, containers: GtmContainerSummary[]): Issue[] {
    const issues: Issue[] = [];

    // The same GA4 property configured in the page and in GTM double-counts page views.
    const inlineConfigs = new Set(
        tracking.entries
            .filter((e) => e.kind === 'gtag' && e.timing === 'load' && Array.isArray(e.data) && e.data[0] === 'config')
            .map((e) => (e.data as unknown[])[1])
            .filter((id): id is string => typeof id === 'string' && /^G-/.test(id)),
    );
    for (const container of containers) {
        for (const tag of container.tags) {
            if (tag.paused || !tag.detail) continue;
            if ((tag.fn === '__googtag' || tag.fn === '__gaawc') && inlineConfigs.has(tag.detail)) {
                issues.push({
                    ruleId: 'ga4/configured-twice',
                    severity: 'warning',
                    area: 'tracking',
                    message: `${tag.detail} is configured both in the page (gtag) and in ${container.containerId}. Page views are probably counted twice.`,
                });
            }
        }

        if (container.injectsJsonLd) {
            issues.push({
                ruleId: 'schema/injected-by-gtm',
                severity: 'warning',
                area: 'schema',
                message: `${container.containerId} injects JSON-LD through a Custom HTML tag. That markup isn't in the page source, so it's missing from the structured data results, and search engines only see it if they render JavaScript. Adding it to the page template is more reliable.`,
            });
        }

        const uaTags = container.tags.filter((t) => t.fn === '__ua' && !t.paused);
        if (uaTags.length) {
            issues.push({
                ruleId: 'gtm/universal-analytics-tags',
                severity: 'warning',
                area: 'tracking',
                message: `${container.containerId} still has ${plural(uaTags.length, 'Universal Analytics tag')}. UA no longer processes data, so ${
                    uaTags.length === 1 ? 'it can' : 'they can'
                } be removed.`,
            });
        }

        const paused = container.tags.filter((t) => t.paused).length;
        if (paused) {
            issues.push({
                ruleId: 'gtm/paused-tags',
                severity: 'info',
                area: 'tracking',
                message: `${container.containerId} has ${plural(paused, 'paused tag')}.`,
            });
        }
    }
    return issues;
}

/* ------------------------------------------------------------------ */
/* Runtime capture                                                     */
/* ------------------------------------------------------------------ */

const bySeverity = (a: Issue, b: Issue) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];

function attachRuntime(result: ScanResult, runtime: RuntimeResult): ScanResult {
    // Another script can load the Google tag, which the source alone doesn't show.
    if (!result.ads.clickStorage && runtime.runtimeIds.some((id) => /^(AW|G|GT)-/.test(id))) {
        result.ads.clickStorage = 'Google tag';
        result.issues = result.issues.filter((i) => i.ruleId !== 'ads/no-click-storage');
    }
    runtime.issues.push(...runtimeAdsIssues(result.ads, runtime));
    result.runtime = runtime;
    result.issues = [...result.issues, ...runtime.issues].sort(bySeverity);
    return result;
}

/** What to do about the cookie banner. "compare" makes two visits: one accepts, the other rejects. */
export type ConsentTest = 'leave' | 'accept' | 'compare';

export interface BrowserScanOptions extends ScanOptions {
    captureEndpoint: string;
    consentTest: ConsentTest;
    /** Add test click IDs to the address and check they survive. */
    testClickIds?: boolean;
}

/**
 * The normal URL scan, then the same page in headless Chromium via the capture function.
 * If the browser step fails, the static result is still returned with an error noted.
 */
export async function scanUrlWithBrowser(url: string, options: BrowserScanOptions): Promise<ScanResult> {
    const result = await scanUrl(url, options);
    const { consentTest, testClickIds } = options;
    const progress = options.onProgress ?? (() => {});
    const log = options.onLog ?? (() => {});
    const compare = consentTest === 'compare';
    progress(compare ? 'Visiting the page twice in a real browser (up to a minute)' : 'Running the page in a real browser (up to 30 seconds)');
    log(
        `Starting a headless browser${{ leave: '', accept: ' (will accept the cookie banner)', compare: ' twice, to accept and to reject cookies' }[consentTest]}`,
        'info',
    );

    // Click IDs start from the address as typed, because a redirect is where they usually get lost.
    const target = testClickIds ? addClickIds(url) : (result.fetch?.finalUrl ?? url);
    const visit = async (consent?: ConsentChoice): Promise<CaptureResult> => {
        const capture = await fetchBrowserCapture(options.captureEndpoint, target, {
            userAgent: options.userAgent ?? 'browser',
            consent,
            reload: compare,
            dataLayerNames: result.tracking.dataLayerNames,
            signal: options.signal,
        });
        log(
            `${compare ? `Visit that ${consent === 'accept' ? 'accepts' : 'rejects'} cookies: ` : 'Browser '}captured ${plural(capture.pushes.length, 'dataLayer push', 'dataLayer pushes')} and ${plural(capture.hits.length, 'tag request')} in ${(capture.elapsedMs / 1000).toFixed(1)} s`,
            'success',
        );
        return capture;
    };
    try {
        let accept: CaptureResult;
        let reject: PromiseSettledResult<CaptureResult> | undefined;
        if (compare) {
            const [first, second] = await Promise.allSettled([visit('accept'), visit('reject')]);
            if (options.signal?.aborted) throw new DOMException('The scan was cancelled.', 'AbortError');
            const isBusy = (r: PromiseSettledResult<unknown>) => r.status === 'rejected' && r.reason instanceof FetcherError && r.reason.code === 'busy';
            // A server set to one browser at a time refuses the second visit until the first is done.
            accept = isBusy(first) ? await visit('accept') : unwrap(first);
            reject = isBusy(second) ? (await Promise.allSettled([visit('reject')]))[0] : second;
        } else {
            accept = await visit(consentTest === 'accept' ? 'accept' : undefined);
        }
        progress('Analysing what the browser saw');
        const runtime = await analyzeRuntime(fromBrowserCapture(testClickIds ? withoutClickIds(accept) : accept), result, analyzeHtml);
        const extra: Finding[] = [];
        if (reject) {
            const { comparison, findings } = compareConsent(
                accept,
                reject.status === 'fulfilled' ? reject.value : undefined,
                reject.status === 'rejected' ? `The visit failed: ${reject.reason instanceof Error ? reject.reason.message : 'unknown error'}.` : undefined,
            );
            runtime.comparison = comparison;
            runtime.consentFindings.push(...findings);
            extra.push(...findings);
        }
        if (testClickIds) {
            const { checks, findings } = checkClickIds(
                accept,
                result.tracking.ids.map((t) => t.id),
            );
            runtime.clickIds = checks;
            extra.push(...findings);
        }
        runtime.issues.push(...extra.map((f): Issue => ({ ruleId: f.ruleId, severity: f.severity, area: 'runtime', message: f.message })));
        return attachRuntime(result, runtime);
    } catch (error) {
        if (isAbortError(error)) throw error;
        const message = `The browser capture failed: ${error instanceof Error ? error.message : 'unknown error'}. The source scan below is unaffected.`;
        log(message, 'error');
        result.issues = [{ ruleId: 'runtime/capture-failed' as const, severity: 'error' as const, area: 'runtime' as const, message }, ...result.issues];
        return result;
    }
}

function unwrap<T>(settled: PromiseSettledResult<T>): T {
    if (settled.status === 'rejected') throw settled.reason;
    return settled.value;
}
