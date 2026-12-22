import React from 'react';
import { AlertCircle, AlertTriangle, Check, Info, X } from 'lucide-react';
import type { Finding, Method } from '../../engine/types';
import { Button, cn } from '../ui';

export const JsonBlock: React.FC<{ value: unknown }> = ({ value }) => (
    <div role="group" aria-label="Data" tabIndex={0} className="max-h-[28rem] overflow-auto bg-ink p-4">
        <pre className="text-xs font-mono text-ground leading-relaxed whitespace-pre">{JSON.stringify(value, null, 2)}</pre>
    </div>
);

export const Badge: React.FC<{ children: React.ReactNode; tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue'; title?: string }> = ({
    children,
    tone = 'neutral',
    title,
}) => (
    <span
        title={title}
        className={cn(
            'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium',
            tone === 'neutral' && 'bg-panel text-soft',
            tone === 'green' && 'bg-good-soft text-good',
            tone === 'amber' && 'bg-warn-soft text-warn',
            tone === 'red' && 'bg-bad-soft text-bad',
            tone === 'blue' && 'bg-bronze-soft text-bronze',
        )}
    >
        {children}
    </span>
);

export const Card: React.FC<{ header: React.ReactNode; children: React.ReactNode }> = ({ header, children }) => (
    <div className="overflow-hidden rounded-lg bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">{header}</div>
        {children}
    </div>
);

export const SectionHeading: React.FC<{ children: React.ReactNode; count?: number }> = ({ children, count }) => (
    <h3 className="flex items-center gap-2 text-xl font-medium text-ink">
        {children}
        {count !== undefined && <span className="text-muted font-normal">{count}</span>}
    </h3>
);

/** The first column is the row's heading. */
export const DataTable: React.FC<{ head: string[]; rows: React.ReactNode[][] }> = ({ head, rows }) => (
    <div role="group" aria-label={`${head[0] || 'Results'} table`} tabIndex={0} className="overflow-x-auto rounded-lg bg-card">
        <table className="w-full text-sm">
            <thead className="border-b border-line text-left text-xs text-muted">
                <tr>
                    {head.map((text, i) =>
                        text ? (
                            <th key={i} scope="col" className="px-4 py-2 font-medium whitespace-nowrap">
                                {text}
                            </th>
                        ) : (
                            <td key={i} />
                        ),
                    )}
                </tr>
            </thead>
            <tbody className="divide-y divide-line">
                {rows.map((cells, r) => (
                    <tr key={r} className="align-top">
                        {cells.map((cell, i) =>
                            i === 0 ? (
                                <th key={i} scope="row" className="px-4 py-2 text-left font-normal text-ink">
                                    {cell}
                                </th>
                            ) : (
                                <td key={i} className="px-4 py-2 text-soft wrap-anywhere">
                                    {cell}
                                </td>
                            ),
                        )}
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

export const EmptyNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <p className="rounded-lg border border-dashed border-control px-4 py-6 text-sm text-muted">{children}</p>
);

export const Chips: React.FC<{ label: string; values: string[] }> = ({ label, values }) =>
    values.length ? (
        <div className="space-y-1.5">
            <div className="text-xs text-muted">{label}</div>
            <div className="flex flex-wrap gap-1.5">
                {values.map((v) => (
                    <code key={v} className="rounded bg-panel px-2 py-0.5 text-xs text-soft">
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
                    method.found ? 'border-good-soft bg-good-soft text-good' : 'border-line text-muted',
                )}
            >
                {method.found ? <Check className="w-3 h-3" aria-hidden /> : <X className="w-3 h-3" aria-hidden />}
                <span>
                    {method.name}
                    <span className="sr-only">{method.found ? ' found' : ' not found'}</span>
                </span>
                {method.details && <span className="font-normal">({method.details})</span>}
            </div>
        ))}
    </div>
);

/** Renders long lists a page at a time, because hundreds of cards make the tab slow to open. */
export function LimitedList<T>({
    items,
    limit = 25,
    noun,
    children,
}: {
    items: T[];
    limit?: number;
    noun: string;
    children: (item: T, index: number) => React.ReactNode;
}) {
    const [showAll, setShowAll] = React.useState(false);
    const shown = showAll ? items : items.slice(0, limit);
    return (
        <>
            {shown.map(children)}
            {shown.length < items.length && (
                <Button type="button" variant="outline" size="sm" onClick={() => setShowAll(true)}>
                    Show all {items.length} {noun}
                </Button>
            )}
        </>
    );
}

export const SEVERITY_STYLE = {
    error: { icon: AlertCircle, className: 'text-bad', label: 'Error' },
    warning: { icon: AlertTriangle, className: 'text-warn', label: 'Warning' },
    info: { icon: Info, className: 'text-bronze', label: 'Note' },
} as const;

export const FindingList: React.FC<{ findings: Finding[] }> = ({ findings }) =>
    findings.length ? (
        <ul className="space-y-1.5">
            {findings.map((f, i) => {
                const style = SEVERITY_STYLE[f.severity];
                const Icon = style.icon;
                return (
                    <li key={i} className="flex gap-2 text-xs leading-relaxed">
                        <Icon className={cn('w-3.5 h-3.5 mt-0.5 shrink-0', style.className)} aria-label={style.label} />
                        <span className="text-soft min-w-0">
                            {f.message}
                            {f.path && <code className="ml-2 text-muted break-all">{f.path}</code>}
                        </span>
                    </li>
                );
            })}
        </ul>
    ) : null;
