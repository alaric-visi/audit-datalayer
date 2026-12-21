import type { BlockInfo } from './types';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function truncate(text: string, max = 120): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/* ------------------------------------------------------------------ */
/* URL handling                                                        */
/* ------------------------------------------------------------------ */

const BLOCKED_SCHEMES = /^(javascript|data|vbscript|file|blob|about|mailto|ftp|chrome|view-source):/i;

/**
 * Turns user input into a scannable http(s) URL.
 * Accepts "example.com/page", rejects "javascript:..." and other non-web schemes.
 */
export function normalizeUrl(input: string): { url: string } | { error: string } {
    let value = input.trim();
    if (!value) return { error: 'Enter a URL to scan.' };
    if (BLOCKED_SCHEMES.test(value)) return { error: 'Only http and https URLs can be scanned.' };
    if (value.startsWith('//')) value = `https:${value}`;
    else if (!/^[a-z][a-z\d+\-.]*:\/\//i.test(value)) value = `https://${value}`;

    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        return { error: "That doesn't look like a valid URL." };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { error: 'Only http and https URLs can be scanned.' };
    }
    if (!parsed.hostname.includes('.')) {
        return { error: 'Enter a public website address, like example.com.' };
    }
    return { url: parsed.href };
}

/** Resolves a possibly relative URL against the page URL. Returns the input unchanged if it can't. */
export function resolveUrl(value: string, base: string): string {
    try {
        return new URL(value, base).href;
    } catch {
        return value;
    }
}

/**
 * The base URL for resolving relative links in the scanned page.
 * DOMParser documents inherit the *explorer's* URL as their base, so element.href
 * would resolve against the wrong site. Always resolve attributes manually with this.
 */
export function documentBaseUrl(doc: Document, pageUrl: string): string {
    const baseHref = doc.querySelector('base[href]')?.getAttribute('href');
    return baseHref ? resolveUrl(baseHref, pageUrl) : pageUrl;
}

/* ------------------------------------------------------------------ */
/* Source locations                                                    */
/* ------------------------------------------------------------------ */

/** Maps character offsets in the HTML source to 1-based line numbers. */
export class LineIndex {
    private starts: number[] = [0];
    private cursor = 0;

    constructor(private readonly html: string) {
        for (let i = 0; i < html.length; i++) {
            if (html.charCodeAt(i) === 10) this.starts.push(i + 1);
        }
    }

    lineAt(offset: number): number {
        let lo = 0;
        let hi = this.starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.starts[mid] <= offset) lo = mid;
            else hi = mid - 1;
        }
        return lo + 1;
    }

    /**
     * Finds where a chunk of text (e.g. a script body) starts in the source.
     * Searches forward from the last match so repeated identical scripts get distinct lines.
     */
    locate(text: string): number | undefined {
        const needle = text.slice(0, 200);
        if (!needle.trim()) return undefined;
        let index = this.html.indexOf(needle, this.cursor);
        if (index === -1) index = this.html.indexOf(needle);
        if (index === -1) return undefined;
        this.cursor = index + needle.length;
        return index;
    }

    reset(): void {
        this.cursor = 0;
    }
}

/** The HTML parser normalises CRLF to LF, so the source must match for offsets to line up. */
export function normalizeNewlines(html: string): string {
    return html.replace(/\r\n?/g, '\n');
}

/* ------------------------------------------------------------------ */
/* Bot protection                                                      */
/* ------------------------------------------------------------------ */

interface BlockSignature {
    vendor: string;
    test: RegExp;
}

// Signatures of challenge/block pages only. Normal pages protected by these vendors also load
// their sensor scripts (e.g. Cloudflare's /cdn-cgi/challenge-platform/scripts/jsd/), so those
// generic markers are deliberately not used.
const BLOCK_SIGNATURES: BlockSignature[] = [
    { vendor: 'Cloudflare', test: /<title>\s*Just a moment\.\.\.\s*<\/title>|window\._cf_chl_opt|Attention Required! \| Cloudflare|cf-error-details/i },
    { vendor: 'Akamai', test: /<title>\s*Access Denied\s*<\/title>[\s\S]*errors\.edgesuite\.net/i },
    { vendor: 'Imperva', test: /_Incapsula_Resource|Incapsula incident ID/i },
    { vendor: 'DataDome', test: /geo\.captcha-delivery\.com|ct\.captcha-delivery\.com/i },
    { vendor: 'HUMAN (PerimeterX)', test: /id=["']px-captcha["']|captcha\.px-cdn\.net/i },
    { vendor: 'Sucuri', test: /Sucuri WebSite Firewall - Access Denied|sucuri\.net\/privacy-policy/i },
    { vendor: 'AWS WAF', test: /AwsWafIntegration|awswaf\.com\/.*challenge/i },
];

/** Detects when the proxy received a bot-protection page instead of the real site. */
export function detectBlockPage(html: string, status?: number): BlockInfo | undefined {
    // Real pages can mention these strings; challenge pages are small.
    if (html.length > 250_000) return undefined;
    for (const sig of BLOCK_SIGNATURES) {
        if (sig.test.test(html)) {
            return {
                vendor: sig.vendor,
                message: `${sig.vendor} bot protection served a challenge page instead of the site${
                    status ? ` (HTTP ${status})` : ''
                }. The results below don't reflect the real page.`,
            };
        }
    }
    if (status === 403 || status === 429) {
        return {
            vendor: 'Unknown',
            message: `The site refused the request (HTTP ${status}). It probably blocks automated traffic or the proxy's IP address.`,
        };
    }
    return undefined;
}

/* ------------------------------------------------------------------ */
/* Fetching                                                            */
/* ------------------------------------------------------------------ */

export interface FetchTextResult {
    status: number;
    ok: boolean;
    text: string;
}

export class FetchTimeoutError extends Error {
    constructor(ms: number) {
        super(`The request timed out after ${Math.round(ms / 1000)} seconds.`);
        this.name = 'FetchTimeoutError';
    }
}

/** fetch() with a timeout that also honours an outer AbortSignal (e.g. a Cancel button). */
export async function fetchText(
    url: string,
    { signal, timeoutMs = 20_000 }: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<FetchTextResult> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);
    const onOuterAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
        const response = await fetch(url, { signal: controller.signal });
        const text = await response.text();
        return { status: response.status, ok: response.ok, text };
    } catch (error) {
        if (timedOut) throw new FetchTimeoutError(timeoutMs);
        throw error;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onOuterAbort);
    }
}

export function isAbortError(error: unknown): boolean {
    return error instanceof DOMException && error.name === 'AbortError';
}
