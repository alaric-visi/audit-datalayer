/**
 * Standalone production server for Audit DataLayer. Settings are listed in .env.example.
 *
 * Usage:
 *   npm run build
 *   npm start
 */
import path from 'node:path';

try {
    process.loadEnvFile();
} catch {
    // No .env file; every setting in it is optional.
}

const { createAuditServer } = await import('./dist-server/api.mjs').catch((err) => {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err;
    console.error(`${err.message}\nRun \`npm run build\` first.`);
    process.exit(1);
});

const { HOST = '127.0.0.1', ACCESS_PASSWORD, TRUST_PROXY, MAX_CAPTURES } = process.env;
const PORT = Number(process.env.PORT || 8765);
const localOnly = ['127.0.0.1', '::1', 'localhost'].includes(HOST);

const server = createAuditServer({
    distDir: path.join(import.meta.dirname, 'dist'),
    password: ACCESS_PASSWORD || undefined,
    trustProxy: TRUST_PROXY === '1',
    localOnly,
    maxCaptures: Number(MAX_CAPTURES) || undefined,
});

server.listen(PORT, HOST, () => {
    console.log(`Audit DataLayer listening on http://${localOnly ? 'localhost' : HOST}:${PORT}`);
    if (!localOnly && !ACCESS_PASSWORD) {
        console.warn('Warning: anyone who can reach this address can run scans. Set ACCESS_PASSWORD to require a password.');
    }
});
