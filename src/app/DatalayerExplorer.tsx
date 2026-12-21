import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, Loader2, Radar, ShieldAlert, X } from 'lucide-react';
import { BackToTools, Button, Input, Textarea, cn } from './ui';
import {
    formatBytes,
    normalizeUrl,
    scanHtml,
    scanUrl,
    scanUrlWithBrowser,
    validatePastedHtml,
} from './extraction-utils';
import { allOrigins, directFetch, type Fetcher, FetcherError, netlifyProxy } from './fetchers';
import { isAbortError } from './html-utils';
import { plural } from './schema-extraction';
import { EligibilitySummary, IssueList, MethodPills, RuntimeView, SchemaList, TrackingView } from './result-views';
import type { LogEntry, LogLevel, ScanResult, UserAgentChoice } from './types';

export interface DatalayerExplorerProps {
    backHref?: string | null;
    backLabel?: string;
    /** Your own fetch function (see fetch-page.ts). Set to null to use public proxies only. */
    proxyEndpoint?: string | null;
    /** Fall back to a public proxy (allorigins) when your proxy fails or is blocked. The third party sees the URL. */
    publicFallback?: boolean;
    /** Per-request timeout in the browser. Keep above the function's own 15 s upstream budget. */
    timeoutMs?: number;
    /** Headless browser capture function (see capture-page.mts). Set to null to hide "Run in a real browser". */
    captureEndpoint?: string | null;
}

type TabId = 'schema' | 'tracking' | 'runtime' | 'issues';
type Mode = 'url' | 'paste';

const now = () => new Date().toLocaleTimeString([], { hour12: false });
const MAX_FILE_BYTES = 15 * 1024 * 1024;

export const DatalayerExplorer: React.FC<DatalayerExplorerProps> = ({
    backHref = null,
    backLabel = 'Back to Tools',
    proxyEndpoint = '/api/fetch-page',
    publicFallback = true,
    timeoutMs = 25_000,
    captureEndpoint = '/api/capture-page',
}) => {
    const [mode, setMode] = useState<Mode>('url');
    const [useBrowser, setUseBrowser] = useState(false);
    const [acceptConsent, setAcceptConsent] = useState(true);
    const [input, setInput] = useState('');
    const [userAgent, setUserAgent] = useState<UserAgentChoice>('browser');
    const [pasted, setPasted] = useState('');
    const [pastedFile, setPastedFile] = useState<{ name: string; size: number; text: string } | null>(null);
    const [pasteUrl, setPasteUrl] = useState('');
    const [formError, setFormError] = useState<{ field: 'url' | 'html' | 'pasteUrl'; message: string } | null>(null);

    const [scanning, setScanning] = useState(false);
    const [progress, setProgress] = useState('');
    const [logs, setLogs] = useState<LogEntry[]>([{ timestamp: '--:--:--', message: 'Ready', type: 'info' }]);
    const [result, setResult] = useState<ScanResult | null>(null);
    const [scanError, setScanError] = useState<string | null>(null);
    const [tab, setTab] = useState<TabId>('schema');

    const abortRef = useRef<AbortController | null>(null);
    const logContainerRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({ schema: null, tracking: null, runtime: null, issues: null });

    const { pageFetchers, containerFetchers } = useMemo(() => {
        const own: Fetcher[] = proxyEndpoint ? [netlifyProxy(proxyEndpoint)] : [];
        const fallback: Fetcher[] = publicFallback ? [allOrigins()] : [];
        // gtm.js may be readable directly, which saves a proxy call if the own proxy is unavailable.
        return { pageFetchers: [...own, ...fallback], containerFetchers: [...own, directFetch(), ...fallback] };
    }, [proxyEndpoint, publicFallback]);

    const addLog = useCallback((message: string, type: LogLevel) => {
        setLogs((prev) => [...prev, { timestamp: now(), message, type }]);
    }, []);

    // Ensure page always starts at top on initial load or refresh
    useEffect(() => {
        if (typeof window !== 'undefined') {
            if ('scrollRestoration' in window.history) {
                window.history.scrollRestoration = 'manual';
            }
            window.scrollTo(0, 0);
        }
    }, []);

    useEffect(() => {
        setLogs([{ timestamp: now(), message: 'Ready', type: 'info' }]);
    }, []);

    useEffect(() => () => abortRef.current?.abort(), []);

    // Scroll only the inner log container box, never the browser window
    useEffect(() => {
        if (logContainerRef.current) {
            logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
        }
    }, [logs.length]);

    const switchMode = (next: Mode) => {
        setMode(next);
        setFormError(null);
    };

    const loadFile = async (file: File | undefined) => {
        if (!file) return;
        if (file.size > MAX_FILE_BYTES) {
            setFormError({ field: 'html', message: `That file is ${formatBytes(file.size)}. The limit is ${formatBytes(MAX_FILE_BYTES)}.` });
            return;
        }
        const text = await file.text();
        setPastedFile({ name: file.name, size: file.size, text });
        setFormError(null);
    };

    const scanOptions = { fetchers: pageFetchers, containerFetchers, timeoutMs, onProgress: setProgress, onLog: addLog };

    /** Runs a scan with cancellation, progress and error handling. */
    const execute = useCallback(
        async (start: (signal: AbortSignal) => Promise<ScanResult>, fetching: boolean) => {
            abortRef.current?.abort();
            const controller = new AbortController();
            abortRef.current = controller;
            setScanning(true);
            setResult(null);
            setScanError(null);
            setProgress('Starting');

            try {
                const scan = await start(controller.signal);
                setResult(scan);
                setTab(
                    scan.blocked
                        ? 'issues'
                        : scan.runtime
                          ? 'runtime'
                          : scan.schema.items.length || !scan.tracking.ids.length
                            ? 'schema'
                            : 'tracking'
                );
                const errors = scan.issues.filter((i) => i.severity === 'error').length;
                addLog(
                    `Scan finished with ${plural(scan.issues.length, 'finding')}${errors ? `, ${plural(errors, 'error')}` : ''}`,
                    errors ? 'warning' : 'success'
                );
            } catch (error) {
                if (isAbortError(error)) {
                    addLog('Scan cancelled', 'info');
                } else {
                    const message = error instanceof Error ? error.message : 'Unknown error';
                    const definitive = error instanceof FetcherError && !error.retryable;
                    setScanError(
                        fetching && !definitive ? `Couldn't fetch the page. ${message} If the site blocks automated requests, use Paste HTML.` : message
                    );
                    addLog(`Scan failed: ${message}`, 'error');
                }
            } finally {
                if (abortRef.current === controller) {
                    abortRef.current = null;
                    setScanning(false);
                    setProgress('');
                }
            }
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [addLog, pageFetchers, containerFetchers, timeoutMs]
    );

    const runScan = async (event: React.FormEvent) => {
        event.preventDefault();

        if (mode === 'url') {
            const normalized = normalizeUrl(input);
            if ('error' in normalized) return setFormError({ field: 'url', message: normalized.error });
            if (!pageFetchers.length) return setFormError({ field: 'url', message: 'No proxy is configured, so URLs can’t be fetched. Use Paste HTML.' });
            setInput(normalized.url);
            setFormError(null);
            const withBrowser = useBrowser && !!captureEndpoint;
            return execute(
                (signal) =>
                    withBrowser
                        ? scanUrlWithBrowser(normalized.url, { ...scanOptions, userAgent, signal, captureEndpoint: captureEndpoint!, acceptConsent })
                        : scanUrl(normalized.url, { ...scanOptions, userAgent, signal }),
                true
            );
        }

        const html = pastedFile?.text ?? pasted;
        const htmlError = validatePastedHtml(html);
        if (htmlError) return setFormError({ field: 'html', message: htmlError });
        let pageUrl: string | undefined;
        if (pasteUrl.trim()) {
            const normalized = normalizeUrl(pasteUrl);
            if ('error' in normalized) return setFormError({ field: 'pasteUrl', message: normalized.error });
            pageUrl = normalized.url;
        }
        setFormError(null);
        return execute((signal) => scanHtml(html, { ...scanOptions, pageUrl, signal }), false);
    };

    const cancelScan = () => abortRef.current?.abort();

    const tabs: Array<{ id: TabId; label: string; count: number; alert?: boolean }> = result
        ? [
              { id: 'schema', label: 'Structured data', count: result.schema.items.length },
              { id: 'tracking', label: 'Tracking', count: result.tracking.ids.length + result.tracking.entries.length },
              ...(result.runtime
                  ? [{ id: 'runtime' as const, label: 'Runtime', count: result.runtime.pushes.length + result.runtime.hits.length }]
                  : []),
              { id: 'issues', label: 'Issues', count: result.issues.length, alert: result.issues.some((i) => i.severity === 'error') },
          ]
        : [];

    const onTabKeyDown = (event: React.KeyboardEvent, index: number) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        setTab(next.id);
        tabRefs.current[next.id]?.focus();
    };

    const errorFor = (field: 'url' | 'html' | 'pasteUrl') =>
        formError?.field === field ? (
            <p id={`${field}-error`} role="alert" className="text-xs text-red-400">
                {formError.message}
            </p>
        ) : null;

    const label = 'text-xs font-mono uppercase tracking-widest text-white/70 block';

    return (
        <div className="flex flex-col min-h-screen bg-black text-white font-sans selection:bg-white selection:text-black relative">
            <main className="flex-1 w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 pt-10 sm:pt-14 pb-20 relative">
                {backHref && (
                    <div className="font-mono text-sm mb-[clamp(20px,3vw,36px)] flex items-center gap-2 text-white/50">
                        <BackToTools href={backHref} label={backLabel} />
                    </div>
                )}

                <header className="mb-12">
                    <h1 className="m-0 text-4xl sm:text-5xl md:text-6xl leading-[1.05] tracking-tight font-medium mb-4">Audit DataLayer</h1>
                    <p className="m-0 text-lg text-white/60 leading-relaxed max-w-2xl">
                        Audit any page's Schema.org markup and Google tracking. Check GTM containers, GA4 tags, dataLayer events
                        and Consent Mode.
                    </p>
                </header>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                    {/* Controls */}
                    <div className="lg:col-span-1 space-y-6 min-w-0">
                        <form onSubmit={runScan} noValidate className="p-6 rounded-2xl bg-white/5 border border-white/10 space-y-5">
                            <div className="grid grid-cols-2 gap-1 rounded-lg bg-black/40 p-1" role="group" aria-label="Input method">
                                {(
                                    [
                                        ['url', 'Scan URL'],
                                        ['paste', 'Paste HTML'],
                                    ] as const
                                ).map(([id, text]) => (
                                    <button
                                        key={id}
                                        type="button"
                                        aria-pressed={mode === id}
                                        onClick={() => switchMode(id)}
                                        disabled={scanning}
                                        className={cn(
                                            'rounded-md px-2 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30',
                                            mode === id ? 'bg-white/15 text-white' : 'text-white/50 hover:text-white/80'
                                        )}
                                    >
                                        {text}
                                    </button>
                                ))}
                            </div>

                            {mode === 'url' ? (
                                <>
                                    <div className="space-y-2">
                                        <label htmlFor="scan-url" className={label}>
                                             Page URL
                                        </label>
                                        <Input
                                            id="scan-url"
                                            type="url"
                                            inputMode="url"
                                            autoComplete="url"
                                            placeholder="example.com/product"
                                            value={input}
                                            onChange={(e) => {
                                                setInput(e.target.value);
                                                if (formError) setFormError(null);
                                            }}
                                            aria-invalid={formError?.field === 'url'}
                                            aria-describedby={formError?.field === 'url' ? 'url-error' : undefined}
                                            className={cn('bg-transparent', formError?.field === 'url' ? 'border-red-400/60' : 'border-white/20 focus:border-white/40')}
                                        />
                                        {errorFor('url')}
                                    </div>
                                    {proxyEndpoint && (
                                        <div className="space-y-2">
                                            <label htmlFor="fetch-as" className={label}>
                                                Fetch as
                                            </label>
                                            <select
                                                id="fetch-as"
                                                value={userAgent}
                                                onChange={(e) => setUserAgent(e.target.value as UserAgentChoice)}
                                                className="h-10 w-full rounded-md border border-white/20 bg-black px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-white/30"
                                            >
                                                <option value="browser">Desktop browser</option>
                                                <option value="googlebot">Googlebot (smartphone)</option>
                                            </select>
                                            {userAgent === 'googlebot' && (
                                                <p className="text-xs text-white/40 leading-relaxed">
                                                    Shows what the site serves Google's crawler. Sites that verify Googlebot by IP may block this
                                                    request.
                                                </p>
                                            )}
                                        </div>
                                    )}
                                    {captureEndpoint && (
                                        <fieldset className="space-y-2.5 rounded-lg border border-white/10 p-3">
                                            <label className="flex items-start gap-2.5 text-sm text-white/90">
                                                <input
                                                    type="checkbox"
                                                    checked={useBrowser}
                                                    onChange={(e) => setUseBrowser(e.target.checked)}
                                                    className="mt-0.5 h-4 w-4 accent-white"
                                                />
                                                <span>
                                                    Also run it in a real browser
                                                    <span className="block text-xs text-white/40">
                                                        Captures dataLayer events and tag requests as they happen. Takes up to 30 seconds.
                                                    </span>
                                                </span>
                                            </label>
                                            {useBrowser && (
                                                <label className="flex items-start gap-2.5 pl-6 text-sm text-white/90">
                                                    <input
                                                        type="checkbox"
                                                        checked={acceptConsent}
                                                        onChange={(e) => setAcceptConsent(e.target.checked)}
                                                        className="mt-0.5 h-4 w-4 accent-white"
                                                    />
                                                    <span>
                                                        Accept the cookie banner
                                                        <span className="block text-xs text-white/40">Compares what fires before and after consent.</span>
                                                    </span>
                                                </label>
                                            )}
                                        </fieldset>
                                    )}
                                </>
                            ) : (
                                <>
                                    <div className="space-y-2">
                                        <label htmlFor="paste-html" className={label}>
                                            Page source
                                        </label>
                                        {pastedFile ? (
                                            <div className="flex items-center justify-between gap-2 rounded-md border border-white/20 px-3 py-2 text-sm">
                                                <span className="truncate text-white/80">
                                                    {pastedFile.name} <span className="text-white/40">({formatBytes(pastedFile.size)})</span>
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => setPastedFile(null)}
                                                    className="shrink-0 rounded p-1 text-white/50 hover:text-white"
                                                    aria-label="Remove file"
                                                >
                                                    <X className="w-4 h-4" aria-hidden />
                                                </button>
                                            </div>
                                        ) : (
                                            <Textarea
                                                id="paste-html"
                                                rows={8}
                                                spellCheck={false}
                                                placeholder="<!doctype html>…"
                                                value={pasted}
                                                onChange={(e) => {
                                                    setPasted(e.target.value);
                                                    if (formError) setFormError(null);
                                                }}
                                                aria-invalid={formError?.field === 'html'}
                                                aria-describedby={formError?.field === 'html' ? 'html-error' : 'paste-help'}
                                                className={cn('font-mono text-xs resize-y', formError?.field === 'html' && 'border-red-400/60')}
                                            />
                                        )}
                                        {errorFor('html')}
                                        <div className="flex items-center gap-3">
                                            <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                                                <FileUp className="w-4 h-4" aria-hidden />
                                                Load .html file
                                            </Button>
                                            <input
                                                ref={fileInputRef}
                                                type="file"
                                                accept=".html,.htm,text/html"
                                                className="sr-only"
                                                tabIndex={-1}
                                                onChange={(e) => {
                                                    void loadFile(e.target.files?.[0]);
                                                    e.target.value = '';
                                                }}
                                            />
                                        </div>
                                        <p id="paste-help" className="text-xs text-white/40 leading-relaxed">
                                            Open the page, view its source (Ctrl+U, or Option+Cmd+U on a Mac), then select all and copy. To include
                                            markup added by JavaScript, copy the &lt;html&gt; element from DevTools instead.
                                        </p>
                                    </div>
                                    <div className="space-y-2">
                                        <label htmlFor="paste-url" className={label}>
                                            Page URL (optional)
                                        </label>
                                        <Input
                                            id="paste-url"
                                            type="url"
                                            inputMode="url"
                                            placeholder="Read from the canonical link if blank"
                                            value={pasteUrl}
                                            onChange={(e) => setPasteUrl(e.target.value)}
                                            aria-invalid={formError?.field === 'pasteUrl'}
                                            aria-describedby={formError?.field === 'pasteUrl' ? 'pasteUrl-error' : undefined}
                                            className="bg-transparent border-white/20 focus:border-white/40"
                                        />
                                        {errorFor('pasteUrl')}
                                    </div>
                                </>
                            )}

                            <div className="flex gap-2">
                                <Button type="submit" disabled={scanning} className="flex-1">
                                    {scanning ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Radar className="w-4 h-4" aria-hidden />}
                                    {scanning ? 'Scanning' : mode === 'url' ? 'Scan page' : 'Analyse HTML'}
                                </Button>
                                {scanning && (
                                    <Button type="button" variant="outline" onClick={cancelScan}>
                                        Cancel
                                    </Button>
                                )}
                            </div>
                            <p className="text-xs text-white/40 leading-relaxed">
                                {mode === 'url' && useBrowser && captureEndpoint
                                    ? 'The real-browser run executes the page in an isolated browser on the server. Tag requests are recorded there, not sent.'
                                    : "Reads the page source and the site's published GTM container. Nothing from the site is executed."}
                            </p>
                        </form>

                        <div className="p-6 rounded-2xl bg-white/5 border border-white/10">
                            <div className="flex items-center justify-between mb-4">
                                <h2 className="text-xs font-mono uppercase tracking-widest text-white/50">Scan log</h2>
                                {logs.length > 1 && (
                                    <button
                                        type="button"
                                        onClick={() => setLogs([{ timestamp: now(), message: 'Log cleared', type: 'info' }])}
                                        className="text-xs text-white/40 hover:text-white/80"
                                    >
                                        Clear
                                    </button>
                                )}
                            </div>
                            <div ref={logContainerRef} role="log" aria-live="polite" className="h-64 overflow-y-auto font-mono text-xs space-y-2 pr-2">
                                {logs.map((log, index) => (
                                    <div key={index} className="flex gap-2">
                                        <span className="text-white/30 shrink-0">[{log.timestamp}]</span>
                                        <span
                                            className={cn(
                                                'break-words min-w-0',
                                                log.type === 'error' && 'text-red-400',
                                                log.type === 'warning' && 'text-amber-300',
                                                log.type === 'success' && 'text-green-400',
                                                log.type === 'info' && 'text-white/70'
                                            )}
                                        >
                                            {log.message}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                    {/* Results */}
                    <div className="lg:col-span-2 space-y-6 min-w-0">
                        {scanning && (
                            <div
                                role="status"
                                className="h-[400px] flex flex-col items-center justify-center gap-4 rounded-3xl border border-white/10 bg-white/5 p-12 text-center"
                            >
                                <Loader2 className="w-8 h-8 animate-spin text-white/70" aria-hidden />
                                <p className="text-lg font-light text-white/80">{progress}…</p>
                            </div>
                        )}

                        {!scanning && scanError && (
                            <div role="alert" className="rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-200">
                                {scanError}
                            </div>
                        )}

                        {!scanning && !result && !scanError && (
                            <div className="h-[400px] flex flex-col items-center justify-center rounded-3xl border border-dashed border-white/10 bg-white/5 p-12 text-center text-white/40">
                                <div className="p-4 rounded-2xl bg-white/5 mb-4">
                                    <Radar className="w-8 h-8 opacity-50 text-white" aria-hidden />
                                </div>
                                <p className="text-lg font-light text-white/80">
                                    {mode === 'url' ? 'Enter a URL to scan' : 'Paste a page’s source to analyse it'}
                                </p>
                                <p className="text-sm opacity-60 mt-2 max-w-sm">
                                    You'll see its structured data, the tags and GTM containers it loads, and dataLayer events in the source.
                                </p>
                            </div>
                        )}

                        {!scanning && result && (
                            <>
                                <ResultHeader result={result} />

                                {result.blocked && (
                                    <div role="alert" className="flex gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-5">
                                        <ShieldAlert className="w-5 h-5 shrink-0 text-red-400" aria-hidden />
                                        <div className="space-y-1 text-sm">
                                            <p className="font-medium text-red-200">
                                                Blocked by {result.blocked.vendor === 'Unknown' ? 'the site' : result.blocked.vendor}
                                            </p>
                                            <p className="text-red-200/80">{result.blocked.message}</p>
                                            {result.source === 'url' && (
                                                <button
                                                    type="button"
                                                    onClick={() => switchMode('paste')}
                                                    className="mt-1 text-red-100 underline underline-offset-2 hover:text-white"
                                                >
                                                    Paste the page source instead
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                )}

                                <div role="tablist" aria-label="Scan results" className="flex gap-1 overflow-x-auto border-b border-white/10">
                                    {tabs.map((t, index) => (
                                        <button
                                            key={t.id}
                                            ref={(el) => {
                                                tabRefs.current[t.id] = el;
                                            }}
                                            role="tab"
                                            id={`tab-${t.id}`}
                                            aria-selected={tab === t.id}
                                            aria-controls={`panel-${t.id}`}
                                            tabIndex={tab === t.id ? 0 : -1}
                                            onClick={() => setTab(t.id)}
                                            onKeyDown={(e) => onTabKeyDown(e, index)}
                                            className={cn(
                                                'shrink-0 flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 rounded-t',
                                                tab === t.id ? 'border-white text-white' : 'border-transparent text-white/50 hover:text-white/80'
                                            )}
                                        >
                                            {t.label}
                                            <span className={cn('rounded-full px-1.5 text-xs', t.alert ? 'bg-red-500/20 text-red-300' : 'bg-white/10 text-white/60')}>
                                                {t.count}
                                            </span>
                                        </button>
                                    ))}
                                </div>

                                <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="space-y-6">
                                    {tab === 'schema' && (
                                        <>
                                            <MethodPills methods={result.schema.methods} />
                                            <EligibilitySummary items={result.schema.items} />
                                            <SchemaList items={result.schema.items} />
                                        </>
                                    )}
                                    {tab === 'tracking' && (
                                        <>
                                            <MethodPills methods={result.tracking.methods} />
                                            <TrackingView tracking={result.tracking} />
                                        </>
                                    )}
                                    {tab === 'runtime' && result.runtime && <RuntimeView runtime={result.runtime} />}
                                    {tab === 'issues' && <IssueList issues={result.issues} />}
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </main>
        </div>
    );
};

const URL_SOURCE_LABEL = { given: 'entered', canonical: 'from the canonical link', 'og:url': 'from og:url', none: '' } as const;

const ResultHeader: React.FC<{ result: ScanResult }> = ({ result }) => {
    const pill = 'flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 rounded-2xl bg-white/5 border border-white/10 w-fit max-w-full';
    if (result.source === 'paste') {
        return (
            <div className="space-y-1.5">
                <div className={pill}>
                    <span className="text-sm text-white/80">Pasted HTML</span>
                    <span className="text-xs text-white/40">{formatBytes(result.htmlBytes)}</span>
                    {result.url && <code className="text-sm font-mono text-white/70 break-all">{result.url}</code>}
                </div>
                {result.paste && result.paste.urlSource !== 'none' && result.paste.urlSource !== 'given' && (
                    <p className="px-1 text-xs text-white/40">Page URL {URL_SOURCE_LABEL[result.paste.urlSource]}, used to resolve relative links.</p>
                )}
            </div>
        );
    }
    const fetch = result.fetch;
    const redirected = fetch && fetch.finalUrl !== result.url;
    return (
        <div className="space-y-1.5">
            <div className={pill}>
                <code className="text-sm font-mono text-white/80 break-all">{fetch?.finalUrl ?? result.url}</code>
                {result.httpStatus !== undefined && (
                    <span className={cn('text-xs', result.httpStatus < 400 ? 'text-white/40' : 'text-amber-300')}>HTTP {result.httpStatus}</span>
                )}
            </div>
            {fetch && (
                <p className="px-1 text-xs text-white/40">
                    {result.runtime ? 'Also run in a real browser. ' : ''}Fetched by {fetch.via}
                    {fetch.fetchedAs === 'googlebot' ? ' as Googlebot' : ''}
                    {redirected && (
                        <>
                            , redirected from <span className="break-all">{result.url}</span>
                        </>
                    )}
                </p>
            )}
        </div>
    );
};

export default DatalayerExplorer;
