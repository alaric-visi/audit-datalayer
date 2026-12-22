import React from 'react';
import type { AdsSetup, DataLayerEntry, EntryTiming, GtmContainerSummary, GtmSnippet, GtmTagSummary, TagId, TrackingResult } from '../../engine/types';
import { EntryValidationPanel } from './EntryValidationPanel';
import { Badge, Card, Chips, DataTable, EmptyNote, JsonBlock, LimitedList, SectionHeading } from './shared';

const TIMING: Record<EntryTiming, { label: string; tone: 'green' | 'amber' | 'blue'; title: string }> = {
    load: { label: 'Page load', tone: 'green', title: 'Runs when the page loads.' },
    deferred: {
        label: 'On interaction',
        tone: 'blue',
        title: 'Inside a function or event handler, so it only runs if something calls it, such as a click.',
    },
    'consent-gated': {
        label: 'After consent',
        tone: 'amber',
        title: 'In a script the consent platform blocks (type="text/plain") until the visitor opts in.',
    },
};

const TagIdTable: React.FC<{ ids: TagId[] }> = ({ ids }) => (
    <div className="overflow-x-auto rounded-lg bg-card">
        <table className="w-full text-sm">
            <thead className="border-b border-line text-left text-xs text-muted">
                <tr>
                    <th className="px-4 py-2 font-medium">ID</th>
                    <th className="px-4 py-2 font-medium">Platform</th>
                    <th className="px-4 py-2 font-medium">Found in</th>
                </tr>
            </thead>
            <tbody className="divide-y divide-line">
                {ids.map((tag) => (
                    <tr key={tag.id}>
                        <td className="px-4 py-2 font-mono text-ink whitespace-nowrap">{tag.id}</td>
                        <td className="px-4 py-2 text-soft whitespace-nowrap">
                            {tag.platform}
                            {tag.platform === 'Universal Analytics' && (
                                <span className="ml-2">
                                    <Badge tone="amber">Retired</Badge>
                                </span>
                            )}
                        </td>
                        <td className="px-4 py-2 text-xs text-muted">{tag.foundIn.join(', ')}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

const AdsSection: React.FC<{ ads: AdsSetup }> = ({ ads }) => (
    <section className="space-y-3">
        <SectionHeading count={ads.conversions.length}>Google Ads conversions</SectionHeading>
        <p className="text-xs text-muted">
            {ads.clickStorage ? `Ad clicks are remembered by the ${ads.clickStorage}.` : 'Nothing found that remembers ad clicks for later pages.'}
        </p>
        <DataTable
            head={['Conversion', 'Value', 'Currency', 'Transaction ID', 'Found in']}
            rows={ads.conversions.map((c) => [`${c.id}${c.label ? `/${c.label}` : ''}`, c.value ?? '–', c.currency ?? '–', c.transactionId ?? '–', c.source])}
        />
    </section>
);

const TagRow: React.FC<{ tag: GtmTagSummary }> = ({ tag }) => (
    <li className="px-4 py-3 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-ink">{tag.kind}</span>
            {tag.detail && <code className="text-xs text-soft break-all">{tag.detail}</code>}
            {tag.paused && <Badge tone="amber">Paused</Badge>}
            {tag.consent.length > 0 && <Badge title="The tag waits until these are granted.">Needs {tag.consent.join(', ')}</Badge>}
        </div>
        {tag.firesOn.length > 0 && (
            <ul className="text-xs text-muted space-y-0.5">
                {tag.firesOn.map((condition) => (
                    <li key={condition}>Fires on: {condition}</li>
                ))}
            </ul>
        )}
        {tag.blockedBy.length > 0 && (
            <ul className="text-xs text-warn space-y-0.5">
                {tag.blockedBy.map((condition) => (
                    <li key={condition}>Except when: {condition}</li>
                ))}
            </ul>
        )}
    </li>
);

const ContainerCard: React.FC<{ container: GtmContainerSummary; snippet?: GtmSnippet }> = ({ container, snippet }) => {
    const tags = [...container.tags].sort((a, b) => a.kind.localeCompare(b.kind));
    return (
        <Card
            header={
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm text-ink">{container.containerId}</span>
                        {container.version && <Badge>Version {container.version}</Badge>}
                        {snippet && snippet.dataLayerName !== 'dataLayer' && <Badge tone="blue">Reads {snippet.dataLayerName}</Badge>}
                        {snippet?.firstParty && (
                            <Badge tone="blue" title="gtm.js loads from the site's own domain, which usually means server-side tagging.">
                                Loaded from {snippet.host}
                            </Badge>
                        )}
                    </div>
                    <span className="text-xs text-muted">
                        {snippet ? `${snippet.source}${snippet.line ? `, line ${snippet.line}` : ''}` : 'ID found in page code'}
                    </span>
                </>
            }
        >
            <div className="p-4 space-y-4">
                {container.error && <p className="text-sm text-warn">{container.error}</p>}
                {container.fetched && !container.error && (
                    <>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Chips label="Custom events it listens for" values={container.customEvents} />
                            <Chips label="GA4 events it sends" values={container.ga4Events} />
                            <Chips label="Trigger types" values={container.triggerTypes} />
                            <Chips label="Vendors in Custom HTML" values={container.vendors} />
                        </div>
                        <details className="group rounded-lg border border-line" open={tags.length <= 12}>
                            <summary className="cursor-pointer select-none px-4 py-2 text-sm text-soft hover:bg-ground">
                                {tags.length} tags, {container.variableCount} variables
                            </summary>
                            <ul className="divide-y divide-line border-t border-line">
                                {tags.map((tag, i) => (
                                    <TagRow key={i} tag={tag} />
                                ))}
                            </ul>
                        </details>
                    </>
                )}
            </div>
        </Card>
    );
};

const EntryCard: React.FC<{ entry: DataLayerEntry }> = ({ entry }) => {
    const timing = TIMING[entry.timing];
    return (
        <Card
            header={
                <>
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <code className="text-xs text-soft">{entry.label}</code>
                        {entry.event && <Badge>event: {entry.event}</Badge>}
                        <Badge tone={timing.tone} title={timing.title}>
                            {timing.label}
                        </Badge>
                        {entry.dynamic && (
                            <Badge tone="neutral" title="Values shown as ⟨…⟩ are computed when the page runs.">
                                Runtime values
                            </Badge>
                        )}
                    </div>
                    <span className="text-xs text-muted">
                        {entry.source}
                        {entry.line ? `, line ${entry.line}` : ''}
                    </span>
                </>
            }
        >
            {entry.validation && <EntryValidationPanel validation={entry.validation} />}
            <JsonBlock value={entry.data} />
        </Card>
    );
};

export const TrackingView: React.FC<{ tracking: TrackingResult; ads: AdsSetup }> = ({ tracking, ads }) => {
    const nothing = !tracking.ids.length && !tracking.entries.length && !tracking.containers.length;
    if (nothing) {
        return (
            <EmptyNote>No Google tags or dataLayer code in the page source. Tags loaded by bundled JavaScript files aren't visible to a source scan.</EmptyNote>
        );
    }
    return (
        <div className="space-y-8">
            {tracking.ids.length > 0 && (
                <section className="space-y-3">
                    <SectionHeading count={tracking.ids.length}>Tag IDs</SectionHeading>
                    <TagIdTable ids={tracking.ids} />
                </section>
            )}

            {ads.conversions.length > 0 && <AdsSection ads={ads} />}

            {tracking.containers.length > 0 && (
                <section className="space-y-3">
                    <SectionHeading count={tracking.containers.length}>GTM containers</SectionHeading>
                    <p className="text-xs text-muted max-w-2xl">
                        Decoded from the published container file. This shows what the container is set up to do, including events that only fire after clicks
                        or purchases.
                    </p>
                    {tracking.containers.map((c) => (
                        <ContainerCard key={c.containerId} container={c} snippet={tracking.snippets.find((s) => s.containerId === c.containerId)} />
                    ))}
                </section>
            )}

            <section className="space-y-3">
                <SectionHeading count={tracking.entries.length}>dataLayer and gtag calls in the source</SectionHeading>
                {tracking.entries.length ? (
                    <LimitedList items={tracking.entries} noun="calls">
                        {(entry, i) => <EntryCard key={i} entry={entry} />}
                    </LimitedList>
                ) : (
                    <EmptyNote>
                        No calls written into the page itself. Events pushed by external scripts or after interaction only appear in a live browser.
                    </EmptyNote>
                )}
            </section>
        </div>
    );
};
