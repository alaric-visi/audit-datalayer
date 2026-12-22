import React from 'react';
import type { PageEssentials, ScanResult } from '../../engine/types';
import { DataTable, EmptyNote, SectionHeading } from './shared';

const list = (values: string[]) => values.filter(Boolean).join(' | ') || 'None';

const ROWS: Array<[string, (e: PageEssentials) => string]> = [
    ['Title', (e) => e.title || 'None'],
    ['Meta description', (e) => e.description ?? 'None'],
    ['Canonical', (e) => list([...new Set(e.canonicals.map((c) => c.url))])],
    ['Robots tag', (e) => [...e.robots.meta, ...e.robots.header.map((r) => `${r} (HTTP header)`)].join(', ') || 'None, so indexing is allowed'],
    ['Main heading (h1)', (e) => list(e.h1)],
    ['Language', (e) => e.lang ?? 'Not stated'],
    ['Languages linked (hreflang)', (e) => [...new Set(e.hreflang.map((h) => h.lang))].join(', ') || 'None'],
    ['Sharing title', (e) => e.openGraph['og:title'] ?? 'None'],
    ['Sharing image', (e) => e.openGraph['og:image'] ?? 'None'],
];

/** What search engines read: titles, indexing rules, headings and Googlebot's version. */
export const PageView: React.FC<{ result: ScanResult }> = ({ result }) => {
    const { essentials, robots, googlebot, runtime } = result;
    if (result.blocked) return <EmptyNote>The site blocked this scan, so there is nothing to show about the real page.</EmptyNote>;
    const rendered = runtime?.essentials;
    return (
        <div className="space-y-8">
            <section className="space-y-3">
                <SectionHeading>Page details</SectionHeading>
                <DataTable
                    head={['', 'In the page source', ...(rendered ? ['After JavaScript runs'] : [])]}
                    rows={ROWS.map(([label, read]) => {
                        const source = read(essentials);
                        if (!rendered) return [label, source];
                        // The HTTP header isn't part of the rendered page, but still applies to it.
                        const after = read({ ...rendered, robots: { ...rendered.robots, header: essentials.robots.header } });
                        return [label, source, after === source ? 'Same' : <span className="text-warn">{after}</span>];
                    })}
                />
            </section>

            {robots && (
                <section className="space-y-3">
                    <SectionHeading>robots.txt</SectionHeading>
                    {robots.status === 'read' ? (
                        <DataTable
                            head={['Crawler', 'This page', 'Rule']}
                            rows={[
                                ['Google Search', robots.googlebot ? 'Allowed' : 'Blocked', robots.googlebotRule ?? 'No rule matches'],
                                ['Google Ads', robots.adsbot ? 'Allowed' : 'Blocked', robots.adsbotRule ?? 'No rule names AdsBot-Google and matches'],
                            ]}
                        />
                    ) : (
                        <EmptyNote>
                            {robots.status === 'missing'
                                ? 'The site has no robots.txt, so everything may be crawled.'
                                : `robots.txt returned HTTP ${robots.httpStatus}, so its rules couldn't be read.`}
                        </EmptyNote>
                    )}
                </section>
            )}

            {googlebot && (
                <section className="space-y-3">
                    <SectionHeading>Googlebot compared with a visitor</SectionHeading>
                    {googlebot.differences.length ? (
                        <DataTable head={['', 'Visitor', 'Googlebot']} rows={googlebot.differences.map((d) => [d.label, d.visitor, d.googlebot])} />
                    ) : (
                        <EmptyNote>
                            {googlebot.failure
                                ? `Couldn't compare: ${googlebot.failure.replace(/\.$/, '')}.`
                                : 'Same title, description, canonical, headings, language links and structured data.'}
                        </EmptyNote>
                    )}
                </section>
            )}

            <section className="space-y-3">
                <SectionHeading count={essentials.headings.length}>Headings</SectionHeading>
                {essentials.headings.length ? (
                    <ul className="space-y-1 text-sm text-soft">
                        {essentials.headings.map((h, i) => (
                            <li key={i} className={h.level === 1 ? '' : h.level === 2 ? 'pl-5' : 'pl-10'}>
                                <span className="mr-2 font-mono text-xs text-muted">h{h.level}</span>
                                <span className="wrap-anywhere">{h.text || '(empty)'}</span>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <EmptyNote>No headings in the page source.</EmptyNote>
                )}
            </section>
        </div>
    );
};
