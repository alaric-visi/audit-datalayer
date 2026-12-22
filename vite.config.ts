import { defineConfig, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { apiMiddleware } from './netlify/lib/node-server.ts';

try {
    process.loadEnvFile();
} catch {
    // No .env file; every setting in it is optional.
}

function auditDatalayerApi(): Plugin {
    return {
        name: 'audit-datalayer-api',
        configureServer: (server) => void server.middlewares.use(apiMiddleware()),
        configurePreviewServer: (server) => void server.middlewares.use(apiMiddleware()),
    };
}

export default defineConfig({
    plugins: [react(), tailwindcss(), auditDatalayerApi()],
    // The content security policy only allows fonts served as files, not inlined ones.
    build: { assetsInlineLimit: 0 },
    server: {
        port: 5173,
    },
});
