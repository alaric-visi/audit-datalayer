import React, { useEffect, useState } from 'react';
import { ExampleFindings } from './ExampleFindings';
import { type Mode, ScanForm } from './ScanForm';
import { ScanLog } from './ScanLog';
import { ScanResults } from './ScanResults';
import { BackToTools } from './ui';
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

    // Always start at the top, including after a refresh.
    useEffect(() => {
        window.history.scrollRestoration = 'manual';
        window.scrollTo(0, 0);
    }, []);

    return (
        <div className="min-h-screen bg-ground font-sans text-ink selection:bg-accent selection:text-ink print:bg-white">
            <main className="grid min-h-screen lg:grid-cols-[minmax(22rem,2fr)_minmax(0,3fr)] print:block">
                <div className="min-w-0 space-y-8 px-5 py-8 sm:px-10 lg:py-12 xl:pl-16 print:hidden">
                    {backHref && <BackToTools href={backHref} label={backLabel} className="text-sm" />}
                    <header>
                        <h1 className="text-4xl leading-none font-medium tracking-tight sm:text-5xl">Audit DataLayer</h1>
                        <p className="mt-5 max-w-lg text-lg leading-snug text-soft">
                            Audit one page's search setup, structured data, tracking and cookie consent, then send the findings as a client report.
                        </p>
                    </header>
                    <ScanForm
                        mode={mode}
                        onModeChange={setMode}
                        scanning={scanning}
                        onScan={(request) => void scan(request)}
                        onCancel={cancel}
                        proxyEndpoint={proxyEndpoint}
                        captureEndpoint={captureEndpoint}
                        publicFallback={publicFallback}
                    />
                    <ScanLog logs={logs} onClear={clearLogs} />
                </div>

                <div className="min-w-0 space-y-6 bg-panel px-5 py-8 sm:px-10 lg:py-12 xl:pr-16 print:bg-white print:p-0">
                    {scanning && (
                        <div role="status" className="flex min-h-80 flex-col items-center justify-center gap-6 lg:min-h-[70vh]">
                            <p className="text-center font-display text-2xl">{progress}…</p>
                            <div className="tracer w-full max-w-sm" />
                        </div>
                    )}

                    {!scanning && error && (
                        <div role="alert" className="rounded-lg bg-bad-soft p-6 text-sm text-bad">
                            {error}
                        </div>
                    )}

                    {!scanning && !result && !error && (
                        <div className="flex items-center justify-center lg:min-h-[80vh]">
                            <ExampleFindings />
                        </div>
                    )}

                    {!scanning && result && <ScanResults key={result.scannedAt} result={result} onPasteInstead={() => setMode('paste')} />}
                </div>
            </main>
        </div>
    );
};

export default DatalayerExplorer;
