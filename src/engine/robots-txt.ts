/** Reads robots.txt the way Google does: the most specific group for the crawler, then the longest matching rule. */
import type { Issue, RobotsAccess } from './types';

interface Rule {
    allow: boolean;
    path: string;
}

/** Rules for each user agent, lower case. Groups naming the same agent are combined. */
export function parseRobotsTxt(text: string): Map<string, Rule[]> {
    const groups = new Map<string, Rule[]>();
    let agents: string[] = [];
    let readingAgents = false;
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
        const match = /^\s*([a-z-]+)\s*:\s*(.*)$/i.exec(raw.replace(/#.*$/, ''));
        if (!match) continue;
        const key = match[1].toLowerCase();
        const value = match[2].trim();
        if (key === 'user-agent') {
            if (!readingAgents) agents = [];
            readingAgents = true;
            const agent = value.toLowerCase();
            agents.push(agent);
            if (!groups.has(agent)) groups.set(agent, []);
        } else if (key === 'allow' || key === 'disallow') {
            readingAgents = false;
            // An empty Disallow allows everything.
            if (value) for (const agent of agents) groups.get(agent)!.push({ allow: key === 'allow', path: value });
        }
    }
    return groups;
}

/** Percent-encodes both sides the same way, so "/é" and "/%C3%A9" match. */
function encodePath(path: string): string {
    return path.replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c)).replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase());
}

/** `*` matches anything and a final `$` anchors the end. Avoids regular expressions, which a hostile file could make very slow. */
function matches(pattern: string, path: string): boolean {
    const anchored = pattern.endsWith('$');
    const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
    if (!path.startsWith(parts[0])) return false;
    let at = parts[0].length;
    for (let i = 1; i < parts.length; i++) {
        if (anchored && i === parts.length - 1) return path.length - parts[i].length >= at && path.endsWith(parts[i]);
        const next = path.indexOf(parts[i], at);
        if (next === -1) return false;
        at = next + parts[i].length;
    }
    return !anchored || at === path.length;
}

/** The rule that decides, or undefined when nothing matches (which means allowed). */
export function decidingRule(rules: Rule[], path: string): Rule | undefined {
    const target = encodePath(path);
    let best: Rule | undefined;
    for (const rule of rules) {
        if (!matches(encodePath(rule.path), target)) continue;
        if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
    }
    return best;
}

export function checkRobotsTxt(text: string, status: number, pageUrl: string): RobotsAccess {
    // Google treats a missing file as "allow everything", and a server error as "don't crawl for now".
    // A refusal may only apply to this scan, so it proves nothing about Google.
    if (status >= 500 || (status >= 400 && status !== 404 && status !== 410))
        return { status: 'unavailable', httpStatus: status, googlebot: true, adsbot: true };
    if (status >= 400 || /^\s*<(!doctype|html)/i.test(text)) return { status: 'missing', httpStatus: status, googlebot: true, adsbot: true };
    const url = new URL(pageUrl);
    const path = `${url.pathname}${url.search}`;
    const groups = parseRobotsTxt(text);
    const googlebot = decidingRule(groups.get('googlebot') ?? groups.get('*') ?? [], path);
    // AdsBot ignores rules for "*"; only a group that names it counts.
    const adsbot = decidingRule(groups.get('adsbot-google') ?? [], path);
    return {
        status: 'read',
        httpStatus: status,
        googlebot: googlebot?.allow ?? true,
        adsbot: adsbot?.allow ?? true,
        googlebotRule: googlebot && `${googlebot.allow ? 'Allow' : 'Disallow'}: ${googlebot.path}`,
        adsbotRule: adsbot && `${adsbot.allow ? 'Allow' : 'Disallow'}: ${adsbot.path}`,
    };
}

export function robotsIssues(robots: RobotsAccess, noindex: boolean): Issue[] {
    const issues: Issue[] = [];
    if (robots.status === 'unavailable') {
        issues.push({
            ruleId: 'seo/robots-unavailable',
            severity: robots.httpStatus >= 500 ? 'warning' : 'info',
            area: 'seo',
            message:
                robots.httpStatus >= 500
                    ? `robots.txt returned HTTP ${robots.httpStatus}. While that lasts, Google may stop crawling the whole site.`
                    : `The site refused this scan's request for robots.txt (HTTP ${robots.httpStatus}), so its rules weren't checked.`,
        });
    }
    if (!robots.googlebot) {
        issues.push({
            ruleId: 'seo/blocked-by-robots',
            severity: 'error',
            area: 'seo',
            message: `robots.txt stops Google crawling this page.${noindex ? " Google also can't see the page's noindex, so the address can still appear in results." : ''}`,
            location: 'robots.txt',
            snippet: robots.googlebotRule,
        });
    }
    if (!robots.adsbot) {
        issues.push({
            ruleId: 'ads/adsbot-blocked',
            severity: 'error',
            area: 'seo',
            message: 'robots.txt stops Google Ads checking this page (AdsBot-Google), so ads that link here can be disapproved or score poorly.',
            location: 'robots.txt',
            snippet: robots.adsbotRule,
        });
    }
    return issues;
}
