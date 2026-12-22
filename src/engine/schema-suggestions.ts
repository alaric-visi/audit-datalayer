/**
 * Turns the structured data problems into corrected JSON-LD. Missing values come from the page where it
 * states them; anything else is a clearly marked placeholder, because guessed facts would be worse than none.
 */
import { isPlainObject, resolveUrl } from './html-utils';
import type { PageFacts, SchemaItem, SchemaSuggestion, SuggestedChange } from './types';

type Obj = Record<string, unknown>;

const DEFAULT_TYPES: Record<string, string> = {
    offers: 'Offer',
    author: 'Person',
    brand: 'Brand',
    reviewRating: 'Rating',
    location: 'Place',
    jobLocation: 'Place',
    address: 'PostalAddress',
    geo: 'GeoCoordinates',
    organizer: 'Organization',
    performer: 'Person',
    openingHoursSpecification: 'OpeningHoursSpecification',
    hiringOrganization: 'Organization',
    itemReviewed: 'REPLACE: what is reviewed, such as Product',
    mainEntity: 'Person',
};
/** Never suggested: they must come from real customers. */
const NEVER_INVENT = /^(review|aggregateRating)\b/;
/** Properties that hold an object, and what a useful one contains. */
const PARTS: Record<string, string[]> = {
    offers: ['price', 'priceCurrency', 'availability'],
    author: ['name'],
    location: ['name', 'address'],
    address: ['streetAddress', 'addressLocality', 'postalCode', 'addressCountry'],
    geo: ['latitude', 'longitude'],
    hiringOrganization: ['name'],
    jobLocation: ['address'],
    itemReviewed: ['name'],
    organizer: ['name'],
    performer: ['name'],
    openingHoursSpecification: ['dayOfWeek', 'opens', 'closes'],
};
/** Rich results about the page's main subject, which its title, image and price describe. */
const MAIN_FEATURES = new Set(['Product snippet', 'Merchant listing', 'Article', 'Recipe', 'Event', 'Job posting', 'Software app']);
const CURRENCY_SYMBOLS: Record<string, string> = { '£': 'GBP', '€': 'EUR' };
const URL_KEYS = new Set(['url', 'image', 'logo', 'thumbnailUrl', 'contentUrl', 'embedUrl', 'item']);
const PRICE_KEYS = new Set(['price', 'lowPrice', 'highPrice']);

const placeholder = (path: string) => `REPLACE: ${path.split('.').pop()}`;

function factFor(path: string, facts: PageFacts): string | number | undefined {
    const price = facts.price && /^\d+(\.\d+)?$/.test(facts.price) ? Number(facts.price) : undefined;
    const known: Partial<Record<string, string | number | undefined>> = {
        name: facts.name,
        headline: facts.name,
        title: facts.name,
        description: facts.description,
        image: facts.image,
        thumbnailUrl: facts.image,
        url: facts.url,
        datePublished: facts.datePublished,
        dateModified: facts.dateModified,
        'author.name': facts.author,
        'brand.name': facts.brand,
        'offers.price': price,
        'offers.priceCurrency': facts.currency,
    };
    return known[path];
}

/** Sets a dotted path in every place it is missing. References to other nodes are left alone. */
function fill(node: Obj, keys: string[], value: unknown): boolean {
    const [key, ...rest] = keys;
    const current = node[key];
    if (!rest.length) {
        if (current !== undefined && current !== null && current !== '') return false;
        node[key] = value;
        return true;
    }
    if (current === undefined || current === null || current === '') {
        const type = key === 'mainEntity' && node['@type'] === 'QAPage' ? 'Question' : DEFAULT_TYPES[key];
        const child: Obj = type ? { '@type': type } : {};
        fill(child, rest, value);
        node[key] = child;
        return true;
    }
    let changed = false;
    for (const child of Array.isArray(current) ? current : [current]) {
        if (isPlainObject(child) && !(typeof child['@id'] === 'string' && Object.keys(child).length <= 2)) changed = fill(child, rest, value) || changed;
    }
    return changed;
}

/** Rewrites values that have one clear correction: "£1,299.00" → 1299 and GBP, relative links → full ones. */
function repairValues(node: Obj, base: string, path: string, changes: SuggestedChange[]): void {
    for (const [key, value] of Object.entries(node)) {
        const here = path ? `${path}.${key}` : key;
        if (PRICE_KEYS.has(key) && typeof value === 'string') {
            const match = /^\s*([£€$])?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*$/.exec(value);
            if (match && (match[1] || match[2].includes(','))) {
                node[key] = Number(`${match[2].replace(/,/g, '')}${match[3] ?? ''}`);
                changes.push({ path: here, from: 'corrected' });
                const currency = CURRENCY_SYMBOLS[match[1] ?? ''];
                if (currency && !node.priceCurrency) {
                    node.priceCurrency = currency;
                    changes.push({ path: path ? `${path}.priceCurrency` : 'priceCurrency', from: 'corrected' });
                }
            }
        } else if (URL_KEYS.has(key) && typeof value === 'string' && base && /^(\/|\.\.?\/)/.test(value)) {
            node[key] = resolveUrl(value, base);
            changes.push({ path: here, from: 'corrected' });
        } else {
            for (const child of Array.isArray(value) ? value : [value]) if (isPlainObject(child)) repairValues(child, base, here, changes);
        }
    }
}

const isMain = (item: SchemaItem) => item.validation?.features.some((f) => MAIN_FEATURES.has(f.feature)) ?? false;

export function addSuggestions(items: SchemaItem[], facts: PageFacts, base: string): void {
    // With several products on a page, its title and price describe none of them.
    const single = items.filter(isMain).length === 1;
    for (const item of items) item.suggestion = suggestFix(item, single && isMain(item) ? facts : {}, base);
}

export function suggestFix(item: SchemaItem, facts: PageFacts, base: string): SchemaSuggestion | undefined {
    const features = (item.validation?.features ?? []).filter((f) => f.status !== 'retired');
    if (!features.length) return undefined;
    const data = structuredClone(item.data) as Obj;
    delete data['@context'];
    const changes: SuggestedChange[] = [];
    repairValues(data, base, '', changes);
    const missing = [
        ...new Set(features.flatMap((f) => f.findings.flatMap((x) => x.missing ?? [])).flatMap((p) => PARTS[p]?.map((part) => `${p}.${part}`) ?? [p])),
    ].filter((p) => !NEVER_INVENT.test(p));
    // Longer paths first, so "author.name" builds the author before "author" is considered.
    for (const path of missing.sort((a, b) => b.split('.').length - a.split('.').length)) {
        const fact = factFor(path, facts);
        if (fill(data, path.split('.'), fact ?? placeholder(path))) changes.push({ path, from: fact === undefined ? 'placeholder' : 'page' });
    }
    return changes.length ? { jsonLd: { '@context': 'https://schema.org', ...data }, changes } : undefined;
}

/** The kind of structured data the page calls for when it has none, judged by its Open Graph type. */
export const starterType = (facts: PageFacts): string | undefined =>
    facts.type === 'product' || facts.type === 'og:product' ? 'Product' : facts.type === 'article' ? 'Article' : undefined;
