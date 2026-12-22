/** Reads and checks what search engines use to index and show the page: title, canonical, robots, hreflang and so on. */
import { plural } from './format';
import { resolveUrl, truncate } from './html-utils';
import type { RuleId } from './rules';
import type { Issue, PageEssentials, PageFacts, RobotsDirectives, Severity } from './types';

const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
const isHttp = (url: string) => /^https?:\/\//i.test(url);

/* ------------------------------------------------------------------ */
/* Robots directives                                                   */
/* ------------------------------------------------------------------ */

/** Directives whose value follows a colon, so the word before it isn't a crawler's name. */
const VALUED = /^(max-snippet|max-image-preview|max-video-preview|unavailable_after)$/;

/**
 * Reads an X-Robots-Tag header: "noindex, googlebot: nofollow". A crawler name applies to everything
 * after it. Only rules for all crawlers or for Googlebot are kept.
 */
export function parseRobotsHeader(header: string | undefined): string[] {
    const found: string[] = [];
    let agent = '*';
    for (const part of (header ?? '').toLowerCase().split(',')) {
        let rule = part.trim();
        const named = /^([a-z0-9_-]+)\s*:\s*(.*)$/.exec(rule);
        if (named && !VALUED.test(named[1])) {
            agent = named[1];
            rule = named[2].trim();
        }
        if (rule && (agent === '*' || agent === 'googlebot')) found.push(rule);
    }
    return found;
}

const has = (rules: string[], name: 'noindex' | 'nofollow') => rules.includes(name) || rules.includes('none');

function readRobots(doc: Document, header: string | undefined): RobotsDirectives {
    const meta = [...doc.querySelectorAll('meta[name]')]
        .filter((m) => /^(robots|googlebot)$/i.test(m.getAttribute('name') ?? ''))
        .flatMap((m) =>
            clean(m.getAttribute('content'))
                .toLowerCase()
                .split(/\s*,\s*/),
        )
        .filter(Boolean);
    const fromHeader = parseRobotsHeader(header);
    const all = [...meta, ...fromHeader];
    return { meta, header: fromHeader, noindex: has(all, 'noindex'), nofollow: has(all, 'nofollow') };
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

/** Values from a Link header: `<https://example.com/>; rel="canonical"`. */
function headerLinks(header: string | undefined): Array<{ href: string; rel: string; hreflang?: string }> {
    return [...(header ?? '').matchAll(/<([^>]*)>([^<]*)/g)].map(([, href, params]) => ({
        href,
        rel: /rel\s*=\s*"?([^";,]+)/i.exec(params)?.[1].trim().toLowerCase() ?? '',
        hreflang: /hreflang\s*=\s*"?([^";,\s]+)/i.exec(params)?.[1],
    }));
}

export function readEssentials(doc: Document, base: string, headers: Record<string, string> = {}): PageEssentials {
    const metas = (name: string) =>
        [...doc.querySelectorAll('meta')]
            .filter((m) => (m.getAttribute('name') ?? m.getAttribute('property') ?? '').toLowerCase() === name)
            .map((m) => clean(m.getAttribute('content')))
            .filter(Boolean);
    const social = (prefix: string) =>
        Object.fromEntries(
            [...doc.querySelectorAll('meta')].flatMap((m) => {
                const key = (m.getAttribute('property') ?? m.getAttribute('name') ?? '').toLowerCase();
                const value = clean(m.getAttribute('content'));
                return key.startsWith(prefix) && value ? [[key, value] as const] : [];
            }),
        );
    // An SVG can have a <title> of its own.
    const titles = [...doc.querySelectorAll('title')].filter((t) => !t.closest('svg'));
    const links = headerLinks(headers.link);
    const canonicals = [...doc.querySelectorAll('link[rel~="canonical" i]')].map((l) => ({
        href: clean(l.getAttribute('href')),
        inHead: l.closest('head') !== null,
    }));
    return {
        title: titles.length ? clean(titles[0].textContent) : undefined,
        titleCount: titles.length,
        description: metas('description')[0],
        descriptionCount: metas('description').length,
        canonicals: [
            ...canonicals.map((c) => ({ ...c, url: resolveUrl(c.href, base) })),
            ...links.filter((l) => l.rel === 'canonical').map((l) => ({ href: l.href, inHead: true, url: resolveUrl(l.href, base) })),
        ],
        robots: readRobots(doc, headers['x-robots-tag']),
        hreflang: [
            ...[...doc.querySelectorAll('link[rel~="alternate" i][hreflang]')].map((l) => ({
                lang: clean(l.getAttribute('hreflang')),
                href: clean(l.getAttribute('href')),
            })),
            ...links.filter((l) => l.rel === 'alternate' && l.hreflang).map((l) => ({ lang: l.hreflang!, href: l.href })),
        ],
        h1: [...doc.querySelectorAll('h1')].map((h) => clean(h.textContent) || clean(h.querySelector('img[alt]')?.getAttribute('alt'))),
        headings: [...doc.querySelectorAll('h1, h2, h3')]
            .slice(0, 100)
            .map((h) => ({ level: Number(h.tagName[1]), text: truncate(clean(h.textContent), 120) })),
        lang: clean(doc.documentElement.getAttribute('lang')) || undefined,
        viewport: metas('viewport')[0],
        openGraph: social('og:'),
        twitter: social('twitter:'),
    };
}

/** Facts stated on the page that structured data can repeat. */
export function readFacts(doc: Document, essentials: PageEssentials, pageUrl: string, base: string): PageFacts {
    const meta = (...names: string[]) => {
        for (const name of names) {
            const el = [...doc.querySelectorAll('meta')].find((m) => (m.getAttribute('property') ?? m.getAttribute('name') ?? '').toLowerCase() === name);
            const value = clean(el?.getAttribute('content'));
            if (value) return value;
        }
        return undefined;
    };
    const image = meta('og:image', 'og:image:url', 'twitter:image');
    const author = meta('author', 'article:author');
    return {
        type: meta('og:type')?.toLowerCase(),
        name: essentials.h1.find(Boolean) ?? meta('og:title') ?? essentials.title,
        description: essentials.description ?? meta('og:description'),
        image: image && resolveUrl(image, base),
        url: essentials.canonicals[0]?.url ?? (pageUrl || undefined),
        author: author && !isHttp(author) ? author : undefined,
        datePublished: meta('article:published_time', 'og:article:published_time'),
        dateModified: meta('article:modified_time', 'og:updated_time'),
        price: meta('product:price:amount', 'og:price:amount'),
        currency: meta('product:price:currency', 'og:price:currency'),
        brand: meta('product:brand', 'og:brand'),
    };
}

/* ------------------------------------------------------------------ */
/* Checks                                                              */
/* ------------------------------------------------------------------ */

/** Ignores differences that rarely matter: the fragment and tracking parameters. */
function comparable(url: string): string {
    try {
        const u = new URL(url);
        u.hash = '';
        for (const key of [...u.searchParams.keys()]) if (/^(utm_|gclid|gbraid|wbraid|msclkid|fbclid)/.test(key)) u.searchParams.delete(key);
        return u.href;
    } catch {
        return url;
    }
}

const LANGUAGE = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i;

export function checkEssentials(e: PageEssentials, pageUrl: string): Issue[] {
    const issues: Issue[] = [];
    const add = (ruleId: RuleId, severity: Severity, message: string, snippet?: string) => issues.push({ ruleId, severity, area: 'seo', message, snippet });

    if (e.robots.noindex) {
        const where = [has(e.robots.header, 'noindex') && 'the X-Robots-Tag header', has(e.robots.meta, 'noindex') && 'a robots meta tag'].filter(Boolean);
        add('seo/noindex', 'error', `The page tells Google not to index it (noindex in ${where.join(' and ')}), so it won't appear in search results.`);
    } else if (e.robots.nofollow) {
        add('seo/nofollow', 'warning', 'The page tells Google not to follow any of its links (nofollow).');
    }

    if (!e.title) add('seo/title-missing', 'error', 'The page has no title.');
    else if (e.titleCount > 1) add('seo/title-repeated', 'warning', `The page has ${e.titleCount} title tags. Google may use either.`);
    if (e.title && e.title.length > 70)
        add('seo/title-long', 'info', `The title is ${e.title.length} characters, so Google will probably shorten it in results.`, truncate(e.title, 200));
    if (!e.description) add('seo/description-missing', 'warning', 'The page has no meta description, so Google picks its own text for the result.');
    else if (e.descriptionCount > 1) add('seo/description-repeated', 'warning', `The page has ${e.descriptionCount} meta descriptions.`);

    const canonicalUrls = new Set(e.canonicals.map((c) => c.url));
    if (!e.canonicals.length)
        add('seo/canonical-missing', 'info', 'The page has no canonical link, so Google decides which address to show if there are duplicates.');
    else if (canonicalUrls.size > 1)
        add('seo/canonical-conflict', 'error', `The page has different canonical links (${[...canonicalUrls].join(', ')}). Google may ignore them all.`);
    else {
        const [canonical] = e.canonicals;
        if (e.canonicals.every((c) => !c.inHead))
            add(
                'seo/canonical-in-body',
                'error',
                'The canonical link is outside the <head>, so Google ignores it. A tag that belongs in the body may be closing the <head> early.',
            );
        if (!isHttp(canonical.href)) add('seo/canonical-relative', 'warning', `The canonical link "${truncate(canonical.href, 80)}" isn't a full address.`);
        if (pageUrl && isHttp(canonical.url) && comparable(canonical.url) !== comparable(pageUrl))
            add(
                'seo/canonical-elsewhere',
                'warning',
                `The canonical link points to another address (${canonical.url}), so Google will probably show that one instead of this page.`,
            );
    }

    if (e.hreflang.length) {
        const invalid = e.hreflang.filter((h) => !LANGUAGE.test(h.lang) || /-uk$/i.test(h.lang));
        if (invalid.length)
            add(
                'seo/hreflang-invalid',
                'error',
                `Invalid hreflang ${invalid.length === 1 ? 'code' : 'codes'}: ${[...new Set(invalid.map((h) => h.lang || '(empty)'))].join(', ')}.`,
            );
        const relative = e.hreflang.filter((h) => !isHttp(h.href));
        if (relative.length) add('seo/hreflang-relative', 'warning', `${plural(relative.length, 'hreflang link')} without a full address.`);
        const here = [pageUrl, e.canonicals[0]?.url].filter(Boolean).map((u) => comparable(u!));
        if (here.length && !e.hreflang.some((h) => here.includes(comparable(h.href))))
            add('seo/hreflang-self', 'warning', "The hreflang links don't include this page itself, so Google may ignore the set.");
        const targets = new Map<string, Set<string>>();
        for (const h of e.hreflang) targets.set(h.lang.toLowerCase(), (targets.get(h.lang.toLowerCase()) ?? new Set()).add(h.href));
        const conflicting = [...targets].filter(([, urls]) => urls.size > 1).map(([lang]) => lang);
        if (conflicting.length) add('seo/hreflang-conflict', 'error', `More than one address for hreflang ${conflicting.join(', ')}.`);
    }

    if (!e.h1.some(Boolean)) add('seo/h1-missing', 'warning', 'The page has no main heading (h1) with text.');
    else if (e.h1.length > 1)
        add('seo/h1-several', 'info', `The page has ${e.h1.length} main headings (h1). Google can handle that, but one makes the topic clearer.`);
    if (!e.viewport) add('seo/viewport-missing', 'warning', 'The page has no viewport tag, so phones show a shrunken desktop layout.');
    if (!e.lang) add('seo/lang-missing', 'info', "The page doesn't state its language, which screen readers rely on.");
    const missingSocial = ['og:title', 'og:image'].filter((k) => !e.openGraph[k]);
    if (missingSocial.length) add('seo/social-missing', 'info', `No ${missingSocial.join(' or ')}, so shared links may look plain.`);
    else if (!isHttp(e.openGraph['og:image']))
        add('seo/social-image-relative', 'warning', "og:image isn't a full address, so social networks may not show it.");
    return issues;
}

/* ------------------------------------------------------------------ */
/* Comparing two versions of the page                                  */
/* ------------------------------------------------------------------ */

export interface EssentialDifference {
    label: string;
    before: string;
    after: string;
}

export function compareEssentials(a: PageEssentials, b: PageEssentials): EssentialDifference[] {
    const rows: Array<[string, (e: PageEssentials) => string]> = [
        ['Title', (e) => e.title ?? ''],
        ['Meta description', (e) => e.description ?? ''],
        ['Canonical', (e) => [...new Set(e.canonicals.map((c) => comparable(c.url)))].join(', ')],
        ['Indexing', (e) => (e.robots.noindex ? 'noindex' : 'indexable')],
        ['Main heading', (e) => e.h1.filter(Boolean).join(' | ')],
        ['hreflang', (e) => [...new Set(e.hreflang.map((h) => h.lang))].sort().join(', ')],
    ];
    return rows.flatMap(([label, read]) => {
        const [before, after] = [read(a), read(b)];
        return before === after ? [] : [{ label, before: truncate(before, 160) || '(none)', after: truncate(after, 160) || '(none)' }];
    });
}

const describe = (d: EssentialDifference) => `${d.label}: "${d.before}" → "${d.after}"`;

/** What JavaScript changes. `source` is read without headers here, because the rendered page has none. */
export function renderedChangeIssues(source: PageEssentials, rendered: PageEssentials): Issue[] {
    // The header applies to both, so only the meta tags are compared.
    const metaOnly = (e: PageEssentials): PageEssentials => ({ ...e, robots: { ...e.robots, noindex: has(e.robots.meta, 'noindex') } });
    const differences = compareEssentials(metaOnly(source), metaOnly(rendered));
    const indexing = differences.find((d) => d.label === 'Indexing');
    const rest = differences.filter((d) => d !== indexing);
    const issues: Issue[] = [];
    if (indexing) {
        issues.push({
            ruleId: 'seo/noindex-by-javascript',
            severity: 'error',
            area: 'seo',
            message:
                indexing.after === 'noindex'
                    ? 'JavaScript adds noindex, so Google will drop the page once it renders it.'
                    : 'The source says noindex and JavaScript removes it. Google may stop at the source and never see the change.',
        });
    }
    if (rest.length) {
        issues.push({
            ruleId: 'seo/changed-by-javascript',
            severity: rest.some((d) => d.label === 'Canonical') ? 'warning' : 'info',
            area: 'seo',
            message: `JavaScript changes what the source says. ${rest.map(describe).join('; ')}.`,
        });
    }
    return issues;
}
