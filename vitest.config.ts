import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        // The capture tests start a Chrome each; more at once and they miss their time limits.
        maxConcurrency: 3,
        include: ['src/**/*.test.{ts,tsx}', 'netlify/tests/**/*.test.ts'],
    },
});
