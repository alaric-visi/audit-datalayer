# Audit DataLayer: improvement plan

Written 22 December 2026 against commit `5fbda73`. Every item marked **Reproduced** was triggered by running the code; the rest come from reading it.

## Where it stands

The analysis engine is a good base: scraped code is parsed and never executed, server-side request forgery (SSRF) protection is applied at connect time, and the schema rules are kept as plain data. Three things keep it from being professional grade:

1. A clean install doesn't build, and the production server's headline feature silently returns nothing.
2. Some findings are wrong, which matters more than missing features in an audit tool.
3. The results of a scan can't be exported or shared.

**Scope:** the app does one thing, a single scan of a single webpage. Bulk scans, multi-page journeys, scan history, monitoring, command line use and accounts are out of scope. A scan may load the same page more than once, for example to compare consent choices.

The phases follow that order. Sizes are relative (S, M, L).

---

## Phase 1: Make it work and make it right

> **Done, 22 December 2026.** Every item below is fixed with a regression test, except 1.3, which was checked by hand and is covered by the CI file. The tables describe the app as it was before the fixes. Also changed: `.env` is now actually read, an installed Chrome is found automatically, and GA4 length limits for page title, referrer and location match Google's documentation. Still open: testing on a live Netlify deployment.

**Goal:** a clean checkout builds, and every finding can be trusted.

### Broken

| # | Problem | Evidence | Size |
| --- | --- | --- | --- |
| 1.1 | `acorn` is imported but missing from `package.json`, so `npm ci && npm run build` fails, and 4 of 6 test files can't load. | Reproduced. Adding it gives a clean build and 51/51 tests passing (with local Chrome). | S |
| 1.2 | **Under `npm start`, browser capture records no dataLayer pushes and never clicks a consent banner.** `tsx` adds a `__name` helper to the functions injected into the page, where it doesn't exist, so they crash. The app then reports "No consent banner was found". | Reproduced on a live site: 0 pushes with `npm start`, 11 in dev mode, 11 with `__name` defined in the page. | S |
| 1.3 | `tsx` is a dev dependency but `npm start` needs it, so a production-only install can't start. | Code | S |
| 1.4 | If a site drops the connection partway through a compressed page, the fetch never finishes and ignores its own timeout. | Reproduced: still pending at 6 s with a 1.5 s limit. | S |
| 1.5 | The capture time budget isn't enforced. A page with a busy script holds a Chrome process open well past it. | Reproduced: still running at 25 s with an 8 s budget. | M |
| 1.6 | Each page is sent twice in the response (`body` and `html`), so large pages hit the size cap and get cut. | Reproduced: a 3.0 MB page lost its last 13%. | S |

Fix 1.2 by building the server and the injected script ahead of time, which also fixes 1.3. Netlify uses a different bundler, so its deployed capture must be tested separately; this audit did not cover it.

### Wrong findings

| # | What the user sees | Why it's wrong | Size |
| --- | --- | --- | --- |
| 1.7 | "Not preceded by `ecommerce: null`" on correct pages | The runtime check compares labels that include the timestamp, so pushes 1 ms apart never match. Reproduced. | S |
| 1.8 | `OnlineStore` marked "Not eligible: missing address" | Any type ending in "Store" is treated as a physical shop. Reproduced. | S |
| 1.9 | "`user_engagement` is reserved and will be ignored" | GA4 sends that event itself. Reproduced. | S |
| 1.10 | "(no event name) isn't a valid GA4 event name", labelled server-side GA4 | It's Google's own `stats.g.doubleclick.net` request; the code checks for `doubleclick.com`. Reproduced on a live site. | S |
| 1.11 | "Contains an email address" for `logo@2x.png` | The email pattern matches retina image names. Reproduced. | S |
| 1.12 | "`#org` is not defined on this page" | Relative and absolute forms of the same `@id` aren't matched. Reproduced. | S |
| 1.13 | GTM tags shown firing where they are blocked | Trigger exceptions are dropped when decoding the container. Reproduced. | M |
| 1.14 | Pushes from embedded iframes listed as the page's own | The hook runs in every frame without recording which. Reproduced. | S |

### Tag requests: some leak, some break the page

- **Leaks.** The README promises audits "never pollute" analytics. Requests to Reddit, X, Taboola, Hotjar, HubSpot, Segment, Klaviyo, Adobe, `bat.bing.net`, `px4.ads.linkedin.com`, Google's `/rmkt/collect` and `/ccm/form-data`, and GA4 on custom server-side paths are not recognised (reproduced against the matcher). Image pixels are still blocked by a separate rule, but fetch and beacon requests would go out.
- **Breaks.** Google Ads' `conversion_async.js` and Google Publisher Tag scripts are mistaken for hits and replaced with an empty response, so tags that depend on them can't run (reproduced against the matcher).

Fix: one vendor registry that matches on path and request type, and recognises GA4 by its parameters. Correct the README wording. Size M.

**Done when:** continuous integration (CI) runs a clean install, build and all tests, including a capture against the *built* server, and every item above has a regression test.

---

## Phase 2: Security and safe operation

> **Done in code, 22 December 2026, except the container in 2.8.** `npm audit` reports no vulnerabilities. The table describes the app as it was before. For 2.8, captures can use a remote browser service, and the README explains the risk of the bundled Chromium; no container file was added because it couldn't be tested here. Also fixed: a refused connection being reset could crash the server, service workers and pop-ups could send tracking requests past the interception, and downloads are now denied. Phase 1's GTM snippet detection now covers minified snippets. Still open: `/security-review` needs a GitHub remote to compare against, so the review was done by hand, and neither the Netlify deployment nor the new Chromium pack has been tested live.

**Goal:** safe to put on the public internet.

| # | Change | Why | Size |
| --- | --- | --- | --- |
| 2.1 | Upgrade `puppeteer-core`, `jsdom` and `vitest`; align `@sparticuz/chromium-min` (131) with the Chromium it downloads (153). | `npm audit` lists 17 vulnerabilities (3 critical, in the test tools). 9 high ones are in production dependencies. | M |
| 2.2 | Add rate limits and a cap on simultaneous browsers to the standalone server. | It has neither. 70 rapid requests were all processed, and each capture starts a Chrome process. | M |
| 2.3 | Make the third-party fallback opt-in. | When your proxy fails or is blocked, the scanned URL goes to `allorigins.win` by default. That can expose staging or tokenised client URLs. | S |
| 2.4 | Limit the browser's proxy to ports 80 and 443. | It connects to any port on public hosts, so a scanned page could use your server to probe others. Reproduced. | S |
| 2.5 | Fix the static file path check. | `/../dist-private/a.txt` was served from a sibling folder. Limited to folders whose names start with `dist`. Reproduced. | S |
| 2.6 | Add a content security policy and send security headers from the standalone server too. Self-host the fonts. | Netlify sets three headers; the standalone server sets none. | S |
| 2.7 | Listen on localhost by default, with optional access-token protection for hosted use. | The server listens on every network interface with no authentication. | S |
| 2.8 | Run hosted captures in a locked-down container, or use a remote browser service. | The bundled Chromium flags are designed for serverless and weaken its isolation while it opens untrusted pages. | M |
| 2.9 | Stop the server-side capture when the user cancels. | Cancelling only stops the browser waiting. | S |

**Done when:** no high or critical advisories remain in production dependencies, limits are covered by tests, and `/security-review` is clean.

---

## Phase 3: Structure and efficiency

> **Done, 22 December 2026, without the web worker in 3.6.** The table describes the app as it was before. Measured in Chrome, analysing a 1.5 MB page takes under 30 ms, so a worker would add complexity for no visible gain. It also couldn't parse HTML, because workers have no `DOMParser`. TypeScript is on 6.0 rather than 7, because the linter doesn't support 7 yet. `noUncheckedIndexedAccess` was tried and left off. Results for six saved real pages match those from before the phase, apart from one more accurate vendor name and an unused field that was removed.

**Goal:** Phase 4 features can be added without touching everything.

| # | Change | Why | Size |
| --- | --- | --- | --- |
| 3.1 | **Give every finding a stable rule ID**, with its evidence, fix and documentation link. | Findings are only sentences today. Reports, grouping and suggested fixes all need IDs. Do this first. | M |
| 3.2 | Separate the analysis engine from the interface. | Lets the checks be tested on their own and run in a web worker (3.6). | M |
| 3.3 | One shared request adapter and one set of response types. | The adapter is copied between `server.mjs` and `vite.config.ts`; capture types are declared twice. | S |
| 3.4 | One vendor list. | Vendor patterns live in four places and disagree. Builds on the Phase 1 registry. | S |
| 3.5 | Split `DatalayerExplorer.tsx` (638 lines) and `result-views.tsx` (691 lines); move scan state into a `useScan` hook. | Input, scanning, logging and layout share one component. | M |
| 3.6 | Run analysis in a web worker, fetch GTM containers in parallel, and shorten long result lists. | Keeps the page responsive on large scans. | M |
| 3.7 | Add linting, formatting, stricter TypeScript, and component and accessibility tests. Remove unused code (`useToast`, `prefixProxy`). | None of the interface is tested today. | M |
| 3.8 | Upgrade React, Vite, Tailwind and TypeScript, one at a time. | All are at least one major version behind, but none is urgent. | M |

**Done when:** the engine runs without the interface, and behaviour is unchanged against saved real-page fixtures.

---

## Phase 4: Features SEO and PPC professionals would pay for

> **Done, 22 December 2026.** Everything below was built, except Core Web Vitals, which was dropped because another tool already covers it. The meaning of `gcd` comes from the analytics community and matches saved requests, but Google doesn't document it. Reject buttons were tested on Cookiebot and OneTrust banners. The buttons for the other consent platforms haven't been tried on a live site.

### 4A. Reporting (first, because everything else feeds it)

- Export to CSV, JSON and Markdown, plus a print-ready client report. **S–M**
- A summary at the top: what's wrong, what it costs, what to fix first. **M**

### 4B. PPC and tracking

- **Three-way consent test:** no choice, accept and *reject*, side by side. Only accept exists today. **M**
- **Full Consent Mode decoding.** The README claims `gcd` support, but the code only reads `gcs`. **S**
- **Google Ads conversion audit:** IDs and labels, value, currency, transaction ID, duplicate conversions, Conversion Linker and enhanced conversions. **M**
- **Click ID survival test:** load the landing page with test `gclid`, `gbraid`, `wbraid`, `msclkid`, `fbclid` and UTM values, then check they survive redirects and consent and reach the right cookies. **M**
- **GTM consent settings per tag.** **S**

### 4C. SEO

- **Page essentials:** title, description, canonical, robots directives, hreflang, headings and social tags. `X-Robots-Tag` is already fetched and then discarded. **M**
- **Source versus rendered comparison** for those elements, not only structured data. **S**
- **Googlebot versus visitor comparison** in one scan. **S**
- **Suggested structured data fixes** as corrected JSON-LD, with placeholders for facts the page doesn't contain. **M**
- **Whether robots.txt blocks this page, and optional Core Web Vitals for it** (needs a Google API key). **M**

**Done when:** one scan produces a report you could send to a client without editing.

---

## Recommended path

Do Phases 1 and 2 in order, before anyone relies on the results. Then do 3.1 and 3.2, and go straight to 4A and 4B's consent test, which add the most visible value. The rest of Phase 3 can run alongside features.

Each phase should be its own branch, split into small reviewable commits, with tests written before each fix.

## Not covered by this audit

- A live Netlify deployment, including whether bug 1.2 occurs there.
- The downloaded Linux Chromium. Its download links work, but it wasn't run.
- Whether the Google rich result and GA4 rules match Google's current documentation. Check them during Phase 1.
- A full accessibility review.
