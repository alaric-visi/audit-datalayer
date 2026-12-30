import React from 'react';

/** Three stacked layers, as in the favicon. */
export const Mark: React.FC<{ className?: string }> = ({ className }) => (
    <svg viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="4" className={className} aria-hidden="true">
        <path d="M0 2h20M0 8h13M0 14h7" />
    </svg>
);

export const Wordmark: React.FC = () => (
    <span className="inline-flex items-center gap-2.5 font-display text-xl font-medium tracking-tight whitespace-nowrap">
        <Mark className="h-4 w-5 text-accent" />
        Audit DataLayer
    </span>
);
