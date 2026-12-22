import React from 'react';
import type { EntryValidation } from '../../engine/types';
import { Badge, FindingList } from './shared';

export const EntryValidationPanel: React.FC<{ validation: EntryValidation }> = ({ validation }) => {
    const problems = validation.findings.filter((f) => f.severity !== 'info').length;
    return (
        <div className="px-4 py-3 space-y-2 border-b border-line">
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
