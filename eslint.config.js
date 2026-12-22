import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    { ignores: ['dist', 'dist-server', 'node_modules', '.netlify'] },
    js.configs.recommended,
    tseslint.configs.recommended,
    reactHooks.configs.flat.recommended,
    {
        languageOptions: { globals: { ...globals.browser, ...globals.node } },
        rules: {
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
        },
    },
    {
        // The checks must run without the interface or a server.
        files: ['src/engine/**/*.ts', 'src/shared/**/*.ts'],
        rules: { 'no-restricted-imports': ['error', { patterns: ['react', 'react-dom', 'lucide-react', '**/app/*', '**/netlify/*', 'node:*'] }] },
    },
    { files: ['src/**/*.test.{ts,tsx}'], rules: { 'no-restricted-imports': 'off' } },
);
