import React from 'react';
import { RULES } from '../../engine/rules';
import type { Issue } from '../../engine/types';
import { cn } from '../ui';
import { EmptyNote, LimitedList, SEVERITY_STYLE } from './shared';

const AREA_LABEL = { fetch: 'Fetch', seo: 'Search', schema: 'Structured data', tracking: 'Tracking', runtime: 'Runtime' } as const;

const IssueCard: React.FC<{ issue: Issue }> = ({ issue }) => {
    const { icon: Icon, className, label } = SEVERITY_STYLE[issue.severity];
    const rule = RULES[issue.ruleId];
    const docs = issue.docsUrl ?? rule.docs;
    return (
        <div className="grid gap-x-10 gap-y-2 border-t border-rule py-5 md:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
            <p className={cn('flex items-center gap-2 self-start text-sm font-medium', className)}>
                <Icon className="w-4 h-4 shrink-0" aria-hidden />
                {label}
            </p>
            <div className="min-w-0 max-w-3xl space-y-2">
                <p className="text-base text-ink leading-relaxed wrap-anywhere">{issue.message}</p>
                {rule.fix && (
                    <p className="text-sm text-muted leading-relaxed">
                        <span className="font-medium">To fix:</span> {rule.fix}
                    </p>
                )}
                <p className="flex flex-wrap gap-x-3 text-xs text-muted">
                    <span>{AREA_LABEL[issue.area]}</span>
                    {issue.location && <span>{issue.location}</span>}
                    {docs && (
                        <a
                            href={docs}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Google's documentation on ${rule.title}, opens in a new tab`}
                            className="text-soft underline underline-offset-2 hover:text-ink"
                        >
                            Google's documentation
                        </a>
                    )}
                </p>
                {issue.snippet && (
                    <code tabIndex={0} className="block overflow-x-auto whitespace-pre rounded bg-panel px-3 py-2 text-xs text-muted">
                        {issue.snippet}
                    </code>
                )}
            </div>
        </div>
    );
};

export const IssueList: React.FC<{ issues: Issue[] }> = ({ issues }) =>
    issues.length ? (
        <div className="border-b border-rule">
            <LimitedList items={issues} noun="issues">
                {(issue, index) => <IssueCard key={index} issue={issue} />}
            </LimitedList>
        </div>
    ) : (
        <EmptyNote>No problems found.</EmptyNote>
    );
