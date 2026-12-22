import React from 'react';
import { ArrowRight } from 'lucide-react';

const CONSENT = [
    { tool: 'Google Analytics', none: 'Waits', accept: 'Runs', reject: 'Waits', wrong: false },
    { tool: 'Google Ads', none: 'Waits', accept: 'Runs', reject: 'Waits', wrong: false },
    { tool: 'Meta Pixel', none: 'Runs', accept: 'Runs', reject: 'Runs', wrong: true },
];
const card = 'rounded-lg bg-card shadow-[0_2px_16px_rgb(32_32_32/0.07)]';

/** Fills the results area before the first scan, to show what a scan finds. */
export const ExampleFindings: React.FC = () => (
    <figure aria-label="Example of what a scan finds" className="m-0 w-full max-w-xl">
        <div className={`${card} p-5 sm:p-6`}>
            <p className="font-display text-lg">Cookie banner test</p>
            <table className="mt-3 w-full text-left text-sm">
                <thead className="text-xs text-muted">
                    <tr>
                        <th className="pr-2 pb-2 align-bottom font-normal">Tool</th>
                        <th className="pr-2 pb-2 align-bottom font-normal">No choice</th>
                        <th className="pr-2 pb-2 align-bottom font-normal">Accepted</th>
                        <th className="pr-2 pb-2 align-bottom font-normal">Rejected</th>
                    </tr>
                </thead>
                <tbody>
                    {CONSENT.map((row) => (
                        <tr key={row.tool} className="border-t border-line">
                            <th className="py-2.5 pr-2 font-normal">{row.tool}</th>
                            <td className={row.wrong ? 'font-medium text-bad' : 'text-soft'}>{row.none}</td>
                            <td className="text-soft">{row.accept}</td>
                            <td className={row.wrong ? 'font-medium text-bad' : 'text-soft'}>{row.reject}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
        <div className="relative mt-3 grid gap-3 sm:-mt-3 sm:grid-cols-2 sm:pl-10">
            <div className="rounded-lg bg-accent p-5 text-ink">
                <p className="text-sm">Fix first</p>
                <p className="mt-6 font-display text-xl leading-snug">Meta Pixel ignores a rejection</p>
            </div>
            <div className={`${card} p-5`}>
                <p className="text-sm text-muted">Product price</p>
                <p className="mt-6 flex flex-wrap items-center gap-2 font-mono text-sm">
                    <del className="text-bad">"£10"</del>
                    <ArrowRight className="h-4 w-4 text-muted" aria-label="becomes" />
                    <ins className="text-good no-underline">"10.00"</ins>
                </p>
                <p className="mt-2 text-xs text-muted">Corrected code, ready to copy</p>
            </div>
        </div>
        <figcaption className="mt-5 text-xs text-muted sm:pl-10">Example results. Yours appear here after a scan.</figcaption>
    </figure>
);
