import React, { useEffect, useRef } from 'react';
import type { LogEntry } from '../engine/types';
import { cn } from './ui';

export const ScanLog: React.FC<{ logs: LogEntry[]; onClear: () => void }> = ({ logs, onClear }) => {
    const logContainerRef = useRef<HTMLDivElement>(null);

    // Scroll only the log box, never the page.
    useEffect(() => {
        if (logContainerRef.current) logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }, [logs.length]);

    return (
        <div className="rounded-lg bg-ink p-5 text-ground">
            <div className="flex items-center justify-between mb-4">
                <h2 className="text-base">Scan log</h2>
                {logs.length > 1 && (
                    <button type="button" onClick={onClear} className="text-xs text-ground/70 hover:text-ground">
                        Clear
                    </button>
                )}
            </div>
            <div
                ref={logContainerRef}
                role="log"
                aria-label="Scan log"
                aria-live="polite"
                tabIndex={0}
                className="h-32 lg:h-48 overflow-y-auto font-mono text-xs space-y-2 pr-2"
            >
                {logs.map((log, index) => (
                    <div key={index} className="flex gap-2">
                        <span className="shrink-0 text-ground/60">[{log.timestamp}]</span>
                        <span
                            className={cn(
                                'break-words min-w-0',
                                log.type === 'error' && 'text-[#ff9d8f]',
                                log.type === 'warning' && 'text-[#f2c879]',
                                log.type === 'success' && 'text-[#9fd8ae]',
                                log.type === 'info' && 'text-ground/80',
                            )}
                        >
                            {log.message}
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
};
