/**
 * Minimal helpers for reading JavaScript without executing it.
 * Scraped code is never passed to eval() or new Function(): we parse it into a syntax tree
 * with acorn and only read literal values out of that tree.
 */
import { truncate } from './html-utils';

type Acorn = typeof import('acorn');

export interface JsNode {
    type: string;
    start: number;
    end: number;
    loc?: { start: { line: number; column: number } };
    [key: string]: unknown;
}

let acornPromise: Promise<Acorn> | null = null;

/** acorn is ~30 KB gzipped, so it's loaded only when a scan needs it. */
export function loadAcorn(): Promise<Acorn> {
    if (!acornPromise) acornPromise = import('acorn');
    return acornPromise;
}

export function parseScript(acorn: Acorn, code: string): JsNode | null {
    for (const sourceType of ['script', 'module'] as const) {
        try {
            return acorn.parse(code, {
                ecmaVersion: 'latest',
                sourceType,
                locations: true,
                allowReturnOutsideFunction: true,
                allowAwaitOutsideFunction: true,
                allowHashBang: true,
            }) as unknown as JsNode;
        } catch {
            // try the other source type
        }
    }
    return null;
}

export function parseExpression(acorn: Acorn, code: string): JsNode | null {
    try {
        return acorn.parseExpressionAt(code, 0, { ecmaVersion: 'latest' }) as unknown as JsNode;
    } catch {
        return null;
    }
}

export function isNode(value: unknown): value is JsNode {
    return typeof value === 'object' && value !== null && typeof (value as JsNode).type === 'string';
}

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const LOAD_EVENTS = new Set(['DOMContentLoaded', 'load', 'readystatechange']);

export function isFunctionNode(node: JsNode): boolean {
    return FUNCTION_TYPES.has(node.type);
}

/**
 * Visits every node in document order (iteratively, so deeply nested minified code can't overflow
 * the stack). `deferred` is true when the node sits inside a function that doesn't run on page load:
 * IIFEs and DOMContentLoaded/load listeners count as running on load; anything else (click handlers,
 * named functions) is deferred because it only runs if something calls it.
 */
export function walk(root: JsNode, visit: (node: JsNode, deferred: boolean) => void): void {
    const runsOnLoad = new WeakSet<JsNode>();
    const stack: Array<[JsNode, boolean]> = [[root, false]];

    while (stack.length) {
        const [node, deferred] = stack.pop()!;
        visit(node, deferred);

        if (node.type === 'CallExpression') markImmediateFunctions(node, runsOnLoad);
        const childDeferred = deferred || (isFunctionNode(node) && !runsOnLoad.has(node));

        const children: JsNode[] = [];
        for (const key of Object.keys(node)) {
            if (key === 'loc' || key === 'type' || key === 'start' || key === 'end') continue;
            const value = node[key];
            if (Array.isArray(value)) {
                for (const item of value) if (isNode(item)) children.push(item);
            } else if (isNode(value)) {
                children.push(value);
            }
        }
        for (let i = children.length - 1; i >= 0; i--) stack.push([children[i], childDeferred]);
    }
}

function markImmediateFunctions(call: JsNode, runsOnLoad: WeakSet<JsNode>): void {
    const callee = call.callee as JsNode;
    // (function(){ ... })()  and  !function(){ ... }()
    if (isFunctionNode(callee)) runsOnLoad.add(callee);
    // (function(){ ... }).call(this)
    if (callee.type === 'MemberExpression') {
        const object = callee.object as JsNode;
        const prop = propertyName(callee);
        if ((prop === 'call' || prop === 'apply') && isFunctionNode(object)) runsOnLoad.add(object);
        // document.addEventListener('DOMContentLoaded', function(){ ... })
        const args = call.arguments as JsNode[];
        if (prop === 'addEventListener' && args.length >= 2) {
            const eventArg = args[0];
            if (eventArg.type === 'Literal' && LOAD_EVENTS.has(String(eventArg.value)) && isFunctionNode(args[1])) {
                runsOnLoad.add(args[1]);
            }
        }
    }
}

/** Name of a member expression's property: a.b → "b", a["b"] → "b". */
export function propertyName(member: JsNode): string | undefined {
    const prop = member.property as JsNode;
    if (!member.computed && prop.type === 'Identifier') return prop.name as string;
    if (prop.type === 'Literal' && typeof prop.value === 'string') return prop.value;
    return undefined;
}

export interface LiteralValue {
    value: unknown;
    /** True if any part could only be known at runtime. */
    dynamic: boolean;
}

/**
 * Converts an expression node to a JSON-friendly value. Literal parts are kept as-is;
 * anything computed at runtime becomes a "⟨source⟩" placeholder string.
 */
export function astToValue(node: JsNode, code: string): LiteralValue {
    let dynamic = false;
    const placeholder = (n: JsNode) => {
        dynamic = true;
        return `⟨${truncate(code.slice(n.start, n.end), 60)}⟩`;
    };

    const convert = (n: JsNode): unknown => {
        switch (n.type) {
            case 'Literal': {
                if (n.regex) {
                    const re = n.regex as { pattern: string; flags: string };
                    return `/${re.pattern}/${re.flags}`;
                }
                return typeof n.value === 'bigint' ? String(n.value) : n.value;
            }
            case 'TemplateLiteral': {
                const quasis = n.quasis as JsNode[];
                if ((n.expressions as JsNode[]).length === 0) {
                    return (quasis[0].value as { cooked: string | null }).cooked ?? '';
                }
                return placeholder(n);
            }
            case 'ObjectExpression': {
                const out: Record<string, unknown> = {};
                for (const prop of n.properties as JsNode[]) {
                    if (prop.type === 'SpreadElement') {
                        out[`...${truncate(code.slice((prop.argument as JsNode).start, (prop.argument as JsNode).end), 40)}`] =
                            placeholder(prop);
                        continue;
                    }
                    const keyNode = prop.key as JsNode;
                    let key: string;
                    if (prop.computed) {
                        dynamic = true;
                        key = `[${truncate(code.slice(keyNode.start, keyNode.end), 40)}]`;
                    } else if (keyNode.type === 'Identifier') {
                        key = keyNode.name as string;
                    } else {
                        key = String(keyNode.value);
                    }
                    if (prop.kind === 'get' || prop.kind === 'set') {
                        out[key] = `⟨${prop.kind}ter⟩`;
                    } else {
                        out[key] = convert(prop.value as JsNode);
                    }
                }
                return out;
            }
            case 'ArrayExpression':
                return (n.elements as (JsNode | null)[]).map((el) =>
                    el === null ? null : el.type === 'SpreadElement' ? placeholder(el) : convert(el)
                );
            case 'UnaryExpression': {
                const arg = n.argument as JsNode;
                if (arg.type === 'Literal') {
                    if (n.operator === '-' && typeof arg.value === 'number') return -arg.value;
                    if (n.operator === '+' && typeof arg.value === 'number') return arg.value;
                    // Minifiers write true/false as !0/!1
                    if (n.operator === '!') return !arg.value;
                    if (n.operator === 'void') return null;
                }
                return placeholder(n);
            }
            case 'Identifier':
                return n.name === 'undefined' ? null : placeholder(n);
            case 'FunctionExpression':
            case 'ArrowFunctionExpression':
                return '⟨function⟩';
            default:
                return placeholder(n);
        }
    };

    const value = convert(node);
    return { value, dynamic };
}
