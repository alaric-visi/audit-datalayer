import { useCallback, useEffect, useRef, useState } from 'react';
import { allOrigins, directFetch, type Fetcher, FetcherError, netlifyProxy } from '../engine/fetchers';
import { plural } from '../engine/format';
import { isAbortError } from '../engine/html-utils';
import { type ConsentTest, scanHtml, scanUrl, scanUrlWithBrowser } from '../engine/scan';
import type { LogEntry, LogLevel, ScanResult, UserAgentChoice } from '../engine/types';

/** What the visitor asked for, already checked by the form. */
export type ScanRequest =
    | {
          kind: 'url';
          url: string;
          userAgent: UserAgentChoice;
          compareGooglebot: boolean;
          useBrowser: boolean;
          consentTest: ConsentTest;
          testClickIds: boolean;
          usePublicProxy: boolean;
      }
    | { kind: 'html'; html: string; pageUrl?: string };

export interface ScanConfig {
    proxyEndpoint: string | null;
    captureEndpoint: string | null;
    timeoutMs: number;
}

const logEntry = (message: string, type: LogLevel): LogEntry => ({ timestamp: new Date().toLocaleTimeString([], { hour12: false }), message, type });

function runRequest(
    request: ScanRequest,
    config: ScanConfig,
    hooks: { signal: AbortSignal; onProgress: (text: string) => void; onLog: (message: string, level: LogLevel) => void },
) {
    const own: Fetcher[] = config.proxyEndpoint ? [netlifyProxy(config.proxyEndpoint)] : [];
    const fallback: Fetcher[] = request.kind === 'url' && request.usePublicProxy ? [allOrigins()] : [];
    const options = {
        ...hooks,
        fetchers: [...own, ...fallback],
        // gtm.js may be readable directly, which saves a proxy call if the own proxy is unavailable.
        containerFetchers: [...own, directFetch(), ...fallback],
        timeoutMs: config.timeoutMs,
    };
    if (request.kind === 'html') return scanHtml(request.html, { ...options, pageUrl: request.pageUrl });
    const { url, userAgent, compareGooglebot, consentTest, testClickIds } = request;
    const urlOptions = { ...options, userAgent, compareGooglebot };
    return request.useBrowser && config.captureEndpoint
        ? scanUrlWithBrowser(url, { ...urlOptions, captureEndpoint: config.captureEndpoint, consentTest, testClickIds })
        : scanUrl(url, urlOptions);
}

/** Runs one scan at a time, with cancellation, progress, a log and readable errors. */
export function useScan(config: ScanConfig) {
    const [scanning, setScanning] = useState(false);
    const [progress, setProgress] = useState('');
    const [logs, setLogs] = useState<LogEntry[]>(() => [logEntry('Ready', 'info')]);
    const [result, setResult] = useState<ScanResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const running = useRef<AbortController | null>(null);

    useEffect(() => () => running.current?.abort(), []);

    const scan = async (request: ScanRequest) => {
        running.current?.abort();
        const controller = new AbortController();
        running.current = controller;
        const addLog = (message: string, type: LogLevel) => setLogs((prev) => [...prev, logEntry(message, type)]);
        setScanning(true);
        setResult(null);
        setError(null);
        setProgress('Starting');

        try {
            const finished = await runRequest(request, config, { signal: controller.signal, onProgress: setProgress, onLog: addLog });
            setResult(finished);
            const errors = finished.issues.filter((i) => i.severity === 'error').length;
            addLog(
                `Scan finished with ${plural(finished.issues.length, 'finding')}${errors ? `, ${plural(errors, 'error')}` : ''}`,
                errors ? 'warning' : 'success',
            );
        } catch (cause) {
            if (isAbortError(cause)) {
                addLog('Scan cancelled', 'info');
            } else {
                const message = cause instanceof Error ? cause.message : 'Unknown error';
                const definitive = cause instanceof FetcherError && !cause.retryable;
                setError(
                    request.kind === 'url' && !definitive
                        ? `Couldn't fetch the page. ${message} If the site blocks automated requests, use Paste HTML.`
                        : message,
                );
                addLog(`Scan failed: ${message}`, 'error');
            }
        } finally {
            if (running.current === controller) {
                running.current = null;
                setScanning(false);
                setProgress('');
            }
        }
    };

    const cancel = useCallback(() => running.current?.abort(), []);
    const clearLogs = useCallback(() => setLogs([logEntry('Log cleared', 'info')]), []);

    return { scan, cancel, clearLogs, scanning, progress, logs, result, error };
}
