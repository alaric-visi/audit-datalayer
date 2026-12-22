import React from 'react';
import { formatTime } from '../../engine/format';
import type { CapturePhase, RuntimeResult, TagHit } from '../../engine/types';
import { cn } from '../ui';
import { ClickIdTable, ConsentComparisonTable } from './ConsentComparison';
import { EntryValidationPanel } from './EntryValidationPanel';
import { SchemaList } from './SchemaView';
import { Badge, Card, Chips, EmptyNote, FindingList, JsonBlock, LimitedList, MethodPills, SectionHeading } from './shared';

const PHASE: Record<CapturePhase, { label: string; tone: 'green' | 'amber' | 'blue' | 'neutral' }> = {
    load: { label: 'Page load', tone: 'neutral' },
    'before-consent': { label: 'Before consent', tone: 'amber' },
    'after-consent': { label: 'After consent', tone: 'green' },
    'next-page': { label: 'Next page view', tone: 'blue' },
};

const Collapsible: React.FC<{ label: string; value: unknown }> = ({ label, value }) => {
    const small = JSON.stringify(value ?? null).length < 400;
    return (
        <details open={small} className="group">
            <summary className="cursor-pointer select-none px-4 py-2 text-xs text-muted hover:text-soft">{label}</summary>
            <JsonBlock value={value} />
        </details>
    );
};

const TimeAndPhase: React.FC<{ t?: number; phase: CapturePhase }> = ({ t, phase }) => (
    <span className="flex items-center gap-2 text-xs text-muted">
        {t !== undefined && <span className="font-mono">+{formatTime(t)}</span>}
        <Badge tone={PHASE[phase].tone}>{PHASE[phase].label}</Badge>
    </span>
);

const consentLabel = (hit: TagHit) => {
    if (!hit.consent) return hit.google ? 'No consent state' : undefined;
    const parts = [
        hit.consent.analytics_storage && `analytics ${hit.consent.analytics_storage}`,
        hit.consent.ad_storage && `ads ${hit.consent.ad_storage}`,
    ].filter(Boolean);
    return parts.length ? parts.join(', ') : hit.consent.gcs;
};

/** All four Consent Mode signals, with how each got its value when the request says. */
const ConsentSignals: React.FC<{ consent: NonNullable<TagHit['consent']> }> = ({ consent }) => (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 px-4 pt-3 text-xs">
        {(['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'] as const).map((signal) => (
            <div key={signal} className="flex gap-1.5">
                <dt className="text-muted">{signal}</dt>
                <dd className="text-soft">{consent.history?.[signal] ?? consent[signal] ?? 'not set'}</dd>
            </div>
        ))}
    </dl>
);

const HitCard: React.FC<{ hit: TagHit }> = ({ hit }) => {
    const consent = consentLabel(hit);
    const problems = hit.events.flatMap((e) => e.findings).filter((f) => f.severity !== 'info').length;
    return (
        <Card
            header={
                <>
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-sm text-ink">{hit.vendor}</span>
                        {hit.id && <code className="text-xs text-muted">{hit.id}</code>}
                        {hit.events.map((e, i) => (
                            <Badge key={i}>{e.name}</Badge>
                        ))}
                        {consent && (
                            <Badge
                                tone={/granted/.test(consent) ? 'green' : /denied/.test(consent) ? 'amber' : 'red'}
                                title={hit.consent?.gcs ? `gcs=${hit.consent.gcs}` : undefined}
                            >
                                {consent}
                            </Badge>
                        )}
                        {problems > 0 && (
                            <Badge tone="red">
                                {problems} {problems === 1 ? 'problem' : 'problems'}
                            </Badge>
                        )}
                    </div>
                    <TimeAndPhase t={hit.t} phase={hit.phase} />
                </>
            }
        >
            {hit.consent && <ConsentSignals consent={hit.consent} />}
            {hit.events.map((event, i) => (
                <div key={i} className="border-b border-line last:border-b-0">
                    {event.findings.length > 0 && (
                        <div className="px-4 pt-3">
                            <FindingList findings={event.findings} />
                        </div>
                    )}
                    <Collapsible label={hit.events.length > 1 ? `${event.name} parameters` : 'Parameters'} value={event.params} />
                </div>
            ))}
            {hit.page && <p className="px-4 py-2 text-xs text-muted break-all border-t border-line">Page: {hit.page}</p>}
        </Card>
    );
};

const RuntimePushCard: React.FC<{ push: RuntimeResult['pushes'][number] }> = ({ push }) => (
    <Card
        header={
            <>
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <code className="text-xs text-soft">{push.entry.label}</code>
                    {push.entry.event && <Badge>event: {push.entry.event}</Badge>}
                </div>
                <TimeAndPhase t={push.t} phase={push.phase} />
            </>
        }
    >
        {push.entry.validation && <EntryValidationPanel validation={push.entry.validation} />}
        <Collapsible label="Data" value={push.entry.data} />
    </Card>
);

type TimelineFilter = 'all' | 'pushes' | 'hits';

export const RuntimeView: React.FC<{ runtime: RuntimeResult }> = ({ runtime }) => {
    const [filter, setFilter] = React.useState<TimelineFilter>('all');
    const timeline = [
        ...runtime.pushes.map((p, i) => ({ kind: 'push' as const, t: p.t ?? i, order: i, push: p })),
        ...runtime.hits.map((h, i) => ({ kind: 'hit' as const, t: h.t ?? Number.MAX_SAFE_INTEGER, order: i, hit: h })),
    ]
        .filter((e) => filter === 'all' || (filter === 'pushes' ? e.kind === 'push' : e.kind === 'hit'))
        .sort((a, b) => a.t - b.t || a.order - b.order);

    return (
        <div className="space-y-8">
            <div className="space-y-3">
                <MethodPills methods={runtime.methods} />
                <p className="text-xs text-muted max-w-2xl leading-relaxed">
                    {`Captured by running the page in headless Chromium${runtime.fetchedAs === 'googlebot' ? ' as Googlebot' : ''}${
                        runtime.elapsedMs ? ` for ${(runtime.elapsedMs / 1000).toFixed(1)} s` : ''
                    }. Tag requests were recorded and answered locally, so nothing reached the vendors.`}
                </p>
            </div>

            {runtime.comparison && <ConsentComparisonTable comparison={runtime.comparison} />}
            {runtime.clickIds && runtime.clickIds.length > 0 && <ClickIdTable checks={runtime.clickIds} />}

            {(runtime.consent?.requested || runtime.consentFindings.length > 0 || runtime.consentPlatforms.length > 0) && (
                <section className="space-y-3">
                    <SectionHeading>Consent</SectionHeading>
                    {runtime.consentPlatforms.length > 0 && <Chips label="Consent platform" values={runtime.consentPlatforms} />}
                    {runtime.consentFindings.length ? (
                        <div className="rounded-lg bg-card px-4 py-3">
                            <FindingList findings={runtime.consentFindings} />
                        </div>
                    ) : (
                        <EmptyNote>No consent problems found.</EmptyNote>
                    )}
                </section>
            )}

            {runtime.vendors.length > 0 && (
                <section className="space-y-3">
                    <SectionHeading count={runtime.vendors.length}>Tools seen</SectionHeading>
                    <Chips label="From loaded scripts and tag requests" values={runtime.vendors} />
                </section>
            )}

            {runtime.cookies.length > 0 && (
                <section className="space-y-3">
                    <SectionHeading count={runtime.cookies.length}>Cookies at the end of the visit</SectionHeading>
                    <Chips
                        label="From the page itself. Third-party cookies aren't set, because tag requests are answered locally."
                        values={[...new Set(runtime.cookies.map((c) => c.name))]}
                    />
                </section>
            )}

            {runtime.schemaAddedByJs.length > 0 && (
                <section className="space-y-3">
                    <SectionHeading count={runtime.schemaAddedByJs.length}>Structured data added by JavaScript</SectionHeading>
                    <SchemaList items={runtime.schemaAddedByJs} />
                </section>
            )}

            <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <SectionHeading count={timeline.length}>Timeline</SectionHeading>
                    {runtime.hits.length > 0 && (
                        <div className="flex gap-1 rounded-full bg-line p-1" role="group" aria-label="Filter timeline">
                            {(
                                [
                                    ['all', 'All'],
                                    ['pushes', 'dataLayer'],
                                    ['hits', 'Tag requests'],
                                ] as const
                            ).map(([id, label]) => (
                                <button
                                    key={id}
                                    type="button"
                                    aria-pressed={filter === id}
                                    onClick={() => setFilter(id)}
                                    className={cn('rounded-full px-3 py-1 text-xs', filter === id ? 'bg-card text-ink' : 'text-muted hover:text-ink')}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
                {timeline.length ? (
                    <LimitedList items={timeline} noun="entries">
                        {(e) => (e.kind === 'push' ? <RuntimePushCard key={`p${e.order}`} push={e.push} /> : <HitCard key={`h${e.order}`} hit={e.hit} />)}
                    </LimitedList>
                ) : (
                    <EmptyNote>Nothing was captured.</EmptyNote>
                )}
            </section>
        </div>
    );
};
