import React, { useRef, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { type Report, reportFileName, toCsv, toJson, toMarkdown } from '../../engine/report';
import { Button, Input } from '../ui';
import reportCss from './report.css?inline';
import { ReportDocument } from './ReportDocument';

const FORMATS = {
    html: { label: 'Web page', extension: 'html', type: 'text/html' },
    csv: { label: 'CSV', extension: 'csv', type: 'text/csv' },
    markdown: { label: 'Markdown', extension: 'md', type: 'text/markdown' },
    json: { label: 'JSON', extension: 'json', type: 'application/json' },
};

function download(name: string, type: string, content: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    // Safari starts the download after click() returns.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The report as one file that opens anywhere, with its styles inside and scripts ruled out. */
function standaloneHtml(report: HTMLElement): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Page audit</title>
<style>${reportCss}</style>
</head>
<body>${report.outerHTML}</body>
</html>
`;
}

export const ReportPanel: React.FC<{ report: Report }> = ({ report }) => {
    const [client, setClient] = useState('');
    const [preparedBy, setPreparedBy] = useState('');
    const documentRef = useRef<HTMLElement>(null);
    const save = (format: keyof typeof FORMATS) => {
        const { extension, type } = FORMATS[format];
        const content = {
            html: () => (documentRef.current ? standaloneHtml(documentRef.current) : ''),
            csv: () => toCsv(report),
            markdown: () => toMarkdown(report),
            json: () => toJson(report),
        }[format]();
        if (content) download(reportFileName(report, extension), type, content);
    };
    const field = 'grid gap-1.5 text-sm text-ink';
    return (
        <>
            <div className="space-y-4 rounded-lg bg-card p-5 print:hidden">
                <div className="grid gap-4 sm:grid-cols-2">
                    <label className={field}>
                        <span>Client name (optional)</span>
                        <Input value={client} onChange={(e) => setClient(e.target.value)} maxLength={100} />
                    </label>
                    <label className={field}>
                        <span>Prepared by (optional)</span>
                        <Input value={preparedBy} onChange={(e) => setPreparedBy(e.target.value)} maxLength={100} />
                    </label>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" onClick={() => window.print()}>
                        <Printer className="w-4 h-4" aria-hidden />
                        Print or save as PDF
                    </Button>
                    {(Object.keys(FORMATS) as Array<keyof typeof FORMATS>).map((format) => (
                        <Button key={format} type="button" variant="outline" size="sm" onClick={() => save(format)}>
                            <Download className="w-4 h-4" aria-hidden />
                            {FORMATS[format].label}
                        </Button>
                    ))}
                </div>
                <p className="text-xs text-muted">The names appear in the printed report and the web page.</p>
            </div>
            <ReportDocument ref={documentRef} report={report} client={client.trim()} preparedBy={preparedBy.trim()} />
        </>
    );
};
