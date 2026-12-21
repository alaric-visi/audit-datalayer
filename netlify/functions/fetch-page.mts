/**
 * Netlify Function: same-origin page fetcher for the DataLayer Explorer.
 * Location: netlify/functions/fetch-page.mts, with the shared code in netlify/lib/.
 */
import type { Config } from '@netlify/functions';
import { handleProxyRequest } from '../lib/page-proxy';

export default (req: Request) => handleProxyRequest(req);

export const config: Config = {
    path: '/api/fetch-page',
    method: 'GET',
    // A scan makes up to 6 requests (the page plus up to 5 GTM containers), so this allows ~10 scans a minute per visitor.
    rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
