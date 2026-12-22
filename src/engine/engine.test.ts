// @vitest-environment jsdom
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FetchedPage, Fetcher } from './fetchers';
import { RULES } from './rules';
import { scanUrl } from './scan';

const page = (text: string, status = 200): FetchedPage => ({ text, status, ok: status < 400, redirects: [], truncated: false, via: 'test', viaPublic: false });
const container = (version: number) => `var data = {"resource":{"version":"${version}","macros":[],"tags":[],"predicates":[],"rules":[]}}; ${' '.repeat(10)}`;
const html = ['GTM-AAAA111', 'GTM-BBBB222', 'GTM-CCCC333'].map((id) => `<script src="https://www.googletagmanager.com/gtm.js?id=${id}"></script>`).join('');

describe('container downloads', () => {
    it('run together, keep page order and survive one failing', async () => {
        let active = 0;
        let most = 0;
        const delays: Record<string, number> = { 'GTM-AAAA111': 60, 'GTM-BBBB222': 30, 'GTM-CCCC333': 5 };
        const fetcher: Fetcher = {
            label: 'test',
            isPublic: false,
            async fetch(url) {
                const id = new URL(url).searchParams.get('id');
                if (!id) return page(html);
                most = Math.max(most, ++active);
                await new Promise((r) => setTimeout(r, delays[id]));
                active--;
                return id === 'GTM-BBBB222' ? page('', 404) : page(container(delays[id]));
            },
        };
        const { tracking } = await scanUrl('https://shop.test/', { fetchers: [fetcher] });
        expect(most).toBe(3);
        expect(tracking.containers.map((c) => [c.containerId, c.version, c.error])).toEqual([
            ['GTM-AAAA111', '60', undefined],
            ['GTM-BBBB222', undefined, "Couldn't download GTM-BBBB222: container not found (unpublished or removed)"],
            ['GTM-CCCC333', '5', undefined],
        ]);
    });

    it('stop when the scan is cancelled', async () => {
        const cancel = new AbortController();
        const fetcher: Fetcher = {
            label: 'test',
            isPublic: false,
            async fetch(url) {
                if (url.includes('gtm.js')) cancel.abort();
                return page(url.includes('gtm.js') ? container(1) : html);
            },
        };
        await expect(scanUrl('https://shop.test/', { fetchers: [fetcher], signal: cancel.signal })).rejects.toMatchObject({ name: 'AbortError' });
    });
});

describe('rules', () => {
    it('are all used, and link to Google over https', () => {
        const source = fs
            .readdirSync('src/engine')
            .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'rules.ts')
            .map((f) => fs.readFileSync(`src/engine/${f}`, 'utf8'))
            .join();
        for (const [id, rule] of Object.entries(RULES)) {
            expect(source, id).toContain(`'${id}'`);
            if (rule.docs) expect(rule.docs, id).toMatch(/^https:\/\/(support|developers)\.google\.com\//);
        }
    });
});
