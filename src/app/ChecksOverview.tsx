import React from 'react';
import { ChevronDown } from 'lucide-react';

const CHECKS = [
    {
        name: 'Structured data',
        question: 'Can Google read it, and does it qualify for rich results?',
        detail: [
            'Reads JSON-LD, Microdata and RDFa, and recovers JSON-LD with common syntax errors.',
            "Compares each item with Google's documented requirements, and flags types Google has retired.",
            'Writes corrected JSON-LD for you to copy.',
        ],
    },
    {
        name: 'Tracking',
        question: 'Which tags are installed, and what do they send?',
        detail: [
            'Finds GA4, Google Ads, Floodlight and Tag Manager IDs, and decodes the published GTM container.',
            'Lists the dataLayer and gtag calls written into the page.',
            'Checks event names, ecommerce fields, conversion values and personal data.',
        ],
    },
    {
        name: 'Cookie consent',
        question: 'What runs before a visitor chooses, and after they refuse?',
        detail: [
            'Needs the real-browser run, which loads the page and uses its cookie banner.',
            'Shows which tools sent something and which tracking cookies were set after each choice.',
        ],
    },
    {
        name: 'Search',
        question: 'Can the page be crawled, indexed and shared properly?',
        detail: [
            'Checks the title, description, canonical, robots rules, language links, headings and sharing tags.',
            'Can compare what Googlebot gets with what a visitor gets.',
        ],
    },
    {
        name: 'Client report',
        question: 'What should be fixed first, and why?',
        detail: ['Ranks the findings and explains each one in plain language.', 'Print it, or download it as a web page, CSV, Markdown or JSON.'],
    },
];

/** Shown under the form until there are results. One row opens at a time. */
export const ChecksOverview: React.FC = () => (
    <section id="checks" aria-labelledby="checks-heading" className="page-width scroll-mt-6 py-20 lg:py-28">
        <h2 id="checks-heading" className="text-2xl font-medium">
            What gets checked
        </h2>
        <div className="mt-10 border-b border-rule">
            {CHECKS.map(({ name, question, detail }, i) => (
                <details key={name} name="checks" open={i === 0} className="group border-t border-rule open:border-bronze">
                    <summary className="grid cursor-pointer list-none items-baseline grid-cols-[1fr_auto] gap-x-6 gap-y-1 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink md:grid-cols-[5fr_7fr_auto] [&::-webkit-details-marker]:hidden">
                        <span className="font-display text-lg group-open:text-bronze">{name}</span>
                        <span className="col-start-1 text-soft md:col-start-2">{question}</span>
                        <ChevronDown
                            className="col-start-2 row-start-1 h-5 w-5 self-center text-muted transition-transform group-open:rotate-180 md:col-start-3"
                            aria-hidden="true"
                        />
                    </summary>
                    <div className="grid gap-x-6 pb-8 md:grid-cols-[5fr_7fr_auto]">
                        <ul className="max-w-xl space-y-2 text-soft md:col-start-2">
                            {detail.map((text) => (
                                <li key={text}>{text}</li>
                            ))}
                        </ul>
                        <span className="w-5" />
                    </div>
                </details>
            ))}
        </div>
    </section>
);
