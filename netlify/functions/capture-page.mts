/**
 * Netlify Function: runs the page in headless Chromium and records dataLayer pushes, tag requests
 * and the consent flow. Location: netlify/functions/capture-page.mts, with the shared code in netlify/lib/.
 *
 * Environment variables (all optional):
 *   CHROMIUM_PACK_URL     Where to download the Chromium pack on cold start. Defaults to the matching
 *                         GitHub release; host a copy somewhere faster (e.g. S3 near your function) for quicker cold starts.
 *   BROWSER_WS_ENDPOINT   Use a remote browser service (e.g. Browserless) instead of launching Chromium here.
 *   CHROME_EXECUTABLE_PATH  Local Chrome for `netlify dev`.
 */
import type { Config } from '@netlify/functions';
import { handleCaptureRequest } from '../lib/browser-capture';

export default (req: Request) => handleCaptureRequest(req, { budgetMs: 24_000 });

export const config: Config = {
    path: '/api/capture-page',
    method: 'GET',
    // Each capture runs a browser for up to ~25 s, so keep this low. The consent comparison makes two.
    rateLimit: { windowLimit: 6, windowSize: 60, aggregateBy: ['ip', 'domain'] },
    // Chromium is happier with more memory. Uncomment if your Netlify plan allows setting it.
    // memory: 2048,
};
