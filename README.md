# Audit DataLayer

A standalone, self-contained TypeScript & React auditing studio for inspecting any webpage's **Schema.org structured data** (JSON-LD, Microdata, RDFa), **Google Tag Manager (GTM)** containers, **GA4 / Google Ads / Floodlight** tags, **`dataLayer` pushes**, and **Google Consent Mode** behavior—both statically from HTML source and dynamically in headless Chromium.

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
- **Multi-format extraction** (`src/app/schema-extraction.ts`): Parses **JSON-LD**, **Microdata**, and **RDFa** from inert DOM documents and normalizes all entities into JSON-LD shape with source locations and line numbers.
- **Forgiving JSON-LD repair**: Automatically detects and reports common syntax issues (CDATA/comment wrappers, inline comments, trailing commas, raw control characters inside strings, and multiple top-level objects) while still recovering entities for inspection.
- **Graph `@id` resolution** (`src/app/schema-validation.ts`): Builds a page-wide `GraphIndex` to follow `@id` references across Yoast-style `@graph` documents.
- **Google Rich Results validation**: Evaluates entities against Google Search Central structured data requirements, classifying eligibility as `eligible`, `warnings`, `invalid`, `retired`, or `limited` (including retired features such as How-to, Sitelinks Search Box, Course Info, Claim Review, Practice Problems, and FAQ).

### 2. Tracking, `dataLayer` & GTM Container Static Analysis
- **Google Tag ID detection** (`src/app/tracking-extraction.ts`): Discovers `GTM-*`, `G-*` (GA4), `GT-*` (Google tag), `UA-*` (Universal Analytics), `AW-*` (Google Ads), and `DC-*` (Floodlight) IDs across inline scripts, loader tags, `<noscript>` iframes, and GTM containers, while filtering out placeholder IDs.
- **First-party / server-side GTM detection**: Identifies custom `gtm.js` loader hosts, custom `dataLayer` variable names, environment query parameters, and consent-gated scripts (`type="text/plain"`).
- **AST-based `dataLayer` extraction** (`src/app/js-literal.ts`): Uses `acorn` to parse inline scripts and extract `dataLayer.push(...)`, `gtag(...)`, and initial `dataLayer = [...]` payloads, classifying execution timing (`load`, `deferred`, `consent-gated`) and marking runtime-computed expressions (`⟨…⟩`).
- **Static `gtm.js` container decoder** (`src/app/gtm-container.ts`): Fetches and decodes published GTM containers without executing them—extracting container version, tag types (`__googtag`, `__gaawe`, `__awct`, `__html`, etc.), plain-language trigger conditions, auto-event listeners (`__lcl`, `__sdl`, `__fsl`, etc.), GA4 event names, third-party vendors inside Custom HTML tags, variable counts, and GTM-injected JSON-LD detection.
- **GA4 & PII validation** (`src/app/tracking-validation.ts`): Checks GA4 event naming syntax, reserved event names/prefixes, collection limits (40-char names, 25 params/event, 100-char string values, 200 items, 27 custom item params), recommended GA4 ecommerce schemas (`purchase`, `view_item`, `add_to_cart`, `begin_checkout`, etc.), legacy UA ecommerce keys, and potential personal data (PII) leakage in payloads and URLs.

### 3. Headless Chromium Runtime Capture & Consent Mode Auditing
- **Zero-pollution analytics interception** (`netlify/lib/browser-capture.ts`): Intercepts outbound tracking hits (GA4 `/g/collect` including first-party server-side endpoints, Universal Analytics, Meta Pixel, DoubleClick, Google Ads, TikTok, LinkedIn, Bing UET, Pinterest, Snapchat, Microsoft Clarity) and responds locally with `204 No Content` so audits never pollute production analytics or ad accounts.
- **Pre-script `dataLayer` instrumentation**: Injects a hook via `evaluateOnNewDocument` before any page script executes, wrapping configured `dataLayer` arrays (even after GTM overrides `Array.prototype.push`) and safely serializing DOM nodes, `Arguments` objects (`gtag()`), and circular references.
- **Automated CMP consent flow**: Optionally detects and clicks "Accept All" across 14+ consent platforms (OneTrust, Cookiebot, Didomi, Usercentrics, Quantcast, TrustArc, CookieYes, Complianz, iubenda, Osano, Termly, Axeptio, Klaro, Shopify) plus a generic dialog heuristic, partitioning pushes and tracking hits into `before-consent` and `after-consent` phases.
- **Runtime analysis & JS schema diff** (`src/app/runtime-capture.ts`): Decodes GA4 hit parameters and Consent Mode signals (`gcs`/`gcd`), inspects `window.google_tag_manager` runtime IDs, detects loaded CMPs and third-party vendors, and diffs Schema.org entities present in the rendered DOM against the initial HTML source.

### 4. Offline HTML / File Inspection
- Supports pasting raw HTML or uploading `.html` files (up to 15 MB) with optional page URL resolution (falling back to `<link rel="canonical">` or `og:url`) to run the full Schema.org and static tracking pipeline without making network requests.

---

## Security Model (SSRF & Abuse Prevention)

Because the backend fetches arbitrary user-supplied URLs, both endpoints enforce strict SSRF and open-proxy controls:

| Control | `/api/fetch-page` (`page-proxy.ts`) | `/api/capture-page` (`browser-capture.ts`) |
| --- | --- | --- |
| **Scheme & Ports** | `http:` / `https:` on ports `80` / `443` only; embedded URL credentials rejected | Same target validation prior to launch |
| **DNS Rebinding Protection** | Custom connect-time `guardedLookup` validates every resolved IPv4/IPv6 address (including `::ffff:` IPv4-mapped IPv6) against private, loopback, link-local, CGNAT, multicast, and reserved ranges on every redirect hop | Local HTTP/CONNECT guard proxy (`startGuardProxy`) forces all Chromium requests (including redirects, subresources, and XHR/fetch) through `guardedLookup` with `--proxy-bypass-list=<-loopback>` |
| **Side-Channel Hardening** | No CORS headers; rejects cross-site browser requests via `Sec-Fetch-Site` | Disables page-level `WebSocket` and `RTCPeerConnection`, enforces `disable_non_proxied_udp`, strips unsafe Chromium flags, aborts images/media/fonts |
| **Resource Limits** | Max 5 redirects, text/HTML/JSON/JS MIME types only, 4 MB decompressed body cap (defuses compression bombs), 15 s timeout | 24 s capture budget, max 500 pushes, 300 hits, 2.5 MB rendered HTML |
| **Netlify Rate Limits** | 60 req / 60 s per IP + domain | 6 req / 60 s per IP + domain |

---

## API Reference

### `GET /api/fetch-page`
Fetches a target page or GTM container script through the SSRF-hardened proxy.

- **Query Parameters**:
  - `url` (required): Target `http://` or `https://` URL.
  - `ua` (optional): `browser` (default, desktop Chrome UA) or `googlebot` (mobile Googlebot UA).
- **Success Response (`200`)**: JSON `ProxyPage` containing `requestedUrl`, `finalUrl`, `status`, `statusText`, `contentType`, `charset`, `redirects`, selected `headers`, `bytes`, `transferBytes`, `truncated`, `fetchedAs`, `elapsedMs`, `timing` (`ttfbMs`, `totalMs`), and `body` / `html`.
- **Error Codes**: `invalid_url` (400), `blocked_address` (403), `forbidden` (403), `method_not_allowed` (405), `unsupported_content` (415), `upstream_error` (502), `timeout` (504), `too_many_redirects` (508).

### `GET /api/capture-page`
Runs the target URL in headless Chromium and returns runtime telemetry and rendered HTML.

- **Query Parameters**:
  - `url` (required): Target `http://` or `https://` URL.
  - `ua` (optional): `browser` (default, 1366×900) or `googlebot` (412×915 mobile).
  - `consent` (optional): `1` to attempt clicking a CMP "Accept All" banner and split events into `before-consent` / `after-consent` phases.
  - `names` (optional): Comma-separated custom `dataLayer` variable names to hook (in addition to `dataLayer`, max 6).
- **Success Response (`200`)**: JSON `CaptureResult` containing `pushes`, `hits`, `scripts`, `consent`, `runtimeIds`, `renderedHtml`, `htmlTruncated`, `blockedRequests`, `timedOut`, and `errors`.

---

## Getting Started

### Prerequisites
- **Node.js 18+** (uses native `fetch`, `AbortController`, and `net.BlockList`).
- For local headless Chromium capture (`/api/capture-page`), either install Chrome/Chromium locally and set `CHROME_EXECUTABLE_PATH`, or configure `BROWSER_WS_ENDPOINT` (e.g., Browserless). Otherwise, `@sparticuz/chromium-min` will download a compatible Chromium pack.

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

### Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server with local `/api/fetch-page` & `/api/capture-page` middleware |
| `npm run build` | Type-check (`tsc --noEmit`) and bundle static assets into `dist/` |
| `npm run preview` | Preview the production build locally with API middleware |
| `npm start` | Start the standalone Node.js production server (`server.mjs`, default port `8765`) |
| `npm test` | Run the Vitest unit & integration test suite |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run typecheck` | Run TypeScript type-checking without emitting files |

---

## Deployment

### Netlify
Connect this repository directly to Netlify. `netlify.toml` configures:
- **Build command**: `npm run build`
- **Publish directory**: `dist`
- **Functions**: `netlify/functions/` (`esbuild` bundler), exposing:
  - `netlify/functions/fetch-page.mts` → `/api/fetch-page`
  - `netlify/functions/capture-page.mts` → `/api/capture-page`
- **Security headers**: `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.

### Standalone Node.js
```bash
npm install
npm run build
PORT=8765 npm start
```
`server.mjs` serves the built SPA from `dist/` with SPA fallback routing and invokes `handleProxyRequest` / `handleCaptureRequest` directly via `tsx/esm/api`.

---

## Project Structure

```text
.
├── netlify/
│   ├── functions/
│   │   ├── capture-page.mts       # Netlify Function wrapper for /api/capture-page
│   │   └── fetch-page.mts         # Netlify Function wrapper for /api/fetch-page
│   └── lib/
│       ├── browser-capture.ts     # Headless Chromium engine, dataLayer hook, CMP clicker, SSRF guard proxy
│       └── page-proxy.ts          # SSRF-hardened HTTP(S) fetcher, DNS guard, charset & decompression
├── src/
│   ├── main.tsx                   # React entrypoint
│   ├── index.css                  # Tailwind CSS styles
│   └── app/
│       ├── DatalayerExplorer.tsx  # Main auditing UI (URL & paste modes, tabs, logs)
│       ├── result-views.tsx       # Result renderers (Schema, Tracking, Runtime, Issues)
│       ├── ui.tsx                 # Reusable UI primitives
│       ├── types.ts               # Shared TypeScript interfaces
│       ├── extraction-utils.ts    # Scan orchestration (static URL, pasted HTML, browser capture)
│       ├── fetchers.ts            # Fetcher fallback chain (own proxy, direct, AllOrigins)
│       ├── html-utils.ts          # Line indexing, URL resolution, fetch helpers
│       ├── js-literal.ts          # Acorn AST parser & literal evaluator
│       ├── schema-extraction.ts   # JSON-LD (with repair), Microdata, and RDFa extractors
│       ├── schema-validation.ts   # Google Rich Results eligibility & GraphIndex validator
│       ├── tracking-extraction.ts # Tag IDs, GTM snippets, dataLayer/gtag AST extraction
│       ├── tracking-validation.ts # GA4 event/ecommerce limits & PII checks
│       ├── gtm-container.ts       # Static gtm.js container parser
│       ├── runtime-capture.ts     # Browser capture client, hit decoder, consent & JS schema diff
│       └── *.test.ts              # Vitest suites (extraction, validation, fetchers, proxy, runtime, capture)
├── server.mjs                     # Standalone Node.js production server
├── vite.config.ts                 # Vite config with /api/* dev & preview middleware
├── vitest.config.ts               # Vitest test configuration
├── netlify.toml                   # Netlify build, functions, and headers config
└── .env.example                   # Optional Chromium / remote browser env vars
```
