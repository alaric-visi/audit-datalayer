import React from 'react';
import { CONSENT_LABEL, describeCell, type Report, type ReportFinding, RICH_RESULT_LABEL, SEVERITY_LABEL, THEMES, type Theme } from '../../engine/report';
import type { ConsentState } from '../../engine/types';
import './report.css';

/** Evidence shown per finding. The CSV and JSON files hold all of it. */
const MAX_EXAMPLES = 5;
const STATES: ConsentState[] = ['none', 'accept', 'reject'];

const Table: React.FC<{ head: string[]; rows: string[][] }> = ({ head, rows }) => (
    <div className="report-table" role="group" aria-label={`${head.find(Boolean) ?? ''} table`} tabIndex={0}>
        <table>
            <thead>
                <tr>{head.map((h, i) => (h ? <th key={i}>{h}</th> : <td key={i} />))}</tr>
            </thead>
            <tbody>
                {rows.map((cells, r) => (
                    <tr key={r}>
                        {cells.map((c, i) =>
                            i === 0 ? (
                                <th key={i} scope="row">
                                    {c}
                                </th>
                            ) : (
                                <td key={i}>{c}</td>
                            ),
                        )}
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

const FindingBlock: React.FC<{ finding: ReportFinding; showWhy: boolean }> = ({ finding, showWhy }) => {
    const hidden = finding.examples.length - MAX_EXAMPLES;
    return (
        <article className="report-finding">
            <h4>
                {finding.title} <span className={`report-tag report-${finding.severity}`}>{SEVERITY_LABEL[finding.severity]}</span>
            </h4>
            {showWhy && <p>{finding.why}</p>}
            <ul>
                {finding.examples.slice(0, MAX_EXAMPLES).map((e) => (
                    <li key={e.message}>
                        {e.message}
                        {e.locations.length > 0 && (
                            <span className="report-where">
                                {' '}
                                {e.locations.slice(0, 3).join('; ')}
                                {e.locations.length > 3 && ` and ${e.locations.length - 3} more`}
                            </span>
                        )}
                    </li>
                ))}
                {hidden > 0 && <li>And {hidden} more like this.</li>}
            </ul>
            {finding.fix && (
                <p>
                    <strong>To fix:</strong> {finding.fix}
                </p>
            )}
            {finding.docs && (
                <p>
                    <a href={finding.docs} target="_blank" rel="noreferrer" aria-label={`Google's documentation on ${finding.title}, opens in a new tab`}>
                        Google's documentation
                    </a>
                </p>
            )}
        </article>
    );
};

/** The client's copy. Its markup is also what the web page download contains, so it uses only report.css. */
export const ReportDocument = React.forwardRef<HTMLElement, { report: Report; client: string; preparedBy: string }>(({ report, client, preparedBy }, ref) => {
    const { details } = report;
    const { essentials, consent, clickIds } = details;
    const date = new Date(report.scannedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const cookies = (state: ConsentState) => {
        const column = consent?.columns.find((c) => c.state === state);
        return column?.ran ? column.cookies.join(', ') || 'None' : 'Not tested';
    };
    return (
        <article className="report" ref={ref} aria-label="Client report">
            <header>
                <h2>Page audit{client && ` for ${client}`}</h2>
                <p className="report-page">{report.page || 'Pasted page source'}</p>
                <p>
                    {date}
                    {preparedBy && `, prepared by ${preparedBy}`}
                </p>
            </header>

            <section>
                <p className="report-headline">{report.headline}</p>
                <dl className="report-themes">
                    {report.themes.map((t) => (
                        <div key={t.theme}>
                            <dt>{t.label}</dt>
                            <dd className={`report-${t.status}`}>{t.text}</dd>
                        </div>
                    ))}
                </dl>
            </section>

            {report.fixFirst.length > 0 && (
                <section>
                    <h3>Fix first</h3>
                    <ol className="report-priorities">
                        {report.fixFirst.map((f) => (
                            <li key={f.ruleId}>
                                <strong>{f.title}.</strong> {f.why}
                            </li>
                        ))}
                    </ol>
                </section>
            )}

            {(Object.keys(THEMES) as Theme[]).map((theme) => {
                const own = report.findings.filter((f) => f.theme === theme);
                return own.length ? (
                    <section key={theme}>
                        <h3>{THEMES[theme]}</h3>
                        {own.map((f) => (
                            <FindingBlock key={f.ruleId} finding={f} showWhy={!report.fixFirst.includes(f)} />
                        ))}
                    </section>
                ) : null;
            })}

            {consent && (
                <section>
                    <h3>Cookie banner test</h3>
                    <p>What each tool sent when a visitor made no choice, accepted cookies or rejected them.</p>
                    <Table
                        head={['', ...STATES.map((s) => CONSENT_LABEL[s])]}
                        rows={[
                            ...consent.rows.map((row) => [row.vendor, ...STATES.map((s) => describeCell(consent, row, s))]),
                            ['Tracking cookies', ...STATES.map(cookies)],
                        ]}
                    />
                </section>
            )}

            {clickIds && clickIds.length > 0 && (
                <section>
                    <h3>Ad click tracking test</h3>
                    <Table
                        head={['Parameter', 'Reaches the page', 'Saved for later pages']}
                        rows={clickIds.map((c) => [
                            c.parameter,
                            c.landed ? 'Yes' : 'No',
                            !c.cookie ? '–' : c.cookie.stored ? 'Yes' : c.cookie.tested ? 'No' : 'Not tested',
                        ])}
                    />
                </section>
            )}

            {details.richResults.length > 0 && (
                <section>
                    <h3>Rich results</h3>
                    <Table
                        head={['Type', 'Status', 'Items on the page']}
                        rows={details.richResults.map((r) => [r.feature, RICH_RESULT_LABEL[r.status], String(r.count)])}
                    />
                </section>
            )}

            {(details.tags.length > 0 || details.tools.length > 0) && (
                <section>
                    <h3>Tags and tools found</h3>
                    {details.tags.length > 0 && <Table head={['ID', 'Platform']} rows={details.tags.map((t) => [t.id, t.platform])} />}
                    {details.tools.length > 0 && <p>Also seen: {details.tools.join(', ')}.</p>}
                </section>
            )}

            {essentials && (
                <section>
                    <h3>How the page describes itself</h3>
                    <Table
                        head={['', 'In the page source']}
                        rows={[
                            ['Title', essentials.title || 'None'],
                            ['Meta description', essentials.description ?? 'None'],
                            ['Main heading', essentials.h1.join(' | ') || 'None'],
                            ['Canonical address', essentials.canonical ?? 'None'],
                            ['Allows indexing', essentials.indexable ? 'Yes' : 'No'],
                        ]}
                    />
                </section>
            )}

            {report.notes.length > 0 && (
                <section>
                    <h3>Other notes</h3>
                    <ul>{report.notes.flatMap((f) => f.examples.slice(0, 3).map((e) => <li key={`${f.ruleId} ${e.message}`}>{e.message}</li>))}</ul>
                </section>
            )}

            <section>
                <h3>What was checked</h3>
                <ul>
                    {report.checked.map((c) => (
                        <li key={c}>{c}</li>
                    ))}
                </ul>
                <p>Not checked:</p>
                <ul>
                    {report.notChecked.map((c) => (
                        <li key={c}>{c}</li>
                    ))}
                </ul>
                <p>This covers one visit to one page on the date above. It isn't legal advice.</p>
            </section>
        </article>
    );
});
ReportDocument.displayName = 'ReportDocument';
