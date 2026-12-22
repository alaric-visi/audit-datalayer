/**
 * Turns a scan into a client-ready report: a verdict, what to fix first and why it matters, then the detail.
 * The Report tab, the HTML download and the CSV, JSON and Markdown exports are all built from this one model.
 */
import { plural } from './format';
import { type Impact, IMPACTS, impactOf, RULES, type RuleId } from './rules';
import type { AdsConversion, ClickIdCheck, ConsentComparison, EligibilityStatus, PageEssentials, ScanResult, Severity } from './types';

export type Theme = 'search' | 'schema' | 'consent' | 'tracking';

export const THEMES: Record<Theme, string> = {
    search: 'Search and indexing',
    schema: 'Structured data',
    consent: 'Consent and privacy',
    tracking: 'Tracking and ads',
};

const themeOf = (ruleId: RuleId): Theme => {
    const prefix = ruleId.split('/')[0];
    if (prefix === 'seo' || prefix === 'fetch') return 'search';
    if (prefix === 'schema') return 'schema';
    return prefix === 'consent' || prefix === 'privacy' ? 'consent' : 'tracking';
};

/** Every occurrence of one kind of problem. */
export interface ReportFinding {
    ruleId: RuleId;
    title: string;
    severity: Severity;
    theme: Theme;
    impact: Impact;
    /** Why it matters, in a client's terms. */
    why: string;
    fix?: string;
    docs?: string;
    examples: Array<{ message: string; locations: string[] }>;
}

export interface Report {
    formatVersion: 1;
    page: string;
    scannedAt: string;
    headline: string;
    counts: Record<Severity, number>;
    themes: Array<{ theme: Theme; label: string; status: 'good' | 'attention' | 'problem' | 'unchecked'; text: string }>;
    fixFirst: ReportFinding[];
    findings: ReportFinding[];
    notes: ReportFinding[];
    /** What was looked at and what wasn't, so nobody reads silence as a pass. */
    checked: string[];
    notChecked: string[];
    details: {
        tags: Array<{ id: string; platform: string }>;
        tools: string[];
        conversions: AdsConversion[];
        richResults: Array<{ feature: string; status: EligibilityStatus; count: number }>;
        essentials?: Pick<PageEssentials, 'title' | 'description' | 'h1' | 'lang'> & { canonical?: string; indexable: boolean };
        consent?: ConsentComparison;
        clickIds?: ClickIdCheck[];
    };
}

const SEVERITY_WEIGHT: Record<Severity, number> = { error: 1_000, warning: 500, info: 0 };
const worst = (a: Severity, b: Severity) => (SEVERITY_WEIGHT[a] >= SEVERITY_WEIGHT[b] ? a : b);
const priority = (f: ReportFinding) => SEVERITY_WEIGHT[f.severity] + IMPACTS[f.impact].weight;

function groupFindings(result: ScanResult): ReportFinding[] {
    const groups = new Map<RuleId, ReportFinding>();
    for (const issue of result.issues) {
        const rule = RULES[issue.ruleId];
        const impact = impactOf(issue.ruleId);
        let group = groups.get(issue.ruleId);
        if (!group) {
            group = {
                ruleId: issue.ruleId,
                title: rule.title,
                severity: issue.severity,
                theme: themeOf(issue.ruleId),
                impact,
                why: IMPACTS[impact].text,
                fix: rule.fix,
                docs: issue.docsUrl ?? rule.docs,
                examples: [],
            };
            groups.set(issue.ruleId, group);
        }
        group.severity = worst(group.severity, issue.severity);
        const existing = group.examples.find((e) => e.message === issue.message);
        const example = existing ?? { message: issue.message, locations: [] };
        if (!existing) group.examples.push(example);
        if (issue.location && !example.locations.includes(issue.location)) example.locations.push(issue.location);
    }
    return [...groups.values()].sort((a, b) => priority(b) - priority(a));
}

function headlineFor(result: ScanResult, problems: number, improvements: number): string {
    if (result.blocked) return "The site blocked this scan, so the results don't describe the real page.";
    if (problems) {
        const rest = improvements ? ` and ${plural(improvements, 'improvement')} to consider` : '';
        return `This page has ${plural(problems, 'problem')} to fix${rest}.`;
    }
    return improvements ? `No serious problems found, and ${plural(improvements, 'improvement')} to consider.` : 'No problems found.';
}

export function buildReport(result: ScanResult): Report {
    const all = groupFindings(result);
    const findings = all.filter((f) => f.severity !== 'info');
    const counts = { error: 0, warning: 0, info: 0 };
    for (const f of all) counts[f.severity]++;
    const { runtime } = result;
    const comparison = runtime?.comparison;

    const themes = (Object.keys(THEMES) as Theme[]).map((theme): Report['themes'][number] => {
        const own = findings.filter((f) => f.theme === theme);
        const errors = own.filter((f) => f.severity === 'error').length;
        const label = THEMES[theme];
        if (errors) return { theme, label, status: 'problem', text: `${plural(errors, 'problem')} to fix` };
        if (own.length) return { theme, label, status: 'attention', text: `${plural(own.length, 'improvement')} to consider` };
        if (result.blocked || (theme === 'consent' && !runtime)) return { theme, label, status: 'unchecked', text: 'Not tested' };
        return { theme, label, status: 'good', text: 'No problems found' };
    });

    const checked = ['Page source: structured data, tags, dataLayer calls, title, canonical and indexing rules'];
    const notChecked: string[] = [];
    const note = (done: unknown, yes: string, no: string) => (done ? checked.push(yes) : notChecked.push(no));
    const decoded = result.tracking.containers.filter((c) => c.fetched && !c.error);
    if (decoded.length) checked.push(`Published Google Tag Manager containers: ${decoded.map((c) => c.containerId).join(', ')}`);
    note(result.robots && result.robots.status !== 'unavailable', 'robots.txt rules for Google Search and Google Ads', 'robots.txt');
    note(runtime, 'The page running in a real browser: dataLayer events, tag requests and cookies', 'What tags do when the page runs in a browser');
    const tested = comparison?.columns.filter((c) => c.ran).map((c) => ({ none: 'no choice', accept: 'accepted', reject: 'rejected' })[c.state]);
    note(tested && tested.length === 3, 'Cookie consent: no choice, accepted and rejected', 'Whether tags respect each cookie banner choice');
    note(runtime?.clickIds, 'Whether ad click IDs survive to the page', 'Whether ad click IDs survive to the page');
    note(result.googlebot && !result.googlebot.failure, 'What Googlebot is served compared with a visitor', 'What Googlebot is served compared with a visitor');
    notChecked.push('Page speed, other pages, later steps such as checkout, and whether data reached Google or other vendors');

    const features = new Map<string, { feature: string; status: EligibilityStatus; count: number }>();
    for (const item of result.schema.items) {
        for (const { feature, status } of item.validation?.features ?? []) {
            const row = features.get(`${feature}|${status}`) ?? { feature, status, count: 0 };
            row.count++;
            features.set(`${feature}|${status}`, row);
        }
    }
    const e = result.essentials;

    return {
        formatVersion: 1,
        page: result.fetch?.finalUrl ?? result.url,
        scannedAt: result.scannedAt,
        headline: headlineFor(result, counts.error, counts.warning),
        counts,
        themes,
        fixFirst: findings.slice(0, 5),
        findings,
        notes: all.filter((f) => f.severity === 'info'),
        checked,
        notChecked,
        details: {
            tags: result.tracking.ids.map(({ id, platform }) => ({ id, platform })),
            tools: [...new Set([...(runtime?.vendors ?? []), ...decoded.flatMap((c) => c.vendors), ...(runtime?.consentPlatforms ?? [])])].sort(),
            conversions: result.ads.conversions,
            richResults: [...features.values()].sort((a, b) => a.feature.localeCompare(b.feature)),
            essentials: result.blocked
                ? undefined
                : {
                      title: e.title,
                      description: e.description,
                      h1: e.h1.filter(Boolean),
                      lang: e.lang,
                      canonical: e.canonicals[0]?.url,
                      indexable: !e.robots.noindex,
                  },
            consent: comparison,
            clickIds: runtime?.clickIds,
        },
    };
}

/* ------------------------------------------------------------------ */
/* Wording shared by every format                                      */
/* ------------------------------------------------------------------ */

export const SEVERITY_LABEL: Record<Severity, string> = { error: 'Problem', warning: 'Improvement', info: 'Note' };
export const RICH_RESULT_LABEL: Record<EligibilityStatus, string> = {
    eligible: 'Eligible',
    warnings: 'Eligible, with warnings',
    invalid: 'Not eligible',
    retired: 'Retired by Google',
    limited: 'Limited use',
};
export const CONSENT_LABEL = { none: 'No choice made', accept: 'Cookies accepted', reject: 'Cookies rejected' } as const;

/** What one vendor did in one visit, e.g. "3 requests, consent denied". */
export function describeCell(comparison: ConsentComparison, row: ConsentComparison['rows'][number], state: keyof typeof CONSENT_LABEL): string {
    const cell = row.cells[state];
    if (!comparison.columns.find((c) => c.state === state)?.ran) return 'Not tested';
    if (!cell.requests) return 'Nothing sent';
    const consent = {
        granted: ', consent granted',
        denied: ', consent denied (no cookies)',
        mixed: ', consent partly granted',
        none: ', no consent state',
    };
    return `${plural(cell.requests, 'request')}${cell.consent ? consent[cell.consent] : ''}`;
}

export function reportFileName(report: Report, extension: string): string {
    let host = 'page';
    try {
        host = new URL(report.page).hostname.replace(/^www\./, '');
    } catch {
        /* pasted HTML without an address */
    }
    return `audit-${host}-${report.scannedAt.slice(0, 10)}.${extension}`;
}

/* ------------------------------------------------------------------ */
/* Exports                                                             */
/* ------------------------------------------------------------------ */

/**
 * Quotes a CSV cell. Text from the scanned page can end up here, and spreadsheets run cells that start
 * with these characters as formulas, so they get a leading apostrophe.
 */
function csvCell(value: string): string {
    const safe = /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
    return `"${safe.replace(/"/g, '""')}"`;
}

export function toCsv(report: Report): string {
    const rows = [['Severity', 'Area', 'Problem', 'Details', 'Where', 'Why it matters', 'How to fix it', 'Documentation', 'Rule', 'Page']];
    for (const f of [...report.findings, ...report.notes]) {
        for (const { message, locations } of f.examples) {
            rows.push([
                SEVERITY_LABEL[f.severity],
                THEMES[f.theme],
                f.title,
                message,
                locations.join('; '),
                f.severity === 'info' ? '' : f.why,
                f.fix ?? '',
                f.docs ?? '',
                f.ruleId,
                report.page,
            ]);
        }
    }
    // The byte order mark makes Excel read it as UTF-8.
    return `\uFEFF${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export const toJson = (report: Report): string => `${JSON.stringify({ tool: 'Audit DataLayer', ...report }, null, 2)}\n`;

/** Escapes text from the page so it can't add links, HTML or table cells. */
const md = (text: string) => text.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|~#]/g, '\\$&');

const mdTable = (head: string[], rows: string[][]) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

export function toMarkdown(report: Report): string {
    const { details } = report;
    const out: string[] = [
        '# Page audit',
        `**Page:** ${md(report.page || 'Pasted HTML')}  \n**Scanned:** ${report.scannedAt.slice(0, 10)}`,
        `## Summary\n\n${report.headline}`,
        mdTable(
            ['Area', 'Result'],
            report.themes.map((t) => [t.label, t.text]),
        ),
    ];
    if (report.fixFirst.length) {
        out.push('## Fix first', report.fixFirst.map((f, i) => `${i + 1}. **${md(f.title)}.** ${f.why}`).join('\n'));
    }
    for (const [theme, label] of Object.entries(THEMES)) {
        const own = report.findings.filter((f) => f.theme === theme);
        if (!own.length) continue;
        out.push(`## ${label}`);
        for (const f of own) {
            const examples = f.examples.map((e) => `- ${md(e.message)}${e.locations.length ? ` (${md(e.locations.join('; '))})` : ''}`);
            const parts = [`### ${SEVERITY_LABEL[f.severity]}: ${md(f.title)}`, ...(report.fixFirst.includes(f) ? [] : [f.why]), examples.join('\n')];
            if (f.fix) parts.push(`**To fix:** ${md(f.fix)}`);
            if (f.docs) parts.push(`[Google's documentation](${f.docs})`);
            out.push(parts.join('\n\n'));
        }
    }
    const { consent } = details;
    if (consent) {
        const states = ['none', 'accept', 'reject'] as const;
        const cookies = states.map((s) => {
            const column = consent.columns.find((c) => c.state === s)!;
            return column.ran ? md(column.cookies.join(', ') || 'None') : 'Not tested';
        });
        out.push(
            '## Cookie consent test',
            mdTable(
                ['', ...states.map((s) => CONSENT_LABEL[s])],
                [...consent.rows.map((r) => [md(r.vendor), ...states.map((s) => describeCell(consent, r, s))]), ['Tracking cookies', ...cookies]],
            ),
        );
    }
    if (details.tags.length)
        out.push(
            '## Tags found',
            mdTable(
                ['ID', 'Platform'],
                details.tags.map((t) => [md(t.id), t.platform]),
            ),
        );
    if (details.richResults.length)
        out.push(
            '## Rich results',
            mdTable(
                ['Type', 'Status', 'Items'],
                details.richResults.map((r) => [r.feature, RICH_RESULT_LABEL[r.status], String(r.count)]),
            ),
        );
    if (report.notes.length) out.push('## Other notes', report.notes.flatMap((f) => f.examples.map((e) => `- ${md(e.message)}`)).join('\n'));
    out.push(
        '## What was checked',
        report.checked.map((c) => `- ${md(c)}`).join('\n'),
        '**Not checked:**',
        report.notChecked.map((c) => `- ${md(c)}`).join('\n'),
    );
    return `${out.join('\n\n')}\n`;
}
