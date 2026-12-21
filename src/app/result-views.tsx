import React from 'react';
import { AlertCircle, AlertTriangle, Check, Info, X } from 'lucide-react';
import { cn } from './ui';
import { fmtTime } from './runtime-capture';
import type {
    CapturePhase,
    DataLayerEntry,
    EligibilityStatus,
    EntryTiming,
    FeatureCheck,
    Finding,
    GtmContainerSummary,
    GtmSnippet,
    GtmTagSummary,
    Issue,
    Method,
    RuntimeResult,
    SchemaItem,
    TagHit,
    TagId,
    TrackingResult,
} from './types';

/* ------------------------------------------------------------------ */
/* Shared pieces                                                       */
/* ------------------------------------------------------------------ */

export const JsonBlock: React.FC<{ value: unknown }> = ({ value }) => (
    <div className="max-h-[28rem] overflow-auto bg-[#18181b] p-4">
        <pre className="text-xs font-mono text-[#d4d4d4] leading-relaxed whitespace-pre">{JSON.stringify(value, null, 2)}</pre>
    </div>
);

const Badge: React.FC<{ children: React.ReactNode; tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue'; title?: string }> = ({
    children,
    tone = 'neutral',
    title,
}) => (
    <span
        title={title}
        className={cn(
            'inline-flex items-center rounded px-2 py-0.5 text-[11px] font-medium',
            tone === 'neutral' && 'bg-white/10 text-white/70',
            tone === 'green' && 'bg-green-500/10 text-green-400',
            tone === 'amber' && 'bg-amber-500/10 text-amber-300',
            tone === 'red' && 'bg-red-500/10 text-red-400',
            tone === 'blue' && 'bg-sky-500/10 text-sky-300'
        )}
    >
        {children}
    </span>
);

const Card: React.FC<{ header: React.ReactNode; children: React.ReactNode }> = ({ header, children }) => (
    <div className="rounded-xl border border-white/10 bg-zinc-900/50 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-white/5 border-b border-white/10">{header}</div>
        {children}
    </div>
);

const SectionHeading: React.FC<{ children: React.ReactNode; count?: number }> = ({ children, count }) => (
    <h3 className="text-sm font-medium text-white flex items-center gap-2">
        {children}
        {count !== undefined && <span className="text-white/40 font-normal">{count}</span>}
    </h3>
);

const EmptyNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <p className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-sm text-white/50">{children}</p>
);

const Chips: React.FC<{ label: string; values: string[] }> = ({ label, values }) =>
    values.length ? (
        <div className="space-y-1.5">
            <div className="text-xs text-white/50">{label}</div>
            <div className="flex flex-wrap gap-1.5">
                {values.map((v) => (
                    <code key={v} className="rounded bg-white/10 px-2 py-0.5 text-xs text-white/80">
                        {v}
                    </code>
                ))}
            </div>
        </div>
    ) : null;

export const MethodPills: React.FC<{ methods: Method[] }> = ({ methods }) => (
    <div className="flex flex-wrap gap-2">
        {methods.map((method) => (
            <div
                key={method.name}
                className={cn(
                    'flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5 rounded-2xl border text-xs font-medium max-w-full',
                    method.found ? 'bg-green-500/10 border-green-500/20 text-green-400' : 'bg-white/5 border-white/10 text-white/40'
                )}
            >
                {method.found ? <Check className="w-3 h-3" aria-hidden /> : <X className="w-3 h-3" aria-hidden />}
                <span>
                    {method.name}
                    <span className="sr-only">{method.found ? ' found' : ' not found'}</span>
                </span>
                {method.details && <span className="opacity-70 font-light">({method.details})</span>}
            </div>
        ))}
    </div>
);

/* ------------------------------------------------------------------ */
/* Issues                                                              */
/* ------------------------------------------------------------------ */

const SEVERITY_STYLE = {
    error: { icon: AlertCircle, className: 'text-red-400', label: 'Error' },
    warning: { icon: AlertTriangle, className: 'text-amber-300', label: 'Warning' },
    info: { icon: Info, className: 'text-sky-300', label: 'Note' },
} as const;

const AREA_LABEL = { fetch: 'Fetch', schema: 'Structured data', tracking: 'Tracking', runtime: 'Runtime' } as const;

const FindingList: React.FC<{ findings: Finding[] }> = ({ findings }) =>
    findings.length ? (
        <ul className="space-y-1.5">
            {findings.map((f, i) => {
                const style = SEVERITY_STYLE[f.severity];
                const Icon = style.icon;
                return (
                    <li key={i} className="flex gap-2 text-xs leading-relaxed">
                        <Icon className={cn('w-3.5 h-3.5 mt-0.5 shrink-0', style.className)} aria-label={style.label} />
                        <span className="text-white/80 min-w-0">
                            {f.message}
                            {f.path && <code className="ml-2 text-white/40 break-all">{f.path}</code>}
                        </span>
                    </li>
                );
            })}
        </ul>
    ) : null;

const STATUS: Record<EligibilityStatus, { label: string; count: string; tone: 'green' | 'amber' | 'red' | 'neutral' | 'blue' }> = {
    eligible: { label: 'Eligible', count: 'eligible', tone: 'green' },
    warnings: { label: 'Eligible, with warnings', count: 'with warnings', tone: 'amber' },
    invalid: { label: 'Not eligible', count: 'not eligible', tone: 'red' },
    retired: { label: 'Retired by Google', count: 'retired', tone: 'neutral' },
    limited: { label: 'Limited use', count: 'limited use', tone: 'blue' },
};

export const IssueList: React.FC<{ issues: Issue[] }> = ({ issues }) => {
    if (!issues.length) return <EmptyNote>No problems found.</EmptyNote>;
    return (
        <ul className="space-y-2">
            {issues.map((issue, index) => {
                const style = SEVERITY_STYLE[issue.severity];
                const Icon = style.icon;
                return (
                    <li key={index} className="flex gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
                        <Icon className={cn('w-4 h-4 mt-0.5 shrink-0', style.className)} aria-label={style.label} />
                        <div className="min-w-0 space-y-1">
                            <p className="text-sm text-white/90 leading-relaxed">{issue.message}</p>
                            <p className="flex flex-wrap gap-x-3 text-xs text-white/40">
                                <span>{AREA_LABEL[issue.area]}</span>
                                {issue.location && <span>{issue.location}</span>}
                            </p>
                            {issue.snippet && (
                                <code className="block overflow-x-auto whitespace-pre rounded bg-black/40 px-2 py-1 text-xs text-white/60">
                                    {issue.snippet}
                                </code>
                            )}
                        </div>
                    </li>
                );
            })}
        </ul>
    );
};

/* ------------------------------------------------------------------ */
/* Structured data                                                     */
/* ------------------------------------------------------------------ */

const SOURCE_LABEL = { 'json-ld': 'JSON-LD', microdata: 'Microdata', rdfa: 'RDFa' } as const;

const FeatureBlock: React.FC<{ check: FeatureCheck }> = ({ check }) => {
    const status = STATUS[check.status];
    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                {check.docsUrl ? (
                    <a href={check.docsUrl} target="_blank" rel="noreferrer" className="text-sm text-white underline-offset-2 hover:underline">
                        {check.feature}
                    </a>
                ) : (
                    <span className="text-sm text-white">{check.feature}</span>
                )}
                <Badge tone={status.tone}>{status.label}</Badge>
            </div>
            {check.note && <p className="text-xs text-white/50 leading-relaxed">{check.note}</p>}
            <FindingList findings={check.findings} />
        </div>
    );
};

const SchemaValidationPanel: React.FC<{ item: SchemaItem }> = ({ item }) => {
    const v = item.validation;
    if (!v) return null;
    if (!v.features.length && !v.findings.length) {
        return <p className="px-4 py-3 text-xs text-white/40 border-b border-white/10">No Google rich result uses this type on its own.</p>;
    }
    return (
        <div className="px-4 py-3 space-y-4 border-b border-white/10">
            {v.features.map((f, i) => (
                <FeatureBlock key={`${f.feature}-${i}`} check={f} />
            ))}
            {v.findings.length > 0 && (
                <div className="space-y-2">
                    <div className="text-xs text-white/50">Value checks</div>
                    <FindingList findings={v.findings} />
                </div>
            )}
        </div>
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
        <section className="space-y-3">
            <SectionHeading>Rich result eligibility</SectionHeading>
            <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full text-sm">
                    <tbody className="divide-y divide-white/5">
                        {[...rows.entries()].map(([feature, row]) => (
                            <tr key={feature}>
                                <td className="px-4 py-2 text-white whitespace-nowrap">{feature}</td>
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
            <p className="text-xs text-white/40">
                Based on Google's documented requirements. Google decides what to show, so eligible doesn't guarantee a rich result.
            </p>
        </section>
    );
};

export const SchemaList: React.FC<{ items: SchemaItem[] }> = ({ items }) => {
    if (!items.length) {
        return (
            <EmptyNote>
                No Schema.org data in the page source. If the site adds it with JavaScript, it won't show here; check the Issues tab for
                hints.
            </EmptyNote>
        );
    }
    return (
        <div className="space-y-4">
            {items.map((item, index) => (
                <Card
                    key={`${item.source}-${index}`}
                    header={
                        <>
                            <div className="flex items-center gap-2 min-w-0">
                                <span className="font-medium text-sm text-white truncate">
                                    {item.types.length ? item.types.join(' / ') : 'Untyped entity'}
                                </span>
                                <Badge>{SOURCE_LABEL[item.type]}</Badge>
                            </div>
                            <span className="text-xs text-white/40">
                                {item.source}
                                {item.line ? `, line ${item.line}` : ''}
                            </span>
                        </>
                    }
                >
                    <SchemaValidationPanel item={item} />
                    <JsonBlock value={item.data} />
                </Card>
            ))}
        </div>
    );
};

/* ------------------------------------------------------------------ */
/* Tracking                                                            */
/* ------------------------------------------------------------------ */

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
    <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full text-sm">
            <thead className="bg-white/5 text-left text-xs text-white/50">
                <tr>
                    <th className="px-4 py-2 font-medium">ID</th>
                    <th className="px-4 py-2 font-medium">Platform</th>
                    <th className="px-4 py-2 font-medium">Found in</th>
                </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
                {ids.map((tag) => (
                    <tr key={tag.id}>
                        <td className="px-4 py-2 font-mono text-white whitespace-nowrap">{tag.id}</td>
                        <td className="px-4 py-2 text-white/70 whitespace-nowrap">
                            {tag.platform}
                            {tag.platform === 'Universal Analytics' && (
                                <span className="ml-2">
                                    <Badge tone="amber">Retired</Badge>
                                </span>
                            )}
                        </td>
                        <td className="px-4 py-2 text-xs text-white/50">{tag.foundIn.join(', ')}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

const TagRow: React.FC<{ tag: GtmTagSummary }> = ({ tag }) => (
    <li className="px-4 py-3 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-white">{tag.kind}</span>
            {tag.detail && <code className="text-xs text-white/70 break-all">{tag.detail}</code>}
            {tag.paused && <Badge tone="amber">Paused</Badge>}
        </div>
        {tag.firesOn.length > 0 && (
            <ul className="text-xs text-white/50 space-y-0.5">
                {tag.firesOn.map((condition) => (
                    <li key={condition}>Fires on: {condition}</li>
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
                        <span className="font-mono text-sm text-white">{container.containerId}</span>
                        {container.version && <Badge>Version {container.version}</Badge>}
                        {snippet && snippet.dataLayerName !== 'dataLayer' && <Badge tone="blue">Reads {snippet.dataLayerName}</Badge>}
                        {snippet?.firstParty && (
                            <Badge tone="blue" title="gtm.js loads from the site's own domain, which usually means server-side tagging.">
                                Loaded from {snippet.host}
                            </Badge>
                        )}
                    </div>
                    <span className="text-xs text-white/40">
                        {snippet ? `${snippet.source}${snippet.line ? `, line ${snippet.line}` : ''}` : 'ID found in page code'}
                    </span>
                </>
            }
        >
            <div className="p-4 space-y-4">
                {container.error && <p className="text-sm text-amber-300">{container.error}</p>}
                {container.fetched && !container.error && (
                    <>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Chips label="Custom events it listens for" values={container.customEvents} />
                            <Chips label="GA4 events it sends" values={container.ga4Events} />
                            <Chips label="Trigger types" values={container.triggerTypes} />
                            <Chips label="Vendors in Custom HTML" values={container.vendors} />
                        </div>
                        <details className="group rounded-lg border border-white/10" open={tags.length <= 12}>
                            <summary className="cursor-pointer select-none px-4 py-2 text-sm text-white/80 hover:bg-white/5">
                                {tags.length} tags, {container.variableCount} variables
                            </summary>
                            <ul className="divide-y divide-white/5 border-t border-white/10">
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

const EntryValidationPanel: React.FC<{ validation: NonNullable<DataLayerEntry['validation']> }> = ({ validation }) => {
    const problems = validation.findings.filter((f) => f.severity !== 'info').length;
    return (
        <div className="px-4 py-3 space-y-2 border-b border-white/10">
            <div className="flex flex-wrap items-center gap-1.5">
                {validation.checks.map((c) => (
                    <Badge key={c}>{c}</Badge>
                ))}
                {problems === 0 ? (
                    <Badge tone="green">No problems</Badge>
                ) : (
                    <Badge tone={validation.findings.some((f) => f.severity === 'error') ? 'red' : 'amber'}>
                        {problems} {problems === 1 ? 'problem' : 'problems'}
                    </Badge>
                )}
            </div>
            <FindingList findings={validation.findings} />
        </div>
    );
};

const EntryCard: React.FC<{ entry: DataLayerEntry }> = ({ entry }) => {
    const timing = TIMING[entry.timing];
    return (
        <Card
            header={
                <>
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <code className="text-xs text-white/80">{entry.label}</code>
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
                    <span className="text-xs text-white/40">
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

export const TrackingView: React.FC<{ tracking: TrackingResult }> = ({ tracking }) => {
    const nothing = !tracking.ids.length && !tracking.entries.length && !tracking.containers.length;
    if (nothing) {
        return (
            <EmptyNote>
                No Google tags or dataLayer code in the page source. Tags loaded by bundled JavaScript files aren't visible to a source scan.
            </EmptyNote>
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

            {tracking.containers.length > 0 && (
                <section className="space-y-3">
                    <SectionHeading count={tracking.containers.length}>GTM containers</SectionHeading>
                    <p className="text-xs text-white/50 max-w-2xl">
                        Decoded from the published container file. This shows what the container is set up to do, including events that
                        only fire after clicks or purchases.
                    </p>
                    {tracking.containers.map((c) => (
                        <ContainerCard key={c.containerId} container={c} snippet={tracking.snippets.find((s) => s.containerId === c.containerId)} />
                    ))}
                </section>
            )}

            <section className="space-y-3">
                <SectionHeading count={tracking.entries.length}>dataLayer and gtag calls in the source</SectionHeading>
                {tracking.entries.length ? (
                    tracking.entries.map((entry, i) => <EntryCard key={i} entry={entry} />)
                ) : (
                    <EmptyNote>
                        No calls written into the page itself. Events pushed by external scripts or after interaction only appear in a live
                        browser.
                    </EmptyNote>
                )}
            </section>
        </div>
    );
};

/* ------------------------------------------------------------------ */
/* Runtime                                                             */
/* ------------------------------------------------------------------ */

const PHASE: Record<CapturePhase, { label: string; tone: 'green' | 'amber' | 'blue' | 'neutral' }> = {
    load: { label: 'Page load', tone: 'neutral' },
    'before-consent': { label: 'Before consent', tone: 'amber' },
    'after-consent': { label: 'After consent', tone: 'green' },
    snapshot: { label: 'Live page', tone: 'blue' },
};

const Collapsible: React.FC<{ label: string; value: unknown }> = ({ label, value }) => {
    const small = JSON.stringify(value ?? null).length < 400;
    return (
        <details open={small} className="group">
            <summary className="cursor-pointer select-none px-4 py-2 text-xs text-white/50 hover:text-white/80">{label}</summary>
            <JsonBlock value={value} />
        </details>
    );
};

const TimeAndPhase: React.FC<{ t?: number; phase: CapturePhase }> = ({ t, phase }) => (
    <span className="flex items-center gap-2 text-xs text-white/40">
        {t !== undefined && <span className="font-mono">+{fmtTime(t)}</span>}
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

const HitCard: React.FC<{ hit: TagHit }> = ({ hit }) => {
    const consent = consentLabel(hit);
    const problems = hit.events.flatMap((e) => e.findings).filter((f) => f.severity !== 'info').length;
    return (
        <Card
            header={
                <>
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-sm text-white">{hit.vendor}</span>
                        {hit.id && <code className="text-xs text-white/60">{hit.id}</code>}
                        {hit.events.map((e, i) => (
                            <Badge key={i}>{e.name}</Badge>
                        ))}
                        {consent && (
                            <Badge tone={/granted/.test(consent) ? 'green' : /denied/.test(consent) ? 'amber' : 'red'} title={hit.consent?.gcs ? `gcs=${hit.consent.gcs}` : undefined}>
                                {consent}
                            </Badge>
                        )}
                        {problems > 0 && <Badge tone="red">{problems} {problems === 1 ? 'problem' : 'problems'}</Badge>}
                    </div>
                    <TimeAndPhase t={hit.t} phase={hit.phase} />
                </>
            }
        >
            {hit.events.map((event, i) => (
                <div key={i} className="border-b border-white/10 last:border-b-0">
                    {event.findings.length > 0 && (
                        <div className="px-4 pt-3">
                            <FindingList findings={event.findings} />
                        </div>
                    )}
                    <Collapsible label={hit.events.length > 1 ? `${event.name} parameters` : 'Parameters'} value={event.params} />
                </div>
            ))}
            {hit.page && <p className="px-4 py-2 text-xs text-white/40 break-all border-t border-white/10">Page: {hit.page}</p>}
        </Card>
    );
};

const RuntimePushCard: React.FC<{ push: RuntimeResult['pushes'][number] }> = ({ push }) => (
    <Card
        header={
            <>
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <code className="text-xs text-white/80">{push.entry.label}</code>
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
                <p className="text-xs text-white/50 max-w-2xl leading-relaxed">
                    {`Captured by running the page in headless Chromium${runtime.fetchedAs === 'googlebot' ? ' as Googlebot' : ''}${
                        runtime.elapsedMs ? ` for ${(runtime.elapsedMs / 1000).toFixed(1)} s` : ''
                    }. Tag requests were recorded and answered locally, so nothing reached the vendors.`}
                </p>
            </div>

            {(runtime.consent?.requested || runtime.consentFindings.length > 0 || runtime.consentPlatforms.length > 0) && (
                <section className="space-y-3">
                    <SectionHeading>Consent</SectionHeading>
                    {runtime.consentPlatforms.length > 0 && <Chips label="Consent platform" values={runtime.consentPlatforms} />}
                    {runtime.consentFindings.length ? (
                        <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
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
                        <div className="flex gap-1 rounded-lg bg-black/40 p-1" role="group" aria-label="Filter timeline">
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
                                    className={cn('rounded-md px-2.5 py-1 text-xs', filter === id ? 'bg-white/15 text-white' : 'text-white/50 hover:text-white/80')}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
                {timeline.length ? (
                    timeline.map((e) => (e.kind === 'push' ? <RuntimePushCard key={`p${e.order}`} push={e.push} /> : <HitCard key={`h${e.order}`} hit={e.hit} />))
                ) : (
                    <EmptyNote>Nothing was captured.</EmptyNote>
                )}
            </section>
        </div>
    );
};
