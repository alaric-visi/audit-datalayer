import React, { useRef, useState } from 'react';
import { FileUp, Loader2, Radar, X } from 'lucide-react';
import { formatBytes } from '../engine/format';
import { normalizeUrl } from '../engine/html-utils';
import { type ConsentTest, validatePastedHtml } from '../engine/scan';
import type { UserAgentChoice } from '../engine/types';
import { Button, cn, Input, Textarea } from './ui';
import type { ScanRequest } from './useScan';

export type Mode = 'url' | 'paste';

interface ScanFormProps {
    mode: Mode;
    onModeChange: (mode: Mode) => void;
    scanning: boolean;
    onScan: (request: ScanRequest) => void;
    onCancel: () => void;
    proxyEndpoint: string | null;
    captureEndpoint: string | null;
    publicFallback: boolean;
}

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const select = 'h-11 w-full rounded-lg border border-control bg-card px-3 text-base text-ink focus:outline-2 focus:outline-offset-1 focus:outline-ink';
const CONSENT_HELP: Record<ConsentTest, string> = {
    accept: 'Compares what fires before and after consent.',
    compare: 'Shows what runs with no choice, after accepting and after rejecting. Visits twice, so allow up to a minute.',
    leave: 'Shows what runs when a visitor ignores the banner.',
};
const label = 'block text-sm font-medium text-ink';

export const ScanForm: React.FC<ScanFormProps> = ({ mode, onModeChange, scanning, onScan, onCancel, proxyEndpoint, captureEndpoint, publicFallback }) => {
    const [useBrowser, setUseBrowser] = useState(false);
    const [usePublicProxy, setUsePublicProxy] = useState(false);
    const [consentTest, setConsentTest] = useState<ConsentTest>('accept');
    const [testClickIds, setTestClickIds] = useState(false);
    const [input, setInput] = useState('');
    const [fetchAs, setFetchAs] = useState<UserAgentChoice | 'both'>('browser');
    const [pasted, setPasted] = useState('');
    const [pastedFile, setPastedFile] = useState<{ name: string; size: number; text: string } | null>(null);
    const [pasteUrl, setPasteUrl] = useState('');
    const [formError, setFormError] = useState<{ field: 'url' | 'html' | 'pasteUrl'; message: string } | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const switchMode = (next: Mode) => {
        onModeChange(next);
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

    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        setFormError(null);

        if (mode === 'url') {
            const normalized = normalizeUrl(input);
            if ('error' in normalized) return setFormError({ field: 'url', message: normalized.error });
            if (!proxyEndpoint && !usePublicProxy)
                return setFormError({ field: 'url', message: 'No proxy is configured, so URLs can’t be fetched. Use Paste HTML.' });
            setInput(normalized.url);
            return onScan({
                kind: 'url',
                url: normalized.url,
                userAgent: fetchAs === 'googlebot' ? 'googlebot' : 'browser',
                compareGooglebot: fetchAs === 'both',
                useBrowser,
                consentTest,
                testClickIds,
                usePublicProxy,
            });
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
        onScan({ kind: 'html', html, pageUrl });
    };

    const errorFor = (field: 'url' | 'html' | 'pasteUrl') =>
        formError?.field === field ? (
            <p id={`${field}-error`} role="alert" className="text-xs text-bad">
                {formError.message}
            </p>
        ) : null;

    return (
        <form onSubmit={submit} noValidate className="space-y-5">
            <div className="inline-flex gap-1 rounded-full bg-panel p-1" role="group" aria-label="Input method">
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
                            'rounded-full px-4 py-1.5 font-display text-base transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink',
                            mode === id ? 'bg-card text-ink' : 'text-muted hover:text-ink',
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
                            className={cn(formError?.field === 'url' && 'border-bad')}
                        />
                        {errorFor('url')}
                    </div>
                    {proxyEndpoint && (
                        <div className="space-y-2">
                            <label htmlFor="fetch-as" className={label}>
                                Fetch as
                            </label>
                            <select id="fetch-as" value={fetchAs} onChange={(e) => setFetchAs(e.target.value as UserAgentChoice | 'both')} className={select}>
                                <option value="browser">Desktop browser</option>
                                <option value="googlebot">Googlebot (smartphone)</option>
                                <option value="both">Both, and compare</option>
                            </select>
                            {fetchAs !== 'browser' && (
                                <p className="text-xs text-muted leading-relaxed">
                                    {fetchAs === 'both' ? 'Checks that visitors and Google get the same page.' : "Shows what the site serves Google's crawler."}{' '}
                                    Sites that verify Googlebot by IP may block this request.
                                </p>
                            )}
                        </div>
                    )}
                    {captureEndpoint && (
                        <fieldset className="space-y-4 border-y border-line py-5">
                            <label className="flex items-start gap-2.5 text-sm text-ink">
                                <input
                                    type="checkbox"
                                    checked={useBrowser}
                                    onChange={(e) => setUseBrowser(e.target.checked)}
                                    className="mt-0.5 h-4 w-4 accent-ink"
                                />
                                <span>
                                    Also run it in a real browser
                                    <span className="block text-xs text-muted">
                                        Captures dataLayer events and tag requests as they happen. Takes up to 30 seconds.
                                    </span>
                                </span>
                            </label>
                            {useBrowser && (
                                <div className="space-y-3 pl-6">
                                    <div className="space-y-1.5">
                                        <label htmlFor="consent-test" className="block text-sm text-ink">
                                            Cookie banner
                                        </label>
                                        <select
                                            id="consent-test"
                                            value={consentTest}
                                            onChange={(e) => setConsentTest(e.target.value as ConsentTest)}
                                            aria-describedby="consent-help"
                                            className={select}
                                        >
                                            <option value="accept">Accept it</option>
                                            <option value="compare">Compare all choices</option>
                                            <option value="leave">Leave it alone</option>
                                        </select>
                                        <p id="consent-help" className="text-xs text-muted">
                                            {CONSENT_HELP[consentTest]}
                                        </p>
                                    </div>
                                    <label className="flex items-start gap-2.5 text-sm text-ink">
                                        <input
                                            type="checkbox"
                                            checked={testClickIds}
                                            onChange={(e) => setTestClickIds(e.target.checked)}
                                            className="mt-0.5 h-4 w-4 accent-ink"
                                        />
                                        <span>
                                            Test ad click tracking
                                            <span className="block text-xs text-muted">
                                                Adds made-up click IDs to the address and checks they survive. The site's own logs may show them.
                                            </span>
                                        </span>
                                    </label>
                                </div>
                            )}
                        </fieldset>
                    )}
                    {publicFallback && (
                        <label className="flex items-start gap-2.5 text-sm text-ink">
                            <input
                                type="checkbox"
                                checked={usePublicProxy}
                                onChange={(e) => setUsePublicProxy(e.target.checked)}
                                className="mt-0.5 h-4 w-4 accent-ink"
                            />
                            <span>
                                Try a public proxy if the site blocks this one
                                <span className="block text-xs text-muted">
                                    Shares the page address with allorigins.win. Leave off for staging or private links.
                                </span>
                            </span>
                        </label>
                    )}
                </>
            ) : (
                <>
                    <div className="space-y-2">
                        <label htmlFor="paste-html" className={label}>
                            Page source
                        </label>
                        {pastedFile ? (
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-control bg-card px-3 py-2 text-sm">
                                <span className="truncate text-soft">
                                    {pastedFile.name} <span className="text-muted">({formatBytes(pastedFile.size)})</span>
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setPastedFile(null)}
                                    className="shrink-0 rounded p-1 text-muted hover:text-ink"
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
                                className={cn('font-mono text-xs resize-y', formError?.field === 'html' && 'border-bad')}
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
                        <p id="paste-help" className="text-xs text-muted leading-relaxed">
                            Open the page, view its source (Ctrl+U, or Option+Cmd+U on a Mac), then select all and copy. To include markup added by JavaScript,
                            copy the &lt;html&gt; element from DevTools instead.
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
                    <Button type="button" variant="outline" onClick={onCancel}>
                        Cancel
                    </Button>
                )}
            </div>
            <p className="text-xs text-muted leading-relaxed">
                {mode === 'url' && useBrowser && captureEndpoint
                    ? 'The real-browser run executes the page in an isolated browser on the server. Tag requests are recorded there, not sent.'
                    : "Reads the page source and the site's published GTM container. Nothing from the site is executed."}
            </p>
        </form>
    );
};
