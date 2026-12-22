import type { CapturedCookie, CapturePhase, ConsentOutcome, Redirect, UserAgentChoice } from '../shared/api-types';
import type { RuleId } from './rules';

export type { CapturePhase, UserAgentChoice };

export type Severity = 'error' | 'warning' | 'info';
export type LogLevel = 'info' | 'success' | 'warning' | 'error';
export type IssueArea = 'fetch' | 'seo' | 'schema' | 'tracking' | 'runtime';

/** A detection method shown as a status pill. */
export interface Method {
    name: string;
    found: boolean;
    details?: string;
}

/** A problem or observation worth showing the user. Often more useful than the data itself. */
export interface Issue {
    ruleId: RuleId;
    severity: Severity;
    area: IssueArea;
    message: string;
    /** Where it came from, e.g. "JSON-LD block 2, line 143". */
    location?: string;
    /** A short excerpt of the offending source. */
    snippet?: string;
    /** More specific than the rule's own link, e.g. the page for this rich result. */
    docsUrl?: string;
}

export interface LogEntry {
    timestamp: string;
    message: string;
    type: LogLevel;
}

/** One validation result attached to a schema item or dataLayer entry. */
export interface Finding {
    ruleId: RuleId;
    severity: Severity;
    message: string;
    /** Property path inside the item, e.g. "offers[0].price". */
    path?: string;
    /** Property paths to add, for schema/missing-* findings. */
    missing?: string[];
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

export interface SuggestedChange {
    path: string;
    /** page: stated elsewhere on the page; corrected: the value was there but malformed; placeholder: someone must fill it in. */
    from: 'page' | 'corrected' | 'placeholder';
}

/** Corrected JSON-LD to replace an entity with. */
export interface SchemaSuggestion {
    jsonLd: Record<string, unknown>;
    changes: SuggestedChange[];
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
    suggestion?: SchemaSuggestion;
}

export interface SchemaResult {
    items: SchemaItem[];
    /** A starting point when the page has no structured data but says what kind of page it is. */
    starter?: SchemaSuggestion;
    methods: Method[];
    issues: Issue[];
}

/* ------------------------------------------------------------------ */
/* Tracking                                                            */
/* ------------------------------------------------------------------ */

export type TagPlatform = 'Google Tag Manager' | 'Google Analytics 4' | 'Google tag' | 'Universal Analytics' | 'Google Ads' | 'Floodlight';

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
    /** Set for runtime captures, where the order of pushes to this dataLayer is known exactly. */
    sequence?: string;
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
    /** Exception triggers: conditions that stop the tag even when a trigger fires. */
    blockedBy: string[];
    paused: boolean;
    /** Consent types the tag is set to require ("additional consent" in GTM). Empty when none are. */
    consent: string[];
    /** For Google Ads conversion tags. */
    conversion?: Omit<AdsConversion, 'source'>;
}

export interface AdsConversion {
    /** AW-123456789 */
    id: string;
    label?: string;
    source: string;
    value?: string;
    currency?: string;
    transactionId?: string;
    /** Hashed customer details were attached. Only known for requests seen in the browser. */
    enhanced?: boolean;
}

export interface AdsSetup {
    conversions: AdsConversion[];
    /** What saves the ad click ID for later pages, if anything does. */
    clickStorage?: 'Conversion Linker' | 'Google tag';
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

/* ---- Page and indexing ---- */

export interface RobotsDirectives {
    meta: string[];
    header: string[];
    noindex: boolean;
    nofollow: boolean;
}

export interface PageEssentials {
    title?: string;
    titleCount: number;
    description?: string;
    descriptionCount: number;
    /** `href` as written, `url` resolved. */
    canonicals: Array<{ href: string; url: string; inHead: boolean }>;
    robots: RobotsDirectives;
    hreflang: Array<{ lang: string; href: string }>;
    h1: string[];
    headings: Array<{ level: number; text: string }>;
    lang?: string;
    viewport?: string;
    openGraph: Record<string, string>;
    twitter: Record<string, string>;
}

/** Facts the page states in its headings and meta tags. */
export interface PageFacts {
    type?: string;
    name?: string;
    description?: string;
    image?: string;
    url?: string;
    author?: string;
    datePublished?: string;
    dateModified?: string;
    price?: string;
    currency?: string;
    brand?: string;
}

/** What robots.txt says about this page. */
export interface RobotsAccess {
    status: 'read' | 'missing' | 'unavailable';
    httpStatus: number;
    googlebot: boolean;
    /** AdsBot-Google, which checks the landing pages of ads. */
    adsbot: boolean;
    googlebotRule?: string;
    adsbotRule?: string;
}

/** The page as served to Googlebot, compared with an ordinary visitor. */
export interface GooglebotComparison {
    /** Why the comparison couldn't be made. */
    failure?: string;
    differences: Array<{ label: string; visitor: string; googlebot: string }>;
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

export interface RuntimePush {
    /** Milliseconds after navigation started (browser capture only). */
    t?: number;
    phase: CapturePhase;
    dataLayer: string;
    entry: DataLayerEntry;
}

export type ConsentValue = 'granted' | 'denied';
export type ConsentSignal = 'ad_storage' | 'analytics_storage' | 'ad_user_data' | 'ad_personalization';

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
    consent?: Partial<Record<ConsentSignal, ConsentValue>> & {
        gcs?: string;
        gcd?: string;
        /** How each signal got its value, e.g. "denied by default, then granted". */
        history?: Partial<Record<ConsentSignal, string>>;
    };
}

/* ---- Consent test ---- */

export type ConsentState = 'none' | 'accept' | 'reject';

export interface ConsentCell {
    requests: number;
    /** For Google tags, the Consent Mode state they sent. "none" means they sent no state. */
    consent?: 'granted' | 'denied' | 'mixed' | 'none';
}

export interface ConsentColumn {
    state: ConsentState;
    /** False when the visit couldn't be made, e.g. the banner has no reject button. */
    ran: boolean;
    note?: string;
    /** Names of tracking cookies present at the end of the visit. */
    cookies: string[];
}

export interface ConsentComparison {
    columns: ConsentColumn[];
    rows: Array<{ vendor: string; google: boolean; cells: Record<ConsentState, ConsentCell> }>;
}

export interface ClickIdCheck {
    parameter: string;
    /** Still in the address after the server's redirects. */
    landed: boolean;
    /** Still there at the end of the visit. */
    kept: boolean;
    /** Set when a tag on the page should save it. `tested` is false if the consent banner went unanswered. */
    cookie?: { name: string; vendor: string; stored: boolean; tested: boolean };
}

export interface RuntimeResult {
    url: string;
    finalUrl?: string;
    capturedAt: string;
    elapsedMs?: number;
    fetchedAs?: UserAgentChoice;
    pushes: RuntimePush[];
    hits: TagHit[];
    consent?: ConsentOutcome;
    /** Consent platform(s) detected from loaded scripts. */
    consentPlatforms: string[];
    /** Tags actually registered at runtime (window.google_tag_manager). */
    runtimeIds: string[];
    /** Third-party tools seen in loaded scripts or tag requests. */
    vendors: string[];
    /** Structured data present in the rendered DOM but not in the page source. */
    schemaAddedByJs: SchemaItem[];
    consentFindings: Finding[];
    cookies: CapturedCookie[];
    /** The page's title, canonical and so on once JavaScript has run. */
    essentials?: PageEssentials;
    comparison?: ConsentComparison;
    clickIds?: ClickIdCheck[];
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
    ads: AdsSetup;
    essentials: PageEssentials;
    robots?: RobotsAccess;
    googlebot?: GooglebotComparison;
    runtime?: RuntimeResult;
    /** All issues from every stage, errors first. */
    issues: Issue[];
}
