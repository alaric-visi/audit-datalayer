import type { Issue, Method, SchemaItem, SchemaResult } from './types';
import { plural } from './format';
import { isPlainObject, LineIndex, resolveUrl, truncate } from './html-utils';

const SCHEMA_URL = /^https?:\/\/(www\.)?schema\.org\//i;
const MAX_TEXT_VALUE = 300;

/** Extracts JSON-LD, microdata and RDFa from a parsed (inert) document. */
export function extractSchema(doc: Document, pageBaseUrl: string, lines: LineIndex): SchemaResult {
    const jsonLd = extractJsonLd(doc, lines);
    const microdata = extractMicrodata(doc, pageBaseUrl);
    const rdfa = extractRdfa(doc, pageBaseUrl);

    const items = [...jsonLd.items, ...microdata.items, ...rdfa.items];
    const issues = [...jsonLd.issues, ...microdata.issues, ...rdfa.issues];

    if (items.length === 0 && jsonLd.blocks === 0) {
        issues.push({
            ruleId: 'schema/none',
            severity: 'info',
            area: 'schema',
            message:
                "No structured data in the page source. Schema added by JavaScript (for example through GTM or a front-end framework) won't appear in this scan.",
        });
    }

    const methods: Method[] = [
        {
            name: 'JSON-LD',
            found: jsonLd.items.length > 0,
            details:
                jsonLd.blocks > 0
                    ? `${plural(jsonLd.items.length, 'entity', 'entities')} in ${plural(jsonLd.blocks, 'block')}${
                          jsonLd.invalid ? `, ${jsonLd.invalid} unparsable` : ''
                      }`
                    : undefined,
        },
        {
            name: 'Microdata',
            found: microdata.items.length > 0,
            details: microdata.items.length ? plural(microdata.items.length, 'item') : undefined,
        },
        {
            name: 'RDFa',
            found: rdfa.items.length > 0,
            details: rdfa.items.length ? plural(rdfa.items.length, 'item') : undefined,
        },
    ];

    return { items, methods, issues };
}

/** "https://schema.org/Product" → "Product"; also handles arrays and "schema:" prefixes. */
export function normalizeTypes(value: unknown): string[] {
    const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
    return list
        .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
        .map((t) =>
            t
                .trim()
                .replace(SCHEMA_URL, '')
                .replace(/^schema:/i, ''),
        );
}

/* ------------------------------------------------------------------ */
/* JSON-LD                                                             */
/* ------------------------------------------------------------------ */

export interface JsonParseOutcome {
    value?: unknown;
    /** What had to be fixed to parse it. Empty if it was valid JSON. */
    repairs: string[];
    /** True if the original text was not valid JSON (beyond a harmless wrapper). */
    invalid: boolean;
    error?: string;
    errorOffset?: number;
}

/**
 * Parses JSON-LD the way a forgiving reader would, and reports what was wrong.
 * Fixes: CDATA/comment wrappers, comments, trailing commas, raw control characters
 * inside strings, and several top-level objects in one block.
 */
export function parseJsonLenient(raw: string): JsonParseOutcome {
    const repairs: string[] = [];
    let text = raw.trim();
    const unwrapped = text
        .replace(/^(?:\/\/\s*)?<!\[CDATA\[/, '')
        .replace(/(?:\/\/\s*)?\]\]>$/, '')
        .replace(/^<!--/, '')
        .replace(/-->$/, '')
        .trim();
    if (unwrapped !== text) {
        repairs.push('removed a CDATA or HTML comment wrapper');
        text = unwrapped;
    }
    if (!text) return { repairs, invalid: false, error: 'The block is empty.' };

    try {
        return { value: JSON.parse(text), repairs, invalid: false };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const fixed = repairJson(text);
        try {
            const value = JSON.parse(fixed.output);
            return { value, repairs: [...repairs, ...fixed.repairs], invalid: true };
        } catch {
            return { repairs, invalid: true, error: message, errorOffset: errorOffsetFrom(message, text) };
        }
    }
}

function errorOffsetFrom(message: string, text: string): number | undefined {
    const pos = /position (\d+)/i.exec(message);
    if (pos) return Number(pos[1]);
    const lc = /line (\d+) column (\d+)/i.exec(message);
    if (lc) {
        const lineStarts = [0];
        for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
        const start = lineStarts[Number(lc[1]) - 1];
        return start === undefined ? undefined : start + Number(lc[2]) - 1;
    }
    return undefined;
}

function repairJson(text: string): { output: string; repairs: string[] } {
    const found = new Set<string>();
    let out = '';
    let inString = false;
    let escaped = false;
    let depth = 0;
    let topLevelValues = 0;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            if (escaped) {
                escaped = false;
                out += ch;
            } else if (ch === '\\') {
                escaped = true;
                out += ch;
            } else if (ch === '"') {
                inString = false;
                out += ch;
            } else if (ch.charCodeAt(0) < 0x20) {
                found.add('escaped raw line breaks or control characters inside strings');
                out += ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : ch === '\t' ? '\\t' : `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
            } else {
                out += ch;
            }
            continue;
        }

        if (ch === '/' && text[i + 1] === '/') {
            found.add('removed comments');
            while (i < text.length && text[i] !== '\n') i++;
            continue;
        }
        if (ch === '/' && text[i + 1] === '*') {
            found.add('removed comments');
            const end = text.indexOf('*/', i + 2);
            i = end === -1 ? text.length : end + 1;
            continue;
        }
        if (ch === ',') {
            let j = i + 1;
            while (j < text.length && /\s/.test(text[j])) j++;
            if (text[j] === '}' || text[j] === ']') {
                found.add('removed trailing commas');
                continue;
            }
            if (depth === 0) continue; // separator between top-level objects; re-added below
        }
        if (ch === '{' || ch === '[') {
            if (depth === 0) {
                if (topLevelValues > 0) out += ',';
                topLevelValues++;
            }
            depth++;
        } else if (ch === '}' || ch === ']') {
            depth--;
        } else if (ch === '"') {
            inString = true;
        }
        out += ch;
    }

    if (topLevelValues > 1) {
        found.add('wrapped several top-level objects in an array');
        out = `[${out}]`;
    }
    return { output: out, repairs: [...found] };
}

interface PartialResult {
    items: SchemaItem[];
    issues: Issue[];
}

function extractJsonLd(doc: Document, lines: LineIndex): PartialResult & { blocks: number; invalid: number } {
    const items: SchemaItem[] = [];
    const issues: Issue[] = [];
    let invalid = 0;

    const scripts = Array.from(doc.querySelectorAll('script')).filter(
        (el) => (el.getAttribute('type') ?? '').split(';')[0].trim().toLowerCase() === 'application/ld+json',
    );

    lines.reset();
    scripts.forEach((script, blockIndex) => {
        const raw = script.textContent ?? '';
        const offset = lines.locate(raw);
        const line = offset === undefined ? undefined : lines.lineAt(offset);
        const blockLabel = `JSON-LD block ${blockIndex + 1}`;
        const location = line ? `${blockLabel}, line ${line}` : blockLabel;
        const parsed = parseJsonLenient(raw);

        if (parsed.error && parsed.value === undefined) {
            if (!raw.trim()) {
                issues.push({ ruleId: 'schema/empty-block', severity: 'warning', area: 'schema', message: 'Empty JSON-LD block.', location });
                return;
            }
            invalid++;
            const at = parsed.errorOffset ?? 0;
            issues.push({
                ruleId: 'schema/invalid-json',
                severity: 'error',
                area: 'schema',
                message: `JSON-LD block isn't valid JSON and couldn't be repaired, so search engines will ignore it. Parser said: ${parsed.error}`,
                location,
                snippet: truncate(raw.trim().slice(Math.max(0, at - 60), at + 60), 140),
            });
            return;
        }

        if (parsed.invalid) {
            invalid++;
            issues.push({
                ruleId: 'schema/repaired-json',
                severity: 'error',
                area: 'schema',
                message: `JSON-LD block isn't valid JSON. Google Search Console will likely report it as unparsable. Shown here after repair (${parsed.repairs.join(', ')}).`,
                location,
            });
        } else if (parsed.repairs.length) {
            issues.push({
                ruleId: 'schema/untidy-json',
                severity: 'warning',
                area: 'schema',
                message: `JSON-LD block needed cleanup before parsing (${parsed.repairs.join(', ')}). Some parsers may reject it.`,
                location,
            });
        }

        const withLine = (label: string) => (line ? `${label}, line ${line}` : label);
        const nodes = [parsed.value].flat();
        nodes.forEach((node, nodeIndex) => {
            const nodeLabel = nodes.length > 1 ? `${blockLabel} › [${nodeIndex}]` : blockLabel;
            if (!isPlainObject(node)) {
                issues.push({
                    ruleId: 'schema/not-an-object',
                    severity: 'warning',
                    area: 'schema',
                    message: `JSON-LD contains a ${node === null ? 'null' : typeof node} value where an object was expected. It's ignored.`,
                    location: withLine(nodeLabel),
                });
                return;
            }

            const context = node['@context'];
            checkContext(context, withLine(nodeLabel), issues);

            const graph = node['@graph'];
            if (Array.isArray(graph)) {
                graph.forEach((entity, i) => {
                    const label = `${nodeLabel} › @graph[${i}]`;
                    if (!isPlainObject(entity)) {
                        issues.push({
                            ruleId: 'schema/not-an-object',
                            severity: 'warning',
                            area: 'schema',
                            message: 'Non-object entry in @graph is ignored.',
                            location: withLine(label),
                        });
                        return;
                    }
                    items.push(makeItem({ '@context': context, ...entity }, label, line, issues));
                });
            } else {
                items.push(makeItem(node, nodeLabel, line, issues));
            }
        });
    });

    return { items, issues, blocks: scripts.length, invalid };
}

function checkContext(context: unknown, location: string, issues: Issue[]): void {
    if (context === undefined) {
        issues.push({
            ruleId: 'schema/missing-context',
            severity: 'warning',
            area: 'schema',
            message: 'No @context, so search engines can\'t tell this uses schema.org. Add "@context": "https://schema.org".',
            location,
        });
    } else if (!JSON.stringify(context).toLowerCase().includes('schema.org')) {
        issues.push({
            ruleId: 'schema/other-context',
            severity: 'info',
            area: 'schema',
            message: `@context doesn't reference schema.org (${truncate(JSON.stringify(context), 60)}).`,
            location,
        });
    }
}

function makeItem(data: Record<string, unknown>, source: string, line: number | undefined, issues: Issue[]): SchemaItem {
    const types = normalizeTypes(data['@type']);
    const meaningfulKeys = Object.keys(data).filter((k) => k !== '@context' && k !== '@id');
    if (types.length === 0 && meaningfulKeys.length > 0) {
        issues.push({
            ruleId: 'schema/missing-type',
            severity: 'warning',
            area: 'schema',
            message: 'Entity has properties but no @type.',
            location: line ? `${source}, line ${line}` : source,
        });
    }
    return { data, type: 'json-ld', types, source, line };
}

/* ------------------------------------------------------------------ */
/* Microdata (per the WHATWG microdata algorithm)                      */
/* ------------------------------------------------------------------ */

const SRC_ELEMENTS = new Set(['audio', 'embed', 'iframe', 'img', 'source', 'track', 'video']);
const HREF_ELEMENTS = new Set(['a', 'area', 'link']);

function textValue(el: Element): string {
    return truncate(el.textContent ?? '', MAX_TEXT_VALUE);
}

function microdataValue(el: Element, base: string): string {
    const tag = el.tagName.toLowerCase();
    if (tag === 'meta') return el.getAttribute('content') ?? '';
    if (SRC_ELEMENTS.has(tag)) return resolveUrl(el.getAttribute('src') ?? '', base);
    if (HREF_ELEMENTS.has(tag)) return resolveUrl(el.getAttribute('href') ?? '', base);
    if (tag === 'object') return resolveUrl(el.getAttribute('data') ?? '', base);
    if (tag === 'data' || tag === 'meter') return el.getAttribute('value') ?? textValue(el);
    if (tag === 'time') return el.getAttribute('datetime') ?? textValue(el);
    // Not in the spec, but widely used (and read by Google): <span itemprop="price" content="19.99">
    if (el.hasAttribute('content')) return el.getAttribute('content') ?? '';
    return textValue(el);
}

/** Elements carrying properties of `root`, in tree order, honouring itemref. */
function microdataProperties(root: Element): Element[] {
    const doc = root.ownerDocument;
    const results: Element[] = [];
    const seen = new Set<Element>([root]);
    const pending: Element[] = [...Array.from(root.children)];
    for (const id of (root.getAttribute('itemref') ?? '').split(/\s+/).filter(Boolean)) {
        const ref = doc.getElementById(id);
        if (ref) pending.push(ref);
    }
    // Process as a stack (reversed) so results come out in document order.
    pending.reverse();
    while (pending.length) {
        const el = pending.pop()!;
        if (seen.has(el)) continue;
        seen.add(el);
        if ((el.getAttribute('itemprop') ?? '').trim()) results.push(el);
        if (!el.hasAttribute('itemscope')) {
            const kids = Array.from(el.children);
            for (let i = kids.length - 1; i >= 0; i--) pending.push(kids[i]);
        }
    }
    return results;
}

function addProperty(target: Record<string, unknown>, name: string, value: unknown): void {
    if (!(name in target)) target[name] = value;
    else if (Array.isArray(target[name])) (target[name] as unknown[]).push(value);
    else target[name] = [target[name], value];
}

function readMicrodataItem(el: Element, base: string, ancestors: Set<Element>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const itemtypes = (el.getAttribute('itemtype') ?? '').split(/\s+/).filter(Boolean);
    // Only the top-level item needs @context; nested items inherit it.
    if (ancestors.size === 0 && itemtypes.some((t) => SCHEMA_URL.test(t))) out['@context'] = 'https://schema.org';
    if (itemtypes.length) {
        const types = itemtypes.map((t) => (SCHEMA_URL.test(t) ? t.replace(SCHEMA_URL, '') : t));
        out['@type'] = types.length === 1 ? types[0] : types;
    }
    const itemid = el.getAttribute('itemid');
    if (itemid) out['@id'] = resolveUrl(itemid, base);

    const nextAncestors = new Set(ancestors).add(el);
    for (const prop of microdataProperties(el)) {
        const value = prop.hasAttribute('itemscope')
            ? nextAncestors.has(prop)
                ? '⟨circular reference⟩'
                : readMicrodataItem(prop, base, nextAncestors)
            : microdataValue(prop, base);
        for (const name of (prop.getAttribute('itemprop') ?? '').split(/\s+/).filter(Boolean)) {
            addProperty(out, name.replace(SCHEMA_URL, ''), value);
        }
    }
    return out;
}

function extractMicrodata(doc: Document, base: string): PartialResult {
    const items: SchemaItem[] = [];
    const issues: Issue[] = [];
    const topLevel = Array.from(doc.querySelectorAll('[itemscope]')).filter((el) => !el.hasAttribute('itemprop'));

    topLevel.forEach((el, index) => {
        const data = readMicrodataItem(el, base, new Set());
        const rawTypes = (el.getAttribute('itemtype') ?? '').split(/\s+/).filter(Boolean);
        const source = `Microdata item ${index + 1} <${el.tagName.toLowerCase()}>`;

        if (rawTypes.some((t) => /data-vocabulary\.org/i.test(t))) {
            issues.push({
                ruleId: 'schema/data-vocabulary',
                severity: 'warning',
                area: 'schema',
                message: 'Uses data-vocabulary.org, which Google no longer supports for rich results. Switch to schema.org.',
                location: source,
            });
        } else if (rawTypes.length === 0) {
            issues.push({
                ruleId: 'schema/missing-type',
                severity: 'warning',
                area: 'schema',
                message: 'itemscope without itemtype, so the item has no type.',
                location: source,
            });
        }

        items.push({ data, type: 'microdata', types: normalizeTypes(data['@type']), source });
    });

    return { items, issues };
}

/* ------------------------------------------------------------------ */
/* RDFa (Lite subset: vocab, prefix, typeof, property, resource)      */
/* ------------------------------------------------------------------ */

// Subset of the RDFa 1.1 initial context, plus Google's retired data-vocabulary.
const DEFAULT_PREFIXES: Record<string, string> = {
    schema: 'http://schema.org/',
    og: 'http://ogp.me/ns#',
    foaf: 'http://xmlns.com/foaf/0.1/',
    dc: 'http://purl.org/dc/terms/',
    dcterms: 'http://purl.org/dc/terms/',
    sioc: 'http://rdfs.org/sioc/ns#',
    skos: 'http://www.w3.org/2004/02/skos/core#',
    rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
    rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
    xsd: 'http://www.w3.org/2001/XMLSchema#',
    content: 'http://purl.org/rss/1.0/modules/content/',
    v: 'http://rdf.data-vocabulary.org/#',
};

interface RdfaContext {
    vocab?: string;
    prefixes: Record<string, string>;
}

function rdfaContext(el: Element): RdfaContext {
    const prefixes = { ...DEFAULT_PREFIXES };
    const chain: Element[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) chain.unshift(node);
    let vocab: string | undefined;
    for (const node of chain) {
        if (node.hasAttribute('vocab')) vocab = node.getAttribute('vocab') || undefined;
        const prefixAttr = node.getAttribute('prefix');
        if (prefixAttr) {
            const re = /([\w.-]+):\s+(\S+)/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(prefixAttr))) prefixes[m[1]] = m[2];
        }
        for (const attr of Array.from(node.attributes)) {
            if (attr.name.startsWith('xmlns:')) prefixes[attr.name.slice(6)] = attr.value;
        }
    }
    return { vocab, prefixes };
}

function expandTerm(term: string, ctx: RdfaContext): string {
    const colon = term.indexOf(':');
    if (colon > 0) {
        const prefix = term.slice(0, colon);
        if (prefix === 'http' || prefix === 'https') return term;
        if (ctx.prefixes[prefix]) return ctx.prefixes[prefix] + term.slice(colon + 1);
        return term;
    }
    return ctx.vocab ? ctx.vocab + term : term;
}

function shortName(expanded: string, original: string): string {
    return SCHEMA_URL.test(expanded) ? expanded.replace(SCHEMA_URL, '') : original;
}

function rdfaValue(el: Element, base: string): string {
    const tag = el.tagName.toLowerCase();
    if (el.hasAttribute('content')) return el.getAttribute('content') ?? '';
    if (el.hasAttribute('resource')) return resolveUrl(el.getAttribute('resource') ?? '', base);
    if (HREF_ELEMENTS.has(tag) && el.hasAttribute('href')) return resolveUrl(el.getAttribute('href') ?? '', base);
    if (SRC_ELEMENTS.has(tag) && el.hasAttribute('src')) return resolveUrl(el.getAttribute('src') ?? '', base);
    if (tag === 'time' && el.hasAttribute('datetime')) return el.getAttribute('datetime') ?? '';
    return textValue(el);
}

function readRdfaItem(el: Element, base: string, depth: number): Record<string, unknown> {
    const ctx = rdfaContext(el);
    const out: Record<string, unknown> = depth === 0 ? { '@context': 'https://schema.org' } : {};
    const types = (el.getAttribute('typeof') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((t) => shortName(expandTerm(t, ctx), t));
    if (types.length) out['@type'] = types.length === 1 ? types[0] : types;
    const id = el.getAttribute('resource') ?? el.getAttribute('about');
    if (id) out['@id'] = resolveUrl(id, base);

    const stack = Array.from(el.children).reverse();
    while (stack.length) {
        const node = stack.pop()!;
        const props = (node.getAttribute('property') ?? '').split(/\s+/).filter(Boolean);
        const startsItem = node.hasAttribute('typeof');
        if (props.length) {
            const value = startsItem ? (depth > 8 ? '⟨nested too deeply⟩' : readRdfaItem(node, base, depth + 1)) : rdfaValue(node, base);
            const nodeCtx = rdfaContext(node);
            for (const p of props) addProperty(out, shortName(expandTerm(p, nodeCtx), p), value);
        }
        if (!startsItem) {
            const kids = Array.from(node.children);
            for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
        }
    }
    return out;
}

function extractRdfa(doc: Document, base: string): PartialResult {
    const items: SchemaItem[] = [];
    const issues: Issue[] = [];
    const otherVocabularies = new Set<string>();
    let otherCount = 0;

    const typed = Array.from(doc.querySelectorAll('[typeof]')).filter(
        // Nested typed elements with a property are values of their parent, not separate items.
        (el) => !(el.hasAttribute('property') && el.parentElement?.closest('[typeof]')),
    );

    typed.forEach((el) => {
        const ctx = rdfaContext(el);
        const terms = (el.getAttribute('typeof') ?? '').split(/\s+/).filter(Boolean);
        const expanded = terms.map((t) => expandTerm(t, ctx));
        if (!expanded.some((t) => SCHEMA_URL.test(t))) {
            otherCount++;
            terms.forEach((t) => otherVocabularies.add(t.includes(':') ? t.split(':')[0] : t));
            if (expanded.some((t) => t.startsWith(DEFAULT_PREFIXES.v))) {
                issues.push({
                    ruleId: 'schema/data-vocabulary',
                    severity: 'warning',
                    area: 'schema',
                    message: 'RDFa uses data-vocabulary.org, which Google no longer supports for rich results. Switch to schema.org.',
                    location: `RDFa <${el.tagName.toLowerCase()} typeof="${truncate(terms.join(' '), 40)}">`,
                });
            }
            return;
        }
        const data = readRdfaItem(el, base, 0);
        items.push({
            data,
            type: 'rdfa',
            types: normalizeTypes(data['@type']),
            source: `RDFa item ${items.length + 1} <${el.tagName.toLowerCase()}>`,
        });
    });

    if (otherCount > 0) {
        issues.push({
            ruleId: 'schema/other-vocabulary',
            severity: 'info',
            area: 'schema',
            message: `${plural(otherCount, 'RDFa entity', 'RDFa entities')} use${otherCount === 1 ? 's' : ''} other vocabularies (${truncate(
                [...otherVocabularies].join(', '),
                60,
            )}), not schema.org. ${otherCount === 1 ? "It's" : "They're"} left out of the results.`,
        });
    }

    return { items, issues };
}
