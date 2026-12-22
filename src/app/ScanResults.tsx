import React, { useMemo, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { formatBytes } from '../engine/format';
import { buildReport, type Report } from '../engine/report';
import type { ScanResult } from '../engine/types';
import { Button } from './ui';
import { PageView } from './results/PageView';
import { ReportPanel } from './results/ReportPanel';
import { IssueList } from './results/IssueList';
import { RuntimeView } from './results/RuntimeView';
import { EligibilitySummary, SchemaList, SuggestionPanel } from './results/SchemaView';
import { Card, MethodPills } from './results/shared';
import { TrackingView } from './results/TrackingView';
import { cn } from './ui';

type TabId = 'schema' | 'tracking' | 'runtime' | 'page' | 'issues' | 'report';

function initialTab(result: ScanResult): TabId {
    if (result.blocked) return 'issues';
    if (result.runtime) return 'runtime';
    return result.schema.items.length || !result.tracking.ids.length ? 'schema' : 'tracking';
}

/** Give this a new `key` for each scan, so it opens on the most useful tab. */
export const ScanResults: React.FC<{ result: ScanResult; onPasteInstead: () => void }> = ({ result, onPasteInstead }) => {
    const [tab, setTab] = useState<TabId>(() => initialTab(result));
    const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({ schema: null, tracking: null, runtime: null, page: null, issues: null, report: null });
    const report = useMemo(() => buildReport(result), [result]);

    const tabs: Array<{ id: TabId; label: string; count?: number; alert?: boolean }> = [
        { id: 'schema', label: 'Structured data', count: result.schema.items.length },
        { id: 'tracking', label: 'Tracking', count: result.tracking.ids.length + result.tracking.entries.length },
        ...(result.runtime ? [{ id: 'runtime' as const, label: 'Runtime', count: result.runtime.pushes.length + result.runtime.hits.length }] : []),
        { id: 'page', label: 'Search' },
        { id: 'issues', label: 'Issues', count: result.issues.length, alert: result.issues.some((i) => i.severity === 'error') },
        { id: 'report', label: 'Report' },
    ];

    const onTabKeyDown = (event: React.KeyboardEvent, index: number) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        setTab(next.id);
        tabRefs.current[next.id]?.focus();
    };

    return (
        <>
            <div className="print:hidden">
                <ResultHeader result={result} />
            </div>

            {result.blocked && (
                <div role="alert" className="flex gap-3 rounded-lg bg-bad-soft p-5 print:hidden">
                    <ShieldAlert className="w-5 h-5 shrink-0 text-bad" aria-hidden />
                    <div className="space-y-1 text-sm">
                        <p className="font-medium text-bad">Blocked by {result.blocked.vendor === 'Unknown' ? 'the site' : result.blocked.vendor}</p>
                        <p className="text-soft">{result.blocked.message}</p>
                        {result.source === 'url' && (
                            <button type="button" onClick={() => onPasteInstead()} className="mt-1 font-medium text-ink underline underline-offset-2">
                                Paste the page source instead
                            </button>
                        )}
                    </div>
                </div>
            )}

            {!result.blocked && tab !== 'report' && <Summary report={report} onOpenReport={() => setTab('report')} />}

            <div role="tablist" aria-label="Scan results" className="print:hidden flex gap-1 overflow-x-auto rounded-full bg-line p-1">
                {tabs.map((t, index) => (
                    <button
                        key={t.id}
                        ref={(el) => {
                            tabRefs.current[t.id] = el;
                        }}
                        role="tab"
                        id={`tab-${t.id}`}
                        aria-selected={tab === t.id}
                        aria-controls={`panel-${t.id}`}
                        tabIndex={tab === t.id ? 0 : -1}
                        onClick={() => setTab(t.id)}
                        onKeyDown={(e) => onTabKeyDown(e, index)}
                        className={cn(
                            'shrink-0 flex items-center gap-2 rounded-full px-3 py-2 font-display text-base whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink',
                            tab === t.id ? 'bg-card text-ink' : 'text-muted hover:text-ink',
                        )}
                    >
                        {t.label}
                        {t.count !== undefined && (
                            <span className={cn('font-sans text-xs', t.alert ? 'rounded-full bg-bad px-1.5 text-card' : 'text-muted')}>{t.count}</span>
                        )}
                    </button>
                ))}
            </div>

            <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="space-y-6">
                {tab === 'schema' && (
                    <>
                        <MethodPills methods={result.schema.methods} />
                        <EligibilitySummary items={result.schema.items} />
                        <SchemaList items={result.schema.items} />
                        {result.schema.starter && (
                            <Card header={<span className="text-sm text-ink">Structured data this page could use</span>}>
                                <SuggestionPanel suggestion={result.schema.starter} />
                            </Card>
                        )}
                    </>
                )}
                {tab === 'tracking' && (
                    <>
                        <MethodPills methods={result.tracking.methods} />
                        <TrackingView tracking={result.tracking} ads={result.ads} />
                    </>
                )}
                {tab === 'runtime' && result.runtime && <RuntimeView runtime={result.runtime} />}
                {tab === 'page' && <PageView result={result} />}
                {tab === 'report' && <ReportPanel report={report} />}
                {tab === 'issues' && <IssueList issues={result.issues} />}
            </div>
        </>
    );
};

const Summary: React.FC<{ report: Report; onOpenReport: () => void }> = ({ report, onOpenReport }) => (
    <section aria-label="Summary" className="grid overflow-hidden rounded-lg md:grid-cols-2 print:hidden">
        <div className="flex flex-col items-start justify-between gap-8 bg-accent p-6 text-ink sm:p-8">
            <h2 className="text-2xl leading-tight font-medium sm:text-3xl">{report.headline}</h2>
            <Button type="button" onClick={onOpenReport}>
                Open client report
            </Button>
        </div>
        <div className="bg-ink p-6 text-ground sm:p-8">
            {report.fixFirst.length > 0 ? (
                <>
                    <h3 className="text-lg">Fix first</h3>
                    <ol className="mt-4 divide-y divide-ground/15 text-sm text-ground/75">
                        {report.fixFirst.slice(0, 3).map((f) => (
                            <li key={f.ruleId} className="py-3 first:pt-0 last:pb-0">
                                <span className="block text-base text-ground">{f.title}</span>
                                {f.why}
                            </li>
                        ))}
                    </ol>
                </>
            ) : (
                <p className="text-sm text-ground/75">The report lists everything that was checked.</p>
            )}
        </div>
    </section>
);

const URL_SOURCE_LABEL = { given: 'entered', canonical: 'from the canonical link', 'og:url': 'from og:url', none: '' } as const;

const ResultHeader: React.FC<{ result: ScanResult }> = ({ result }) => {
    const line = 'flex flex-wrap items-baseline gap-x-3 gap-y-1';
    if (result.source === 'paste') {
        return (
            <div className="space-y-1.5">
                <div className={line}>
                    <span className="font-display text-xl text-ink">Pasted HTML</span>
                    <span className="text-xs text-muted">{formatBytes(result.htmlBytes)}</span>
                    {result.url && <code className="text-sm font-mono text-soft break-all">{result.url}</code>}
                </div>
                {result.paste && result.paste.urlSource !== 'none' && result.paste.urlSource !== 'given' && (
                    <p className="text-xs text-muted">Page URL {URL_SOURCE_LABEL[result.paste.urlSource]}, used to resolve relative links.</p>
                )}
            </div>
        );
    }
    const fetch = result.fetch;
    const redirected = fetch && fetch.finalUrl !== result.url;
    return (
        <div className="space-y-1.5">
            <div className={line}>
                <span className="font-display text-xl text-ink break-all">{fetch?.finalUrl ?? result.url}</span>
                {result.httpStatus !== undefined && (
                    <span className={cn('text-xs', result.httpStatus < 400 ? 'text-muted' : 'text-warn')}>HTTP {result.httpStatus}</span>
                )}
            </div>
            {fetch && (
                <p className="text-xs text-muted">
                    {result.runtime ? 'Also run in a real browser. ' : ''}Fetched by {fetch.via}
                    {fetch.fetchedAs === 'googlebot' ? ' as Googlebot' : ''}
                    {redirected && (
                        <>
                            , redirected from <span className="break-all">{result.url}</span>
                        </>
                    )}
                </p>
            )}
        </div>
    );
};
