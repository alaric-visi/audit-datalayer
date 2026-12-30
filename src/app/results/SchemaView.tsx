import React from 'react';
import type { EligibilityStatus, FeatureCheck, SchemaItem, SchemaSource, SchemaSuggestion } from '../../engine/types';
import { CopyButton } from '../ui';
import { Badge, Card, EmptyNote, FindingList, JsonBlock, LimitedList, Section } from './shared';

const STATUS: Record<EligibilityStatus, { label: string; count: string; tone: 'green' | 'amber' | 'red' | 'neutral' | 'blue' }> = {
    eligible: { label: 'Eligible', count: 'eligible', tone: 'green' },
    warnings: { label: 'Eligible, with warnings', count: 'with warnings', tone: 'amber' },
    invalid: { label: 'Not eligible', count: 'not eligible', tone: 'red' },
    retired: { label: 'Retired by Google', count: 'retired', tone: 'neutral' },
    limited: { label: 'Limited use', count: 'limited use', tone: 'blue' },
};

const SOURCE_LABEL = { 'json-ld': 'JSON-LD', microdata: 'Microdata', rdfa: 'RDFa' } as const;

const FeatureBlock: React.FC<{ check: FeatureCheck }> = ({ check }) => {
    const status = STATUS[check.status];
    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                {check.docsUrl ? (
                    <a href={check.docsUrl} target="_blank" rel="noreferrer" className="text-sm text-ink underline-offset-2 hover:underline">
                        {check.feature}
                    </a>
                ) : (
                    <span className="text-sm text-ink">{check.feature}</span>
                )}
                <Badge tone={status.tone}>{status.label}</Badge>
            </div>
            {check.note && <p className="text-xs text-muted leading-relaxed">{check.note}</p>}
            <FindingList findings={check.findings} />
        </div>
    );
};

const SchemaValidationPanel: React.FC<{ item: SchemaItem }> = ({ item }) => {
    const v = item.validation;
    if (!v) return null;
    if (!v.features.length && !v.findings.length) {
        return <p className="px-4 py-3 text-xs text-muted border-b border-line">No Google rich result uses this type on its own.</p>;
    }
    return (
        <div className="px-4 py-3 space-y-4 border-b border-line">
            {v.features.map((f, i) => (
                <FeatureBlock key={`${f.feature}-${i}`} check={f} />
            ))}
            {v.findings.length > 0 && (
                <div className="space-y-2">
                    <div className="text-xs text-muted">Value checks</div>
                    <FindingList findings={v.findings} />
                </div>
            )}
        </div>
    );
};

/** Corrected JSON-LD to copy, with where each value came from. */
export const SuggestionPanel: React.FC<{ suggestion: SchemaSuggestion; replaces?: SchemaSource }> = ({ suggestion, replaces }) => {
    const paths = (from: SchemaSuggestion['changes'][number]['from']) =>
        suggestion.changes
            .filter((c) => c.from === from)
            .map((c) => c.path)
            .join(', ');
    const [corrected, page, placeholder] = [paths('corrected'), paths('page'), paths('placeholder')];
    const text = `<script type="application/ld+json">\n${JSON.stringify(suggestion.jsonLd, null, 2).replace(/</g, '\\u003c')}\n</script>`;
    return (
        <details className="border-b border-line">
            <summary className="cursor-pointer select-none px-4 py-3 text-sm text-soft hover:bg-ground">Suggested JSON-LD</summary>
            <div className="px-4 pb-4 space-y-3 text-xs text-soft leading-relaxed">
                <ul className="space-y-1">
                    {corrected && <li>Corrected: {corrected}</li>}
                    {page && <li>Taken from the page, so check it: {page}</li>}
                    {placeholder && <li className="text-warn">For you to fill in: {placeholder}</li>}
                    {replaces && replaces !== 'json-ld' && <li>This replaces the page's {SOURCE_LABEL[replaces]}, so remove that when you add it.</li>}
                </ul>
                <div role="group" aria-label="Suggested JSON-LD code" tabIndex={0} className="max-h-[28rem] overflow-auto rounded-lg bg-ground p-4">
                    <pre className="font-mono text-soft whitespace-pre">{text}</pre>
                </div>
                <CopyButton text={text} />
            </div>
        </details>
    );
};

/** One row per Google feature found on the page, with how many items are in each state. */
export const EligibilitySummary: React.FC<{ items: SchemaItem[] }> = ({ items }) => {
    const rows = new Map<string, { docsUrl?: string; counts: Partial<Record<EligibilityStatus, number>> }>();
    for (const item of items) {
        for (const f of item.validation?.features ?? []) {
            const row = rows.get(f.feature) ?? { docsUrl: f.docsUrl, counts: {} };
            row.counts[f.status] = (row.counts[f.status] ?? 0) + 1;
            rows.set(f.feature, row);
        }
    }
    if (!rows.size) return null;
    const order: EligibilityStatus[] = ['invalid', 'warnings', 'eligible', 'limited', 'retired'];
    return (
        <Section title="Rich result eligibility">
            <div role="group" aria-label="Rich result eligibility table" tabIndex={0} className="overflow-x-auto rounded-lg bg-card">
                <table className="w-full text-sm">
                    <tbody className="divide-y divide-line">
                        {[...rows.entries()].map(([feature, row]) => (
                            <tr key={feature}>
                                <td className="px-4 py-2 text-ink whitespace-nowrap">{feature}</td>
                                <td className="px-4 py-2">
                                    <div className="flex flex-wrap gap-1.5">
                                        {order
                                            .filter((s) => row.counts[s])
                                            .map((s) => (
                                                <Badge key={s} tone={STATUS[s].tone}>
                                                    {row.counts[s]} {STATUS[s].count}
                                                </Badge>
                                            ))}
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="text-xs text-muted">
                Based on Google's documented requirements. Google decides what to show, so eligible doesn't guarantee a rich result.
            </p>
        </Section>
    );
};

export const SchemaList: React.FC<{ items: SchemaItem[] }> = ({ items }) => {
    if (!items.length) {
        return (
            <EmptyNote>
                No Schema.org data in the page source. If the site adds it with JavaScript, it won't show here; check the Issues tab for hints.
            </EmptyNote>
        );
    }
    return (
        <div className="space-y-4">
            <LimitedList items={items} noun="entities">
                {(item, index) => (
                    <Card
                        key={`${item.source}-${index}`}
                        header={
                            <>
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-medium text-sm text-ink truncate">
                                        {item.types.length ? item.types.join(' / ') : 'Untyped entity'}
                                    </span>
                                    <Badge>{SOURCE_LABEL[item.type]}</Badge>
                                </div>
                                <span className="text-xs text-muted">
                                    {item.source}
                                    {item.line ? `, line ${item.line}` : ''}
                                </span>
                            </>
                        }
                    >
                        <SchemaValidationPanel item={item} />
                        {item.suggestion && <SuggestionPanel suggestion={item.suggestion} replaces={item.type} />}
                        <JsonBlock value={item.data} />
                    </Card>
                )}
            </LimitedList>
        </div>
    );
};
