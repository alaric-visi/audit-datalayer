import React from 'react';
import { ArrowRight, Braces, Cookie } from 'lucide-react';

/** When each tool sent something, as a percentage of the visit. The visitor accepts cookies at CONSENT_AT. */
const CONSENT_AT = 52;
const LANES = [
    { tool: 'Google Analytics', sent: [58, 72, 90] },
    { tool: 'Google Ads', sent: [61, 84] },
    { tool: 'Meta Pixel', sent: [12, 34, 66, 88] },
];
const card = 'settle rounded-lg bg-card shadow-[0_2px_16px_rgb(32_32_32/0.07)]';
const icon = 'grid h-10 w-10 shrink-0 place-items-center rounded-full';

/** Fills the results area before the first scan, to show what a scan finds. */
export const ExampleFindings: React.FC = () => (
    <figure aria-label="Example of what a scan finds" className="m-0 w-full max-w-xl">
        <div className={`${card} [--from:3rem]`}>
            <div className="border-b border-line px-5 py-4 sm:px-6">
                <p className="font-display text-lg">Tag requests</p>
                <p className="text-xs text-muted">One visit, before and after accepting cookies</p>
            </div>
            <div className="px-5 pt-3 pb-5 sm:px-6">
                <div className="grid grid-cols-[6.5rem_1fr] text-xs text-muted sm:grid-cols-[8.5rem_1fr]">
                    <span />
                    <span style={{ paddingLeft: `${CONSENT_AT}%` }}>
                        <span className="block border-l border-ink pl-2 text-ink">Accepts</span>
                    </span>
                </div>
                {LANES.map(({ tool, sent }) => (
                    <div key={tool} className="grid grid-cols-[6.5rem_1fr] items-center text-xs sm:grid-cols-[8.5rem_1fr] sm:text-sm">
                        <span>{tool}</span>
                        <span className="relative block h-11">
                            <span className="absolute inset-x-0 top-1/2 border-t border-line" />
                            <span className="absolute inset-y-0 border-l border-ink" style={{ left: `${CONSENT_AT}%` }} />
                            {sent.map((at) => (
                                <span
                                    key={at}
                                    className={`ping absolute top-1/2 h-3 w-3 rounded-full border-2 ${at < CONSENT_AT ? 'border-accent bg-accent' : 'border-control bg-card'}`}
                                    style={{ left: `${at}%`, animationDelay: `${500 + at * 14}ms` }}
                                />
                            ))}
                        </span>
                    </div>
                ))}
            </div>
        </div>
        <div className="relative mt-3 grid gap-3 sm:-mt-4 sm:grid-cols-2 sm:gap-5 lg:-mx-6">
            <div className={`${card} p-5 [--from:-3rem] [animation-delay:120ms]`}>
                <div className="flex items-start justify-between gap-3">
                    <p className="text-sm text-muted">Fix first</p>
                    <span className={`${icon} -mt-1 bg-accent-soft text-bad`}>
                        <Cookie className="h-5 w-5" aria-hidden="true" />
                    </span>
                </div>
                <p className="mt-2 font-display text-xl leading-snug">Meta Pixel runs before consent</p>
            </div>
            <div className={`${card} p-5 [--from:5rem] [animation-delay:220ms] sm:translate-y-6`}>
                <div className="flex items-start justify-between gap-3">
                    <p className="text-sm text-muted">Product price</p>
                    <span className={`${icon} -mt-1 bg-panel text-soft`}>
                        <Braces className="h-5 w-5" aria-hidden="true" />
                    </span>
                </div>
                <p className="mt-2 flex flex-wrap items-center gap-2 font-mono text-sm">
                    <del className="text-bad">"£10"</del>
                    <ArrowRight className="h-4 w-4 text-muted" aria-label="becomes" />
                    <ins className="text-good no-underline">"10.00"</ins>
                </p>
                <p className="mt-2 text-xs text-muted">Corrected code, ready to copy</p>
            </div>
        </div>
        <figcaption className="mt-6 text-xs text-muted sm:mt-12">Example results. Yours replace this page after a scan.</figcaption>
    </figure>
);
