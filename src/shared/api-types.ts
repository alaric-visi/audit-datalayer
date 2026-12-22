/** The JSON contract between the API endpoints and the app. Both sides import these types. */

export type UserAgentChoice = 'browser' | 'googlebot';

export interface Redirect {
    url: string;
    status: number;
}

/* ------------------------------------------------------------------ */
/* GET /api/fetch-page                                                 */
/* ------------------------------------------------------------------ */

/** Returned for a successful fetch (any upstream status, including 404). */
export interface ProxyPage {
    ok: boolean;
    requestedUrl: string;
    finalUrl: string;
    status: number;
    statusText: string;
    contentType: string;
    charset: string;
    redirects: Redirect[];
    headers: Record<string, string>;
    bytes: number;
    transferBytes: number;
    truncated: boolean;
    fetchedAs: UserAgentChoice;
    elapsedMs: number;
    timing: { ttfbMs: number; totalMs: number };
    body: string;
}

/* ------------------------------------------------------------------ */
/* GET /api/capture-page                                               */
/* ------------------------------------------------------------------ */

/**
 * load: no consent step; before-consent / after-consent: either side of the click on the cookie banner;
 * next-page: the page loaded again with that choice remembered, as on a second page view.
 */
export type CapturePhase = 'load' | 'before-consent' | 'after-consent' | 'next-page';

export type ConsentChoice = 'accept' | 'reject';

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

export interface ConsentOutcome {
    requested: boolean;
    clicked: boolean;
    choice?: ConsentChoice;
    /** A cookie banner was visible, whether or not the wanted button was on it. */
    banner?: boolean;
    cmp?: string;
    label?: string;
}

/** A cookie in the audit's own throwaway browser, not a visitor's. */
export interface CapturedCookie {
    name: string;
    domain: string;
    value: string;
}

export interface CaptureResult {
    requestedUrl: string;
    /** Where the server's redirects ended, before any script changed the address. */
    landedUrl?: string;
    finalUrl: string;
    status?: number;
    fetchedAs: UserAgentChoice;
    elapsedMs: number;
    pushes: CapturedPush[];
    hits: CapturedRequest[];
    /** Script URLs the page loaded (for vendor and consent platform detection). */
    scripts: string[];
    consent: ConsentOutcome;
    cookies?: { before: CapturedCookie[]; after?: CapturedCookie[] };
    /** IDs registered in window.google_tag_manager (containers and Google tags actually loaded). */
    runtimeIds: string[];
    renderedHtml: string;
    htmlTruncated: boolean;
    blockedRequests: number;
    timedOut: boolean;
    errors: string[];
}

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export type ApiErrorCode =
    | 'invalid_url'
    | 'blocked_address'
    | 'too_many_redirects'
    | 'timeout'
    | 'unsupported_content'
    | 'upstream_error'
    | 'method_not_allowed'
    | 'forbidden'
    | 'cancelled'
    | 'capture_failed'
    | 'rate_limited'
    | 'unauthorized'
    | 'busy';

export interface ApiErrorBody {
    ok: false;
    error: { code: ApiErrorCode; message: string };
    message: string;
}
