import React from 'react';
import { CONSENT_LABEL, describeCell } from '../../engine/report';
import type { ClickIdCheck, ConsentComparison, ConsentState } from '../../engine/types';
import { cn } from '../ui';
import { DataTable, SectionHeading } from './shared';

const STATES: ConsentState[] = ['none', 'accept', 'reject'];

export const ConsentComparisonTable: React.FC<{ comparison: ConsentComparison }> = ({ comparison }) => {
    const column = (state: ConsentState) => comparison.columns.find((c) => c.state === state)!;
    const notes = STATES.map((s) => ({ state: s, note: column(s).note })).filter((n) => n.note);
    return (
        <section className="space-y-3">
            <SectionHeading>Cookie banner test</SectionHeading>
            <DataTable
                head={['', ...STATES.map((s) => CONSENT_LABEL[s])]}
                rows={[
                    ...comparison.rows.map((row) => [
                        row.vendor,
                        ...STATES.map((s) => {
                            const text = describeCell(comparison, row, s);
                            const { requests, consent } = row.cells[s];
                            // Anything sent after a rejection needs a look, unless it tells Google that consent was denied.
                            const wrong = s === 'reject' && requests > 0 && consent !== 'denied';
                            return (
                                <span key={s} className={cn(wrong && 'text-bad')}>
                                    {text}
                                </span>
                            );
                        }),
                    ]),
                    ['Tracking cookies', ...STATES.map((s) => (column(s).ran ? column(s).cookies.join(', ') || 'None' : 'Not tested'))],
                ]}
            />
            {notes.map(({ state, note }) => (
                <p key={state} className="text-xs text-muted">
                    {CONSENT_LABEL[state]}: {note}
                </p>
            ))}
            <p className="text-xs text-muted">
                Accepted and rejected columns cover the rest of this visit and one more view of the page. Only cookies set by the page itself are counted.
            </p>
        </section>
    );
};

export const ClickIdTable: React.FC<{ checks: ClickIdCheck[] }> = ({ checks }) => (
    <section className="space-y-3">
        <SectionHeading>Ad click tracking test</SectionHeading>
        <DataTable
            head={['Parameter', 'After redirects', 'End of visit', 'Saved in a cookie']}
            rows={checks.map(({ parameter, landed, kept, cookie }) => [
                <code key="name">{parameter}</code>,
                landed ? 'Kept' : 'Lost',
                kept ? 'Kept' : landed ? 'Removed by a script' : 'Lost',
                !cookie
                    ? '–'
                    : cookie.stored
                      ? `Yes, ${cookie.name}`
                      : cookie.tested
                        ? `No (${cookie.vendor} should set ${cookie.name})`
                        : 'Not tested without consent',
            ])}
        />
    </section>
);
