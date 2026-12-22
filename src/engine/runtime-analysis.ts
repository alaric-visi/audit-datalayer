/**
 * The browser capture, seen from the app:
 *  - fetchBrowserCapture(): asks the capture function to run the page in headless Chromium
 *  - analyzeRuntime(): validates events, audits consent, diffs structured data
 */
import type { CapturedCookie, CapturePhase, CaptureResult, ConsentChoice, UserAgentChoice } from '../shared/api-types';
import { consentPlatformsLoaded, vendorsLoaded } from '../shared/vendors';
import type { DataLayerEntry, Finding, Issue, Method, PageEssentials, RuntimePush, RuntimeResult, ScanResult, SchemaItem, TagHit } from './types';
import { FetcherError } from './fetchers';
import { formatTime, plural } from './format';
import { decodeHit, NO_EVENT_NAME } from './hit-decoding';
import { fetchText, isPlainObject, truncate } from './html-utils';
import { renderedChangeIssues } from './page-essentials';
import { ga4EventFindings, personalDataFindings, urlPersonalDataFindings, validateEntries } from './tracking-validation';

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

export async function fetchBrowserCapture(
    endpoint: string,
    url: string,
    options: { userAgent: UserAgentChoice; consent?: ConsentChoice; reload?: boolean; dataLayerNames: string[]; signal?: AbortSignal; timeoutMs?: number },
): Promise<CaptureResult> {
    const params = new URLSearchParams({
        url,
        ua: options.userAgent,
        names: options.dataLayerNames.join(','),
    });
    if (options.consent) params.set('consent', options.consent);
    if (options.reload) params.set('reload', '1');
    const res = await fetchText(`${endpoint}?${params}`, { signal: options.signal, timeoutMs: options.timeoutMs ?? 45_000 });
    let data: unknown;
    try {
        data = JSON.parse(res.text);
    } catch {
        if (res.status === 404) throw new FetcherError(`no capture function at ${endpoint} (deploy it, or run "netlify dev" locally)`);
        if (res.status === 429) throw new FetcherError('rate limit reached, wait a minute');
        if (res.status === 502 || res.status === 504)
            throw new FetcherError('the capture function timed out or crashed (Chromium may need more memory or time)');
        throw new FetcherError(`HTTP ${res.status} without a JSON body`);
    }
    if (isPlainObject(data) && isPlainObject(data.error))
        throw new FetcherError(String(data.error.message ?? 'capture failed'), true, String(data.error.code ?? ''));
    if (!isPlainObject(data) || !Array.isArray(data.pushes) || !Array.isArray(data.hits)) throw new FetcherError('unexpected response shape');
    return data as unknown as CaptureResult;
}

/* ------------------------------------------------------------------ */
/* Analysis                                                            */
/* ------------------------------------------------------------------ */

interface RuntimeInput {
    url: string;
    finalUrl?: string;
    capturedAt: string;
    elapsedMs?: number;
    fetchedAs?: UserAgentChoice;
    pushes: Array<{ t?: number; phase: CapturePhase; name: string; kind: 'push' | 'gtag' | 'initial'; data: unknown }>;
    hits: Array<{ t?: number; phase: CapturePhase; url: string; method: string; body?: string }>;
    consent?: RuntimeResult['consent'];
    runtimeIds: string[];
    scripts: string[];
    renderedHtml?: string;
    htmlTruncated?: boolean;
    cookies?: CapturedCookie[];
    notes: string[];
}

export function fromBrowserCapture(c: CaptureResult): RuntimeInput {
    const notes = [...c.errors];
    if (c.timedOut) notes.push('The capture hit its time limit, so slow tags may be missing.');
    if (c.htmlTruncated) notes.push('The rendered page was too large and was cut off.');
    if (c.blockedRequests)
        notes.push(`${plural(c.blockedRequests, 'request')} to private addresses or unusual ports ${c.blockedRequests === 1 ? 'was' : 'were'} blocked.`);
    return {
        url: c.requestedUrl,
        finalUrl: c.finalUrl,
        capturedAt: new Date().toISOString(),
        elapsedMs: c.elapsedMs,
        fetchedAs: c.fetchedAs,
        // The second page view only belongs in the consent comparison; here it would look like everything fired twice.
        pushes: c.pushes.filter((p) => p.phase !== 'next-page'),
        hits: c.hits.filter((h) => h.phase !== 'next-page'),
        consent: c.consent,
        runtimeIds: c.runtimeIds,
        scripts: c.scripts,
        renderedHtml: c.renderedHtml,
        htmlTruncated: c.htmlTruncated,
        cookies: c.cookies?.after ?? c.cookies?.before,
        notes,
    };
}

const PHASE_LABEL: Record<CapturePhase, string> = {
    load: 'page load',
    'before-consent': 'before consent',
    'after-consent': 'after consent',
    'next-page': 'next page view',
};

function toEntry(p: RuntimeInput['pushes'][number]): DataLayerEntry {
    const sequence = p.name;
    const source = `runtime, ${PHASE_LABEL[p.phase]}${p.t !== undefined ? ` (+${formatTime(p.t)})` : ''}`;
    if (p.kind === 'gtag' && Array.isArray(p.data)) {
        const args = p.data;
        const command = typeof args[0] === 'string' ? args[0] : '?';
        const shown = args
            .slice(0, command === 'event' || command === 'config' || command === 'consent' ? 2 : 1)
            .map((a) => (typeof a === 'string' ? `'${truncate(a, 40)}'` : '{…}'));
        return {
            kind: 'gtag',
            label: `gtag(${shown.join(', ')})`,
            event: command === 'event' && typeof args[1] === 'string' ? args[1] : undefined,
            data: args,
            dynamic: false,
            timing: 'load',
            source,
            sequence,
        };
    }
    return {
        kind: p.kind === 'initial' ? 'initial' : 'push',
        label: `${p.name}.push`,
        event: isPlainObject(p.data) && typeof p.data.event === 'string' ? p.data.event : undefined,
        data: p.data,
        dynamic: false,
        timing: 'load',
        source,
        sequence,
    };
}

function consentAudit(input: RuntimeInput, hits: TagHit[], pushes: RuntimePush[], platforms: string[]): Finding[] {
    const findings: Finding[] = [];
    const google = hits.filter((h) => h.google);

    // Consent Mode defaults must be in place before Google tags send anything.
    const firstDefault = pushes.find((p) => Array.isArray(p.entry.data) && p.entry.data[0] === 'consent' && p.entry.data[1] === 'default');
    const firstGoogleHit = google.find((h) => h.t !== undefined);
    if (firstDefault?.t !== undefined && firstGoogleHit?.t !== undefined && firstGoogleHit.t < firstDefault.t) {
        findings.push({
            ruleId: 'consent/hit-before-default',
            severity: 'error',
            message: `${firstGoogleHit.vendor} sent data at +${formatTime(firstGoogleHit.t)}, before the Consent Mode default at +${formatTime(firstDefault.t)}.`,
        });
    }
    if (google.length && google.every((h) => !h.consent)) {
        findings.push({
            ruleId: 'consent/inactive',
            severity: 'warning',
            message: 'Google tag requests carry no Consent Mode state (gcs), so Consent Mode looks inactive.',
        });
    }

    const missingV2 = google.some((h) => h.consent?.history?.ad_storage && !(h.consent.ad_user_data && h.consent.ad_personalization));
    if (missingV2) {
        findings.push({
            ruleId: 'consent/missing-v2',
            severity: 'warning',
            message:
                'Google tags were sent storage consent but not ad_user_data and ad_personalization, which Google requires for ads to visitors in the EEA and UK.',
        });
    }

    if (!input.consent?.requested) return findings;
    const before = hits.filter((h) => h.phase === 'before-consent');
    const after = hits.filter((h) => h.phase === 'after-consent');

    if (!input.consent.clicked) {
        findings.push({
            ruleId: 'consent/banner-not-answered',
            severity: 'info',
            message: platforms.length
                ? `${platforms.join(', ')} loaded, but its accept button couldn't be clicked (it may sit in an iframe). Everything here ran before any consent choice.`
                : 'No consent banner was found, so everything here ran without a consent choice.',
        });
        if (platforms.length) {
            for (const [vendor, count] of countBy(before.filter((h) => !h.google))) {
                findings.push({
                    ruleId: 'consent/vendor-before-choice',
                    severity: 'warning',
                    message: `${vendor} sent ${plural(count, 'request')} while the consent banner was unanswered.`,
                });
            }
        }
        return findings;
    }

    for (const [vendor, count] of countBy(before.filter((h) => !h.google))) {
        findings.push({
            ruleId: 'consent/vendor-before-choice',
            severity: 'warning',
            message: `${vendor} sent ${plural(count, 'request')} before the visitor accepted cookies.`,
        });
    }
    const googleBefore = before.filter((h) => h.google);
    const granted = googleBefore.filter((h) => h.consent?.analytics_storage === 'granted' || h.consent?.ad_storage === 'granted');
    const denied = googleBefore.filter((h) => h.consent && h.consent.analytics_storage === 'denied' && h.consent.ad_storage === 'denied');
    const unsignalled = googleBefore.filter((h) => !h.consent);
    if (granted.length)
        findings.push({
            ruleId: 'consent/granted-too-early',
            severity: 'warning',
            message: `${plural(granted.length, 'Google tag request')} claimed consent was granted before the visitor chose.`,
        });
    if (unsignalled.length)
        findings.push({
            ruleId: 'consent/no-state-before-choice',
            severity: 'warning',
            message: `${plural(unsignalled.length, 'Google tag request')} went out before consent with no Consent Mode state.`,
        });
    if (denied.length) {
        findings.push({
            ruleId: 'consent/cookieless-pings',
            severity: 'info',
            message: `${plural(denied.length, 'Google tag request')} went out before consent with storage denied. That's Consent Mode's cookieless pings, expected in advanced mode.`,
        });
    }

    const update = pushes.some(
        (p) => p.phase === 'after-consent' && Array.isArray(p.entry.data) && p.entry.data[0] === 'consent' && p.entry.data[1] === 'update',
    );
    const consentInHits = after.some((h) => h.consent?.analytics_storage === 'granted' || h.consent?.ad_storage === 'granted');
    if (google.length && !update && !consentInHits) {
        findings.push({
            ruleId: 'consent/no-update',
            severity: 'warning',
            message: 'No Consent Mode update followed the click, so Google tags may keep running as if consent were denied.',
        });
    }
    if (!after.length && !pushes.some((p) => p.phase === 'after-consent')) {
        findings.push({
            ruleId: 'consent/nothing-after-accept',
            severity: 'info',
            message: 'Nothing new happened after accepting. Tags may wait for the next page view, or the click didn’t register.',
        });
    } else if (after.length) {
        findings.push({
            ruleId: 'consent/fired-after-accept',
            severity: 'info',
            message: `After accepting: ${[...countBy(after)].map(([v, n]) => `${v} (${n})`).join(', ')}.`,
        });
    }
    return findings;
}

function countBy(hits: TagHit[]): Map<string, number> {
    const m = new Map<string, number>();
    for (const h of hits) m.set(h.vendor, (m.get(h.vendor) ?? 0) + 1);
    return m;
}

const schemaKey = (item: SchemaItem) =>
    `${item.types.join('/')}|${String(item.data['@id'] ?? item.data.name ?? item.data.headline ?? JSON.stringify(item.data).slice(0, 200))}`;

/**
 * Builds the Runtime tab. `analyze` is analyzeHtml (passed in to avoid a circular import).
 * When a static scan of the same URL exists, the rendered DOM is diffed against it.
 */
export async function analyzeRuntime(
    input: RuntimeInput,
    staticResult: ScanResult | undefined,
    analyze?: (html: string, url: string) => Promise<{ schema: { items: SchemaItem[] }; essentials: PageEssentials }>,
): Promise<RuntimeResult> {
    const issues: Issue[] = [];
    const where = (phase: CapturePhase, t?: number) => `runtime, ${PHASE_LABEL[phase]}${t !== undefined ? ` (+${formatTime(t)})` : ''}`;

    /* dataLayer pushes */
    const pushes: RuntimePush[] = input.pushes.map((p) => ({ t: p.t, phase: p.phase, dataLayer: p.name, entry: toEntry(p) }));
    const validated = validateEntries(
        pushes.map((p) => p.entry),
        'runtime',
    );
    issues.push(...validated.issues);

    /* tag requests */
    const hits = input.hits.map(decodeHit);
    for (const hit of hits) {
        for (const event of hit.events) {
            if (hit.vendor.startsWith('Google Analytics 4') && event.name !== NO_EVENT_NAME) event.findings.push(...ga4EventFindings(event.name, event.params));
            event.findings.push(...personalDataFindings(event.params).findings);
        }
        if (hit.page) {
            const pagePii = urlPersonalDataFindings(hit.page, 'error');
            if (pagePii.length && hit.events[0]) hit.events[0].findings.push(...pagePii);
        }
        for (const event of hit.events) {
            for (const f of event.findings) {
                issues.push({
                    ruleId: f.ruleId,
                    severity: f.severity,
                    area: 'runtime',
                    message: `${hit.vendor} "${event.name}": ${f.message}`,
                    location: where(hit.phase, hit.t),
                });
            }
        }
    }

    /* tools and consent */
    const allUrls = [...input.scripts, ...input.hits.map((h) => h.url)];
    const consentPlatforms = consentPlatformsLoaded(allUrls);
    if (input.consent?.cmp && input.consent.cmp !== 'Unrecognised banner' && !consentPlatforms.includes(input.consent.cmp))
        consentPlatforms.push(input.consent.cmp);
    const vendors = [...new Set([...vendorsLoaded(allUrls), ...hits.map((h) => h.vendor)])];
    const consentFindings = consentAudit(input, hits, pushes, consentPlatforms);
    for (const f of consentFindings) issues.push({ ruleId: f.ruleId, severity: f.severity, area: 'runtime', message: f.message, location: 'Consent' });

    /* tags loaded vs page source */
    if (staticResult) {
        const staticIds = new Set(staticResult.tracking.ids.map((t) => t.id));
        const extra = input.runtimeIds.filter((id) => !staticIds.has(id));
        if (extra.length) {
            issues.push({
                ruleId: 'runtime/unexpected-tag',
                severity: 'info',
                area: 'runtime',
                message: `Loaded at runtime but not in the page source: ${extra.join(', ')}. Another tag or script added ${extra.length === 1 ? 'it' : 'them'}.`,
            });
        }
        const loaded = new Set(input.runtimeIds);
        const missing = [...staticIds].filter((id) => /^(GTM|G|GT)-/.test(id) && !loaded.has(id));
        if (missing.length && input.runtimeIds.length) {
            issues.push({
                ruleId: 'runtime/tag-not-loaded',
                severity: 'info',
                area: 'runtime',
                message: `In the page source but never loaded in the browser: ${missing.join(', ')}. They may be blocked until consent, conditional or broken.`,
            });
        }
    }

    /* what JavaScript changes */
    let schemaAddedByJs: SchemaItem[] = [];
    let essentials: PageEssentials | undefined;
    if (staticResult && input.renderedHtml && analyze) {
        const rendered = await analyze(input.renderedHtml, input.finalUrl ?? input.url);
        essentials = rendered.essentials;
        if (!input.htmlTruncated && !staticResult.blocked) issues.push(...renderedChangeIssues(staticResult.essentials, essentials));
        const existing = new Set(staticResult.schema.items.map(schemaKey));
        schemaAddedByJs = rendered.schema.items.filter((item) => !existing.has(schemaKey(item)));
        if (schemaAddedByJs.length) {
            issues.push({
                ruleId: 'schema/added-by-javascript',
                severity: 'warning',
                area: 'runtime',
                message: `${plural(schemaAddedByJs.length, 'structured data entity', 'structured data entities')} only exist${schemaAddedByJs.length === 1 ? 's' : ''} after JavaScript runs (${schemaAddedByJs.map((i) => i.types.join('/') || 'untyped').join(', ')}). Google can render JavaScript, but markup in the initial HTML is picked up faster and more reliably.`,
            });
        }
    }

    for (const note of input.notes) issues.push({ ruleId: 'runtime/capture-note', severity: 'info', area: 'runtime', message: note });

    const methods: Method[] = [
        { name: 'Runtime pushes', found: pushes.length > 0, details: pushes.length ? String(pushes.length) : undefined },
        { name: 'Tag requests', found: hits.length > 0, details: hits.length ? `${hits.length} from ${plural(countBy(hits).size, 'vendor')}` : undefined },
        ...(input.consent?.requested
            ? [
                  {
                      name: 'Consent banner',
                      found: input.consent.clicked,
                      details: input.consent.clicked ? `${input.consent.cmp ?? 'found'}, accepted` : 'not clicked',
                  },
              ]
            : []),
        { name: 'Tags loaded', found: input.runtimeIds.length > 0, details: input.runtimeIds.length ? input.runtimeIds.join(', ') : undefined },
    ];

    return {
        url: input.url,
        finalUrl: input.finalUrl,
        capturedAt: input.capturedAt,
        elapsedMs: input.elapsedMs,
        fetchedAs: input.fetchedAs,
        pushes,
        hits,
        consent: input.consent,
        consentPlatforms,
        runtimeIds: input.runtimeIds,
        vendors,
        schemaAddedByJs,
        consentFindings,
        cookies: input.cookies ?? [],
        essentials,
        methods,
        issues,
        notes: input.notes,
    };
}
