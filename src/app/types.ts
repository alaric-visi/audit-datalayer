export type Severity = 'error' | 'warning' | 'info';
export type LogLevel = 'info' | 'success' | 'warning' | 'error';
export type IssueArea = 'fetch' | 'schema' | 'tracking' | 'runtime';

/** A detection method shown as a status pill. */
export interface Method {
    name: string;
    found: boolean;
    details?: string;
}

/** A problem or observation worth showing the user. Often more useful than the data itself. */
export interface Issue {
    severity: Severity;
    area: IssueArea;
    message: string;
    /** Where it came from, e.g. "JSON-LD block 2, line 143". */
    location?: string;
    /** A short excerpt of the offending source. */
    snippet?: string;
}

export interface LogEntry {
    timestamp: string;
    message: string;
    type: LogLevel;
}

/** One validation result attached to a schema item or dataLayer entry. */
export interface Finding {
    severity: Severity;
    message: string;
    /** Property path inside the item, e.g. "offers[0].price". */
    path?: string;
}

/* ------------------------------------------------------------------ */
/* Structured data                                                     */
/* ------------------------------------------------------------------ */

/**
 * eligible: meets Google's requirements; warnings: eligible but missing recommended data or has value problems;
 * invalid: missing required data, so no rich result; retired: Google no longer shows this rich result;
 * limited: used only by a narrower Google surface (noted).
 */
export type EligibilityStatus = 'eligible' | 'warnings' | 'invalid' | 'retired' | 'limited';

export interface FeatureCheck {
    /** Google feature name, e.g. "Product snippet". */
    feature: string;
    status: EligibilityStatus;
    docsUrl?: string;
    note?: string;
    findings: Finding[];
}

export interface SchemaValidation {
    features: FeatureCheck[];
    /** Value problems not tied to one feature (bad dates, prices, URLs...). */
    findings: Finding[];
}

export type SchemaSource = 'json-ld' | 'microdata' | 'rdfa';

export interface SchemaItem {
    /** The entity, normalised to JSON-LD shape for every source format. */
    data: Record<string, unknown>;
    type: SchemaSource;
    /** Normalised @type values, e.g. ["Product"]. Empty when the entity has no type. */
    types: string[];
    /** Human-readable origin, e.g. "JSON-LD block 1 › @graph[3]". */
    source: string;
    line?: number;
    validation?: SchemaValidation;
}

export interface SchemaResult {
    items: SchemaItem[];
    methods: Method[];
    issues: Issue[];
}

/* ------------------------------------------------------------------ */
/* Tracking                                                            */
/* ------------------------------------------------------------------ */

export type TagPlatform =
    | 'Google Tag Manager'
    | 'Google Analytics 4'
    | 'Google tag'
    | 'Universal Analytics'
    | 'Google Ads'
    | 'Floodlight';

export interface TagId {
    id: string;
    platform: TagPlatform;
    /** Every place the ID was seen, e.g. "GTM snippet (line 12)", "GTM container GTM-ABC123". */
    foundIn: string[];
}

export interface GtmSnippet {
    containerId: string;
    /** The dataLayer variable this container reads from. Sites can rename it. */
    dataLayerName: string;
    /** Host gtm.js is loaded from. Not googletagmanager.com usually means server-side tagging. */
    host: string;
    firstParty: boolean;
    /** Query string to append when fetching the container (environment params). */
    extraParams: string;
    /** How the container was found, e.g. "GTM snippet", "script tag", "noscript iframe". */
    source: string;
    line?: number;
}

export type DataLayerEntryKind = 'push' | 'gtag' | 'initial';

/**
 * When the call runs:
 * - load: at page load
 * - deferred: inside a function or event handler, so only if something calls it (e.g. a click)
 * - consent-gated: in a script a consent platform blocks until the visitor opts in (type="text/plain")
 */
export type EntryTiming = 'load' | 'deferred' | 'consent-gated';

export interface DataLayerEntry {
    kind: DataLayerEntryKind;
    /** Short label for the card header, e.g. "dataLayer.push", "gtag('config', 'G-ABC')". */
    label: string;
    /** Event name when there is one. */
    event?: string;
    /** Literal values; anything computed at runtime appears as "⟨source⟩". */
    data: unknown;
    /** True when some values are only known at runtime. */
    dynamic: boolean;
    timing: EntryTiming;
    source: string;
    line?: number;
    validation?: EntryValidation;
}

export interface EntryValidation {
    /** What was checked, e.g. ["GA4 ecommerce: purchase"]. Empty when no rules applied. */
    checks: string[];
    findings: Finding[];
}

export interface GtmTagSummary {
    /** Friendly tag type, e.g. "GA4 Event". */
    kind: string;
    /** Raw GTM function name, e.g. "__gaawe". */
    fn: string;
    /** Key details, e.g. "purchase → G-ABC123". */
    detail?: string;
    /** Plain-language trigger conditions, e.g. "Event equals purchase". */
    firesOn: string[];
    paused: boolean;
}

export interface GtmContainerSummary {
    containerId: string;
    fetched: boolean;
    version?: string;
    tags: GtmTagSummary[];
    /** dataLayer event names the container's triggers listen for (excluding gtm.* built-ins). */
    customEvents: string[];
    /** Event names sent by GA4 Event tags. */
    ga4Events: string[];
    /** Auto-event listeners in use, e.g. "Link clicks", "Scroll depth". */
    triggerTypes: string[];
    /** Third-party vendors found inside Custom HTML tags. */
    vendors: string[];
    variableCount: number;
    injectsJsonLd: boolean;
    error?: string;
}

export interface TrackingResult {
    ids: TagId[];
    snippets: GtmSnippet[];
    entries: DataLayerEntry[];
    containers: GtmContainerSummary[];
    dataLayerNames: string[];
    methods: Method[];
    issues: Issue[];
}

/* ------------------------------------------------------------------ */
/* Whole scan                                                          */
/* ------------------------------------------------------------------ */

export interface BlockInfo {
    vendor: string;
    message: string;
}

export type UserAgentChoice = 'browser' | 'googlebot';

export interface Redirect {
    url: string;
    status: number;
}

/** How a URL scan's HTML was obtained. */
export interface FetchInfo {
    /** Which fetcher succeeded, e.g. "your proxy", "AllOrigins (public proxy)". */
    via: string;
    viaPublic: boolean;
    finalUrl: string;
    redirects: Redirect[];
    /** The user agent the site saw, when the fetcher lets us choose it. */
    fetchedAs?: UserAgentChoice;
    truncated: boolean;
    /** Failed attempts before the one that worked, e.g. "your proxy: timed out". */
    failedAttempts: string[];
}

/** Where pasted HTML's page URL came from (used to resolve relative links). */
export type PastedUrlSource = 'given' | 'canonical' | 'og:url' | 'none';

/* ------------------------------------------------------------------ */
/* Runtime capture (real browser)                                      */
/* ------------------------------------------------------------------ */

/** load: no consent step; before-consent / after-consent: cookie banner analysis; snapshot: initial scan. */
export type CapturePhase = 'load' | 'before-consent' | 'after-consent' | 'snapshot';

export interface RuntimePush {
    /** Milliseconds after navigation started (browser capture only). */
    t?: number;
    phase: CapturePhase;
    dataLayer: string;
    entry: DataLayerEntry;
}

export type ConsentValue = 'granted' | 'denied';

export interface HitEvent {
    name: string;
    /** Event parameters as the tag sent them (GA4 items decoded back into objects). */
    params: Record<string, unknown>;
    findings: Finding[];
}

/** A request a tag tried to send (captured and answered locally, never delivered). */
export interface TagHit {
    t?: number;
    phase: CapturePhase;
    vendor: string;
    /** Google tags carry Consent Mode state; others are judged by timing alone. */
    google: boolean;
    /** Measurement ID, pixel ID, conversion ID... */
    id?: string;
    url: string;
    method: string;
    page?: string;
    events: HitEvent[];
    consent?: { ad_storage?: ConsentValue; analytics_storage?: ConsentValue; gcs?: string; gcd?: string };
}

export interface RuntimeResult {
    source: 'browser';
    url: string;
    finalUrl?: string;
    capturedAt: string;
    elapsedMs?: number;
    fetchedAs?: UserAgentChoice;
    pushes: RuntimePush[];
    hits: TagHit[];
    consent?: { requested: boolean; clicked: boolean; cmp?: string; label?: string };
    /** Consent platform(s) detected from loaded scripts. */
    consentPlatforms: string[];
    /** Tags actually registered at runtime (window.google_tag_manager). */
    runtimeIds: string[];
    /** Third-party tools seen in loaded scripts or tag requests. */
    vendors: string[];
    /** Structured data present in the rendered DOM but not in the page source. */
    schemaAddedByJs: SchemaItem[];
    consentFindings: Finding[];
    methods: Method[];
    issues: Issue[];
    notes: string[];
}

export interface ScanResult {
    source: 'url' | 'paste';
    /** The scanned URL; for pasted HTML, the page URL if known, otherwise ''. */
    url: string;
    scannedAt: string;
    fetch?: FetchInfo;
    paste?: { urlSource: PastedUrlSource };
    httpStatus?: number;
    htmlBytes: number;
    blocked?: BlockInfo;
    schema: SchemaResult;
    tracking: TrackingResult;
    runtime?: RuntimeResult;
    /** All issues from every stage, errors first. */
    issues: Issue[];
}
