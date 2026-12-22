# Audit DataLayer

A standalone, self-contained TypeScript & React auditing studio for inspecting any webpage's **Schema.org structured data** (JSON-LD, Microdata, RDFa), **Google Tag Manager (GTM)** containers, **GA4 / Google Ads / Floodlight** tags, **`dataLayer` pushes**, and **Google Consent Mode** behavior—both statically from HTML source and dynamically in headless Chromium.

---

## Screenshots & Feature Walkthrough

All screenshots below were captured against the included e-commerce test fixture ([`test-data/sample-ecommerce-audit.html`](test-data/sample-ecommerce-audit.html)), which you can upload in **Paste HTML** mode to reproduce these results locally.

### Studio Overview & Scan Setup
Choose between live URL scanning (Desktop browser, Googlebot, or **Both, and compare**, with optional real-browser runtime & cookie banner testing) or offline **Paste HTML** / `.html` file analysis.

![Audit DataLayer Studio Overview](docs/screenshots/overview.png)

### Structured Data & Google Rich Results Eligibility
Extracts **JSON-LD** (with automatic repair for syntax errors like trailing commas), **Microdata**, and **RDFa**, resolves `@graph` `@id` references, and checks Google Search Central rich result eligibility—including retired types like `FAQPage`.

![Structured Data and Rich Result Eligibility](docs/screenshots/structured-data.png)

### Tracking, Tag IDs, GTM & `dataLayer` Inspection
Detects **GA4**, **Google Ads**, **GTM**, and retired **Universal Analytics** IDs, verifies **Google Consent Mode v2** defaults, decodes published GTM containers, and extracts every `dataLayer.push` and `gtag()` call via AST parsing.

![Tracking, Tag IDs, and dataLayer Inspection](docs/screenshots/tracking.png)

### Search & Page Essentials
Audits core SEO and social metadata in the source (and after JavaScript runs): title, meta description, canonical URL, robots directives, `hreflang` alternates, heading hierarchy, and Open Graph / sharing tags.

![Search and Page Essentials](docs/screenshots/search.png)

### Prioritized Issues & Actionable Fixes
Surfaces errors and warnings across structured data, tracking, consent, and search—with exact source line numbers, property paths, PII detection (e.g., emails pushed to `dataLayer`), GA4 ecommerce validation, and direct links to Google documentation.

![Prioritized Issues List](docs/screenshots/issues.png)

### Client-Ready Audit Report & Exports
Generates a prioritized summary grouped by area (**Search and indexing**, **Structured data**, **Consent and privacy**, **Tracking and ads**) ready to print/save as PDF or export as standalone **HTML**, **CSV**, **Markdown**, or **JSON**.

![Client Audit Report and Export Options](docs/screenshots/report.png)

---

## Architecture Overview

Audit DataLayer runs the full extraction and validation pipeline client-side in a Vite + React SPA, backed by two lightweight, SSRF-hardened HTTP endpoints (`/api/fetch-page` and `/api/capture-page`). Both endpoints share the exact same TypeScript handlers across **Vite dev/preview middleware**, **Netlify Functions**, and the **standalone Node.js production server** (`server.mjs`).

```mermaid
flowchart LR
    UI["React SPA\n(DatalayerExplorer.tsx)"]
    Static["Static Pipeline\nSchema · Tracking · GTM AST"]
    Runtime["Runtime Analyzer\nHits · Consent · JS Schema Diff"]

    FetchAPI["GET /api/fetch-page\n(netlify/lib/page-proxy.ts)"]
    CaptureAPI["GET /api/capture-page\n(netlify/lib/browser-capture.ts)"]
    Guard["Local HTTP/CONNECT\nSSRF Guard Proxy"]
    Chrome["Headless Chromium\n(puppeteer-core)"]
    Target["Target Webpage &\nGTM Container (gtm.js)"]

    UI --> Static
    UI --> Runtime
    Static --> FetchAPI
    FetchAPI -->|"DNS-checked HTTP(S)"| Target
    Runtime --> CaptureAPI
    CaptureAPI --> Chrome
    Chrome --> Guard
    Guard -->|"DNS-checked HTTP(S)"| Target
```

---

## Core Auditing Capabilities

### 1. Schema.org Structured Data Extraction & Validation
- **Multi-format extraction** (`src/engine/schema-extraction.ts`): Parses **JSON-LD**, **Microdata**, and **RDFa** from inert DOM documents and normalizes all entities into JSON-LD shape with source locations and line numbers.
- **Forgiving JSON-LD repair**: Automatically detects and reports common syntax issues (CDATA/comment wrappers, inline comments, trailing commas, raw control characters inside strings, and multiple top-level objects) while still recovering entities for inspection.
- **Graph `@id` resolution** (`src/engine/schema-validation.ts`): Builds a page-wide `GraphIndex` to follow `@id` references across Yoast-style `@graph` documents.
- **Google Rich Results validation**: Evaluates entities against Google Search Central structured data requirements, classifying eligibility as `eligible`, `warnings`, `invalid`, `retired`, or `limited` (including retired features such as How-to, Sitelinks Search Box, Course Info, Claim Review, Practice Problems, and FAQ).

### 2. Tracking, `dataLayer` & GTM Container Static Analysis
- **Google Tag ID detection** (`src/engine/tracking-extraction.ts`): Discovers `GTM-*`, `G-*` (GA4), `GT-*` (Google tag), `UA-*` (Universal Analytics), `AW-*` (Google Ads), and `DC-*` (Floodlight) IDs across inline scripts, loader tags, `<noscript>` iframes, and GTM containers, while filtering out placeholder IDs.
- **First-party / server-side GTM detection**: Identifies custom `gtm.js` loader hosts, custom `dataLayer` variable names, environment query parameters, and consent-gated scripts (`type="text/plain"`).
- **AST-based `dataLayer` extraction** (`src/engine/js-literal.ts`): Uses `acorn` to parse inline scripts and extract `dataLayer.push(...)`, `gtag(...)`, and initial `dataLayer = [...]` payloads, classifying execution timing (`load`, `deferred`, `consent-gated`) and marking runtime-computed expressions (`⟨…⟩`).
- **Static `gtm.js` container decoder** (`src/engine/gtm-container.ts`): Fetches and decodes published GTM containers without executing them—extracting container version, tag types (`__googtag`, `__gaawe`, `__awct`, `__html`, etc.), plain-language trigger conditions, auto-event listeners (`__lcl`, `__sdl`, `__fsl`, etc.), GA4 event names, third-party vendors inside Custom HTML tags, variable counts, and GTM-injected JSON-LD detection.
- **GA4 & PII validation** (`src/engine/tracking-validation.ts`): Checks GA4 event naming syntax, reserved event names/prefixes, collection limits (40-char names, 25 params/event, 100-char string values, 200 items, 27 custom item params), recommended GA4 ecommerce schemas (`purchase`, `view_item`, `add_to_cart`, `begin_checkout`, etc.), legacy UA ecommerce keys, and potential personal data (PII) leakage in payloads and URLs.

### 3. Headless Chromium Runtime Capture & Consent Mode Auditing
- **Tracking request interception** (`src/shared/vendors.ts`): Recognises outbound hits from Google (GA4 on any host, Ads, Floodlight), Meta, TikTok, LinkedIn, Microsoft, Pinterest, Snap, Reddit, X, Taboola, Outbrain, Criteo, HubSpot, Segment, Klaviyo, Hotjar, Adobe and others, records them, and answers locally with `204 No Content` instead of sending them. All beacons and images are held back too. A vendor that isn't on the list and sends data another way (for example an ordinary `fetch`) will still receive it.
- **Pre-script `dataLayer` instrumentation**: Injects a hook via `evaluateOnNewDocument` before any page script executes, wrapping configured `dataLayer` arrays (even after GTM overrides `Array.prototype.push`) and safely serializing DOM nodes, `Arguments` objects (`gtag()`), and circular references.
- **Automated CMP consent flow**: Optionally detects and clicks "Accept All" across 14+ consent platforms (OneTrust, Cookiebot, Didomi, Usercentrics, Quantcast, TrustArc, CookieYes, Complianz, iubenda, Osano, Termly, Axeptio, Klaro, Shopify) plus a generic dialog heuristic, partitioning pushes and tracking hits into `before-consent` and `after-consent` phases.
- **Runtime analysis & JS schema diff** (`src/engine/runtime-analysis.ts`): Decodes GA4 hit parameters and Consent Mode state (`gcs`, and all four signals from `gcd`, whose format Google doesn't document), inspects `window.google_tag_manager` runtime IDs, detects loaded CMPs and third-party vendors, and diffs Schema.org entities present in the rendered DOM against the initial HTML source.

- **Cookie banner test** (`src/engine/consent-comparison.ts`): Visits the page twice, accepting cookies once and rejecting them once, then shows what each tool sent and which tracking cookies were set with no choice, after accepting and after rejecting. Each visit loads the page a second time, because many tags only run on the next page view.
- **Ad click test** (`src/engine/click-ids.ts`): Optional. Adds made-up `gclid`, `gbraid`, `wbraid`, `msclkid`, `fbclid` and UTM values, then checks they survive redirects and scripts and reach the vendors' cookies.
- **Google Ads conversions** (`src/engine/ads-audit.ts`): Checks labels, values, currency, transaction IDs, duplicates and whether anything stores ad clicks, across the page, GTM and the requests sent.

### 4. Search
- **Page essentials** (`src/engine/page-essentials.ts`): Title, description, canonical, robots tags (including `X-Robots-Tag`), hreflang, headings and social tags, in the source and after JavaScript runs.
- **Googlebot compared with a visitor**: Choose **Both, and compare** under "Fetch as".
- **robots.txt** (`src/engine/robots-txt.ts`): Whether Google Search and Google Ads may crawl this page.
- **Suggested JSON-LD** (`src/engine/schema-suggestions.ts`): Corrects bad values and fills gaps from the page. Anything the page doesn't state is marked `REPLACE`. Reviews and ratings are never suggested.

### 5. Client report
- The **Report** tab ranks what to fix first and says why it matters, then gives the evidence, what was checked and what wasn't. Print it, save it as a PDF, or download it as a web page, CSV, Markdown or JSON.

### 6. Offline HTML / File Inspection
- Supports pasting raw HTML or uploading `.html` files (up to 15 MB) with optional page URL resolution (falling back to `<link rel="canonical">` or `og:url`) to run the full Schema.org and static tracking pipeline without making network requests.

---

## Security Model (SSRF & Abuse Prevention)

Because the backend fetches arbitrary user-supplied URLs, both endpoints enforce strict SSRF and open-proxy controls:

| Control | `/api/fetch-page` (`page-proxy.ts`) | `/api/capture-page` (`browser-capture.ts`) |
| --- | --- | --- |
| **Scheme & Ports** | `http:` / `https:` on ports `80` / `443` only; embedded URL credentials rejected | Same target validation prior to launch |
| **DNS Rebinding Protection** | Custom connect-time `guardedLookup` validates every resolved IPv4/IPv6 address (including `::ffff:` IPv4-mapped IPv6) against private, loopback, link-local, CGNAT, multicast, and reserved ranges on every redirect hop | Local HTTP/CONNECT guard proxy (`startGuardProxy`) forces all Chromium requests (including redirects, subresources, and XHR/fetch) through `guardedLookup` with `--proxy-bypass-list=<-loopback>` |
| **Side-Channel Hardening** | No CORS headers; rejects cross-site browser requests via `Sec-Fetch-Site` | Disables page-level `WebSocket` and `RTCPeerConnection`, enforces `disable_non_proxied_udp`, strips unsafe Chromium flags, aborts images/media/fonts, limits the proxy to ports `80`/`443`, denies downloads, closes pop-ups and disables service workers |
| **Resource Limits** | Max 5 redirects, text/HTML/JSON/JS MIME types only, 4 MB decompressed body cap (defuses compression bombs), 15 s timeout | 24 s capture budget, max 500 pushes, 300 hits, 2.5 MB rendered HTML |
| **Rate Limits** (Netlify and `npm start`) | 60 requests per minute per visitor | 6 per minute per visitor; `npm start` also allows only `MAX_CAPTURES` (default 2) at once |
| **Cancellation** | Stops when the visitor disconnects | Closes the browser when the visitor disconnects |

The app never sends a scanned address to a third party unless the visitor ticks **Try a public proxy**, which uses `allorigins.win`. All pages are served with a Content Security Policy, and fonts are self-hosted.

### Hosting it for other people

- Scanned pages run in a real browser on the server. With a local Chrome, its own sandbox stays on. The Chromium pack used on Netlify runs **without** that sandbox and relies on the platform's isolation, so don't use the pack on a server that holds anything else of value.
- For the strongest separation, set `BROWSER_WS_ENDPOINT` to a remote browser service. The private-address protections above then don't apply to captures; the service must block access to its own internal network.
- With `npm start`, set `ACCESS_PASSWORD` and serve it over HTTPS through a reverse proxy with `TRUST_PROXY=1`. On Netlify, use the site's own password protection.

---

## API Reference

### `GET /api/fetch-page`
Fetches a target page or GTM container script through the SSRF-hardened proxy.

- **Query Parameters**:
  - `url` (required): Target `http://` or `https://` URL.
  - `ua` (optional): `browser` (default, desktop Chrome UA) or `googlebot` (mobile Googlebot UA).
- **Success Response (`200`)**: JSON `ProxyPage` containing `requestedUrl`, `finalUrl`, `status`, `statusText`, `contentType`, `charset`, `redirects`, selected `headers`, `bytes`, `transferBytes`, `truncated`, `fetchedAs`, `elapsedMs`, `timing` (`ttfbMs`, `totalMs`), and `body`.
- **Error Codes**: `invalid_url` (400), `blocked_address` (403), `forbidden` (403), `method_not_allowed` (405), `unsupported_content` (415), `rate_limited` (429), `cancelled` (499), `upstream_error` (502), `busy` (503), `timeout` (504), `too_many_redirects` (508).

### `GET /api/capture-page`
Runs the target URL in headless Chromium and returns runtime telemetry and rendered HTML.

- **Query Parameters**:
  - `url` (required): Target `http://` or `https://` URL.
  - `ua` (optional): `browser` (default, 1366×900) or `googlebot` (412×915 mobile).
  - `consent` (optional): `accept` or `reject` to click that button on the cookie banner and split events into `before-consent` / `after-consent` phases.
  - `reload` (optional): `1` to load the page again after the click and record it as `next-page`.
  - `names` (optional): Comma-separated custom `dataLayer` variable names to hook (in addition to `dataLayer`, max 6).
- **Success Response (`200`)**: JSON `CaptureResult` containing `pushes`, `hits`, `scripts`, `consent`, `cookies`, `landedUrl`, `runtimeIds`, `renderedHtml`, `htmlTruncated`, `blockedRequests`, `timedOut`, and `errors`.

---

## Getting Started

### Prerequisites
- **Node.js 22.22.2+** (or 24.15+).
- For local headless Chromium capture (`/api/capture-page`), install Chrome, Chromium or Edge. It is found automatically in its usual location; otherwise set `CHROME_EXECUTABLE_PATH`, or use a remote browser with `BROWSER_WS_ENDPOINT` (e.g., Browserless). On Linux without a local browser (such as Netlify), `@sparticuz/chromium-min` downloads a Chromium pack.

### Local Development
```bash
npm install
npm run dev
```

Vite starts on `http://localhost:5173` and automatically mounts `/api/fetch-page` and `/api/capture-page` via its built-in server middleware (`vite.config.ts`).

### Environment Variables
Copy `.env.example` to `.env` if you want to customize headless browser execution:

| Variable | Description |
| --- | --- |
| `CHROME_EXECUTABLE_PATH` | Path to a local Chrome/Chromium binary for development (e.g. `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`) |
| `BROWSER_WS_ENDPOINT` | Remote browser WebSocket endpoint (e.g. Browserless) instead of launching local Chromium |
| `CHROMIUM_PACK_URL` | Custom URL for the `@sparticuz/chromium-min` pack tarball for faster serverless cold starts |

Settings for `npm start` only:

| Variable | Description |
| --- | --- |
| `HOST` | Address to listen on. Default `127.0.0.1`, this computer only |
| `PORT` | Default `8765` |
| `ACCESS_PASSWORD` | Ask for this password, with any user name |
| `TRUST_PROXY` | `1` behind a reverse proxy that sets `X-Forwarded-For` |
| `MAX_CAPTURES` | Browser scans allowed at once. Default `2` |

### Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server with local `/api/fetch-page` & `/api/capture-page` middleware |
| `npm run build` | Type-check, bundle the app into `dist/` and the server code into `dist-server/` |
| `npm run preview` | Preview the production build locally with API middleware |
| `npm start` | Start the standalone Node.js production server (`server.mjs`, default port `8765`) |
| `npm test` | Run the Vitest unit & integration test suite |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run typecheck` | Run TypeScript type-checking without emitting files |
| `npm run lint` | Check the code with ESLint and Prettier |
| `npm run format` | Fix what ESLint and Prettier can fix |

---

## Deployment

### Netlify
Connect this repository directly to Netlify. `netlify.toml` configures:
- **Build command**: `npm run build`
- **Publish directory**: `dist`
- **Functions**: `netlify/functions/` (`esbuild` bundler), exposing:
  - `netlify/functions/fetch-page.mts` → `/api/fetch-page`
  - `netlify/functions/capture-page.mts` → `/api/capture-page`
- **Security headers**: `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, plus a Content Security Policy, `Permissions-Policy` and `Cross-Origin-Opener-Policy`.

### Standalone Node.js
```bash
npm install
npm run build
PORT=8765 npm start
```
`server.mjs` serves the built SPA from `dist/` with SPA fallback routing and runs the API handlers bundled in `dist-server/`. After building, `npm ci --omit=dev` is enough to run it.

---

## Project Structure

```text
.
├── netlify/
│   ├── functions/
│   │   ├── capture-page.mts       # Netlify Function wrapper for /api/capture-page
│   │   └── fetch-page.mts         # Netlify Function wrapper for /api/fetch-page
│   ├── lib/
│   │   ├── browser-capture.ts     # Headless Chromium engine, dataLayer hook, CMP clicker, SSRF guard proxy
│   │   ├── node-server.ts         # Standalone server: limits, password, headers, static files
│   │   ├── page-proxy.ts          # SSRF-hardened HTTP(S) fetcher, DNS guard, charset & decompression
│   │   └── server-api.ts          # Entry point bundled for server.mjs
│   └── tests/                     # Tests for the server and browser capture
├── src/
│   ├── main.tsx                   # React entrypoint
│   ├── index.css                  # Design tokens (every colour and font) and base styles
│   ├── shared/                    # Used by the server and the app
│   │   ├── api-types.ts           # What /api/fetch-page and /api/capture-page return
│   │   └── vendors.ts             # The one list of tracking vendors and consent platforms
│   ├── engine/                    # All the checks. Uses no React or server code
│   │   ├── scan.ts                # Scan orchestration (static URL, pasted HTML, browser capture)
│   │   ├── rules.ts               # Every finding's stable ID, title, fix and documentation link
│   │   ├── fetchers.ts            # Fetcher fallback chain (own proxy, direct, AllOrigins)
│   │   ├── schema-extraction.ts   # JSON-LD (with repair), Microdata, and RDFa extractors
│   │   ├── schema-validation.ts   # Google Rich Results eligibility & GraphIndex validator
│   │   ├── tracking-extraction.ts # Tag IDs, GTM snippets, dataLayer/gtag AST extraction
│   │   ├── tracking-validation.ts # GA4 event/ecommerce limits & PII checks
│   │   ├── gtm-container.ts       # Static gtm.js container parser
│   │   ├── runtime-analysis.ts    # Browser capture client, consent checks & JS schema diff
│   │   ├── hit-decoding.ts        # Turns tag requests into events and parameters
│   │   ├── consent-comparison.ts, ads-audit.ts, click-ids.ts
│   │   ├── page-essentials.ts, robots-txt.ts, schema-suggestions.ts
│   │   ├── report.ts              # The client report and its CSV, JSON and Markdown exports
│   │   ├── js-literal.ts          # Acorn AST parser & literal evaluator
│   │   ├── html-utils.ts          # Line indexing, URL resolution
│   │   ├── format.ts, types.ts    # Text formatting and result types
│   │   └── *.test.ts
│   └── app/                       # The interface
│       ├── DatalayerExplorer.tsx  # Page layout
│       ├── ScanForm.tsx           # URL and paste forms
│       ├── ExampleFindings.tsx    # Example shown before the first scan
│       ├── useScan.ts             # Runs, cancels and logs a scan
│       ├── ScanLog.tsx, ScanResults.tsx
│       ├── results/               # Structured data, tracking, runtime, search, issues and report tabs
│       ├── ui.tsx                 # Reusable UI primitives
│       └── app.test.tsx           # Interface and accessibility tests
├── server.mjs                     # Standalone Node.js production server
├── vite.config.ts                 # Vite config with /api/* dev & preview middleware
├── vitest.config.ts               # Vitest test configuration
├── netlify.toml                   # Netlify build, functions, and headers config
└── .env.example                   # Optional Chromium / remote browser env vars
```
