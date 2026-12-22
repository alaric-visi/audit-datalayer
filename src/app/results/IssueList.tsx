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
        <div className="flex gap-3 rounded-lg bg-card px-4 py-3">
            <Icon className={cn('w-4 h-4 mt-0.5 shrink-0', className)} role="img" aria-label={label} />
            <div className="min-w-0 space-y-1">
                <p className="text-sm text-ink leading-relaxed wrap-anywhere">{issue.message}</p>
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
                    <code tabIndex={0} className="block overflow-x-auto whitespace-pre rounded bg-ground px-2 py-1 text-xs text-muted">
                        {issue.snippet}
                    </code>
                )}
            </div>
        </div>
    );
};

export const IssueList: React.FC<{ issues: Issue[] }> = ({ issues }) =>
    issues.length ? (
        <div className="space-y-2">
            <LimitedList items={issues} noun="issues">
                {(issue, index) => <IssueCard key={index} issue={issue} />}
            </LimitedList>
        </div>
    ) : (
        <EmptyNote>No problems found.</EmptyNote>
    );
