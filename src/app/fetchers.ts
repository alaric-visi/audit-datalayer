/**
 * Ways to get a page's HTML into the browser, tried in order until one works.
 *
 *  netlifyProxy()  your own function (private, picks the user agent, reports redirects)
 *  allOrigins()    public proxy fallback (third party sees the URL; status via its /get endpoint)
 *  directFetch()   no proxy, for resources that send CORS headers
 *  prefixProxy()   any "prefix + encoded URL" proxy
 */
import type { Redirect, UserAgentChoice } from './types';
import { fetchText, isAbortError, isPlainObject } from './html-utils';

export interface FetchedPage {
    text: string;
    status: number;
    ok: boolean;
    finalUrl?: string;
    redirects: Redirect[];
    contentType?: string;
    truncated: boolean;
    via: string;
    viaPublic: boolean;
    fetchedAs?: UserAgentChoice;
}

export interface FetchRequest {
    signal?: AbortSignal;
    timeoutMs: number;
    userAgent: UserAgentChoice;
}

export interface Fetcher {
    label: string;
    /** True if a third party sees the URLs fetched through it. */
    isPublic: boolean;
    fetch(url: string, request: FetchRequest): Promise<FetchedPage>;
}

export class FetcherError extends Error {
    constructor(
        message: string,
        /** False when another fetcher would fail the same way (e.g. a blocked private address). */
        readonly retryable = true,
        readonly code?: string
    ) {
        super(message);
        this.name = 'FetcherError';
    }
}

const isOk = (status: number) => status >= 200 && status < 300;

export function netlifyProxy(endpoint = '/api/fetch-page'): Fetcher {
    return {
        label: 'your proxy',
        isPublic: false,
        async fetch(url, { signal, timeoutMs, userAgent }) {
            const sep = endpoint.includes('?') ? '&' : '?';
            const res = await fetchText(`${endpoint}${sep}url=${encodeURIComponent(url)}&ua=${userAgent}`, { signal, timeoutMs });
            let data: unknown;
            try {
                data = JSON.parse(res.text);
            } catch {
                if (res.status === 404) throw new FetcherError(`no proxy function at ${endpoint} (deploy it, or run "netlify dev" locally)`);
                if (res.status === 429) throw new FetcherError('rate limit reached, wait a minute');
                throw new FetcherError(`HTTP ${res.status} without a JSON body`);
            }
            if (isPlainObject(data) && isPlainObject(data.error)) {
                const code = String(data.error.code ?? '');
                const definitive = code === 'invalid_url' || code === 'blocked_address';
                throw new FetcherError(String(data.error.message ?? 'unknown error'), !definitive, code);
            }
            if (!isPlainObject(data) || typeof data.body !== 'string' || typeof data.status !== 'number') {
                throw new FetcherError('unexpected response shape');
            }
            return {
                text: data.body,
                status: data.status,
                ok: isOk(data.status),
                finalUrl: typeof data.finalUrl === 'string' ? data.finalUrl : undefined,
                redirects: Array.isArray(data.redirects) ? (data.redirects as Redirect[]) : [],
                contentType: typeof data.contentType === 'string' ? data.contentType : undefined,
                truncated: data.truncated === true,
                via: 'your proxy',
                viaPublic: false,
                fetchedAs: data.fetchedAs === 'googlebot' ? 'googlebot' : 'browser',
            };
        },
    };
}

export function allOrigins(base = 'https://api.allorigins.win'): Fetcher {
    return {
        label: 'AllOrigins (public proxy)',
        isPublic: true,
        async fetch(url, { signal, timeoutMs }) {
            const res = await fetchText(`${base}/get?url=${encodeURIComponent(url)}`, { signal, timeoutMs });
            if (!res.ok) throw new FetcherError(`HTTP ${res.status}`);
            let data: unknown;
            try {
                data = JSON.parse(res.text);
            } catch {
                throw new FetcherError('response was not JSON');
            }
            if (!isPlainObject(data) || typeof data.contents !== 'string') throw new FetcherError("couldn't fetch the page");
            const status = isPlainObject(data.status) ? data.status : {};
            const code = typeof status.http_code === 'number' ? status.http_code : 200;
            return {
                text: data.contents,
                status: code,
                ok: isOk(code),
                finalUrl: typeof status.url === 'string' ? status.url : undefined,
                redirects: [],
                contentType: typeof status.content_type === 'string' ? status.content_type : undefined,
                truncated: false,
                via: 'AllOrigins (public proxy)',
                viaPublic: true,
            };
        },
    };
}

export function directFetch(): Fetcher {
    return {
        label: 'direct request',
        isPublic: false,
        async fetch(url, { signal, timeoutMs }) {
            const res = await fetchText(url, { signal, timeoutMs });
            return { text: res.text, status: res.status, ok: res.ok, redirects: [], truncated: false, via: 'direct request', viaPublic: false };
        },
    };
}

/** Generic "prefix + encodeURIComponent(url)" proxy. Upstream status may not be passed through. */
export function prefixProxy(prefix: string, label = 'custom proxy', isPublic = true): Fetcher {
    return {
        label,
        isPublic,
        async fetch(url, { signal, timeoutMs }) {
            const res = await fetchText(`${prefix}${encodeURIComponent(url)}`, { signal, timeoutMs });
            if (res.status === 429 || res.status >= 500) throw new FetcherError(`HTTP ${res.status}`);
            return { text: res.text, status: res.status, ok: res.ok, redirects: [], truncated: false, via: label, viaPublic: isPublic };
        },
    };
}

export interface FallbackOptions extends FetchRequest {
    onLog?: (message: string, level: 'info' | 'warning') => void;
    /** Return a reason to try the next fetcher even though this one returned a page (e.g. a bot challenge). */
    retryIf?: (page: FetchedPage) => string | undefined;
}

export interface FallbackResult extends FetchedPage {
    failedAttempts: string[];
}

/** Tries each fetcher in turn. Aborts propagate immediately; definitive errors stop the chain. */
export async function fetchWithFallback(url: string, fetchers: Fetcher[], options: FallbackOptions): Promise<FallbackResult> {
    if (!fetchers.length) throw new Error('No fetchers are configured.');
    const failedAttempts: string[] = [];
    let firstSoftFailure: FetchedPage | undefined;

    for (let i = 0; i < fetchers.length; i++) {
        const fetcher = fetchers[i];
        const next = fetchers[i + 1];
        try {
            const page = await fetcher.fetch(url, options);
            const reason = options.retryIf?.(page);
            if (reason && next) {
                failedAttempts.push(`${fetcher.label}: ${reason}`);
                options.onLog?.(`${capitalise(fetcher.label)}: ${reason}. Trying ${next.label}.`, 'warning');
                firstSoftFailure ??= page;
                continue;
            }
            return { ...(firstSoftFailure && reason ? firstSoftFailure : page), failedAttempts };
        } catch (error) {
            if (isAbortError(error)) throw error;
            const message = (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, '');
            failedAttempts.push(`${fetcher.label}: ${message}`);
            // Another fetcher would fail the same way (e.g. a private address), so stop here.
            if (error instanceof FetcherError && !error.retryable) throw new FetcherError(`${capitalise(message)}.`, false, error.code);
            if (next) options.onLog?.(`${capitalise(fetcher.label)} failed: ${message}. Trying ${next.label}.`, 'warning');
        }
    }

    if (firstSoftFailure) return { ...firstSoftFailure, failedAttempts };
    throw new Error(`Every fetch method failed. ${failedAttempts.map(capitalise).join('. ')}.`);
}

function capitalise(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}
