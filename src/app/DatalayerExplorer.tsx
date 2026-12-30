import React, { useEffect, useRef, useState } from 'react';
import { Mark, Wordmark } from './Brand';
import { ChecksOverview } from './ChecksOverview';
import { ExampleFindings } from './ExampleFindings';
import { type Mode, ScanForm } from './ScanForm';
import { ScanLog } from './ScanLog';
import { ScanResults } from './ScanResults';
import { BackToTools, Button, cn } from './ui';
import { useScan } from './useScan';

export interface DatalayerExplorerProps {
    backHref?: string | null;
    backLabel?: string;
    /** Your own fetch function (see fetch-page.ts). Set to null to use public proxies only. */
    proxyEndpoint?: string | null;
    /** Offer the visitor a public proxy (allorigins) for when yours fails or is blocked. Off until they tick it, because the third party sees the URL. */
    publicFallback?: boolean;
    /** Per-request timeout in the browser. Keep above the function's own 15 s upstream budget. */
    timeoutMs?: number;
    /** Headless browser capture function (see capture-page.mts). Set to null to hide "Run in a real browser". */
    captureEndpoint?: string | null;
}

export const DatalayerExplorer: React.FC<DatalayerExplorerProps> = ({
    backHref = null,
    backLabel = 'Back to Tools',
    proxyEndpoint = '/api/fetch-page',
    publicFallback = true,
    timeoutMs = 25_000,
    captureEndpoint = '/api/capture-page',
}) => {
    const [mode, setMode] = useState<Mode>('url');
    const { scan, cancel, clearLogs, scanning, progress, logs, result, error } = useScan({ proxyEndpoint, captureEndpoint, timeoutMs });

    /** Whether the form is open above the results. Without results it always shows. */
    const [formOpen, setFormOpen] = useState(false);
    const stage = useRef<HTMLDivElement>(null);
    const showForm = !result || formOpen;

    // On a phone the progress sits below the form.
    useEffect(() => {
        if (scanning && window.innerWidth < 1024) stage.current?.scrollIntoView?.({ block: 'nearest' });
    }, [scanning]);

    useEffect(() => {
        if (!formOpen) return;
        window.scrollTo(0, 0);
        document.getElementById(mode === 'url' ? 'scan-url' : 'paste-html')?.focus({ preventScroll: true });
        // Only when the form opens, not each time the mode changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [formOpen]);

    // Always start at the top, including after a refresh.
    useEffect(() => {
        window.history.scrollRestoration = 'manual';
        window.scrollTo(0, 0);
    }, []);

    return (
        <div className="flex min-h-screen flex-col bg-ground font-sans text-ink selection:bg-accent selection:text-ink print:bg-white">
            <header className="page-width flex min-h-20 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-4 print:hidden">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
                    <Wordmark />
                    {backHref && <BackToTools href={backHref} label={backLabel} className="text-sm" />}
                </div>
                {result ? (
                    <Button type="button" variant={formOpen ? 'outline' : 'default'} aria-expanded={formOpen} onClick={() => setFormOpen(!formOpen)}>
                        {formOpen ? 'Close form' : 'New scan'}
                    </Button>
                ) : (
                    <a href="#checks" className="hidden rounded-full bg-line px-5 py-2 sm:block font-display transition-colors hover:bg-rule">
                        What gets checked
                    </a>
                )}
            </header>

            <main className="flex-1">
                <div hidden={!showForm} className={cn('grid print:hidden', result ? 'page-width pb-12' : 'lg:min-h-[calc(100svh-8rem)] lg:grid-cols-2')}>
                    <div
                        className={cn(
                            'min-w-0',
                            result
                                ? 'grid gap-x-12 gap-y-6 border-y border-rule py-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]'
                                : 'hero-column flex flex-col justify-center gap-9 py-8 lg:py-12',
                        )}
                    >
                        {result ? (
                            <h2 className="text-3xl leading-tight font-medium">Scan another page</h2>
                        ) : (
                            <div>
                                <h1 className="text-[2.5rem] leading-[1.08] font-medium tracking-tight text-balance sm:text-5xl xl:text-[3.5rem]">
                                    See what a page <span className="headline-mark">tells Google</span> and what it tracks.
                                </h1>
                                <p className="mt-6 max-w-lg text-lg leading-snug text-soft">
                                    Audit one page's search setup, structured data, tracking and cookie consent, then send the findings as a client report.
                                </p>
                            </div>
                        )}
                        <ScanForm
                            mode={mode}
                            onModeChange={setMode}
                            scanning={scanning}
                            onScan={(request) => {
                                setFormOpen(false);
                                void scan(request);
                            }}
                            proxyEndpoint={proxyEndpoint}
                            captureEndpoint={captureEndpoint}
                            publicFallback={publicFallback}
                        />
                    </div>

                    {!result && (
                        <div ref={stage} className="min-w-0 overflow-x-clip bg-panel px-5 sm:px-10 xl:px-16">
                            <div className="flex items-center justify-center py-14 lg:sticky lg:top-0 lg:min-h-[calc(100svh-5rem)]">
                                {scanning ? (
                                    <div role="status" className="flex min-h-80 w-full flex-col items-center justify-center gap-6">
                                        <p className="text-center font-display text-2xl text-balance sm:text-3xl">{progress}…</p>
                                        <div className="tracer w-full max-w-sm" />
                                        <Button type="button" variant="outline" onClick={cancel}>
                                            Cancel
                                        </Button>
                                    </div>
                                ) : error ? (
                                    <div role="alert" className="w-full max-w-xl rounded-lg bg-card p-6 text-bad shadow-[0_2px_16px_rgb(32_32_32/0.07)]">
                                        {error}
                                    </div>
                                ) : (
                                    <ExampleFindings />
                                )}
                            </div>
                        </div>
                    )}
                </div>

                {result ? (
                    <div className="page-width space-y-8 pt-4 pb-20 print:max-w-none print:p-0">
                        <ScanResults
                            key={result.scannedAt}
                            result={result}
                            onPasteInstead={() => {
                                setMode('paste');
                                setFormOpen(true);
                            }}
                        />
                    </div>
                ) : (
                    <ChecksOverview />
                )}
            </main>

            <footer className="m-3 grid gap-12 overflow-hidden rounded-xl bg-ink p-6 text-ground sm:m-5 sm:p-10 lg:grid-cols-[minmax(0,1fr)_auto] print:hidden">
                <div className="flex min-w-0 flex-col justify-between gap-10">
                    <Wordmark />
                    <div className="max-w-3xl">
                        <ScanLog logs={logs} onClear={clearLogs} />
                    </div>
                </div>
                <Mark className="hidden h-72 w-90 text-accent lg:block" />
            </footer>
        </div>
    );
};

export default DatalayerExplorer;
