/// <reference types="vitest" />
import { defineProject } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import * as path from 'path'
import { createReactConfig } from '@n0safe-labs/config-vitest/react'

// The package imports itself by name (`<own name>/lib/utils`). In the monorepo the workspace resolves that; a standalone
// checkout (CI, the package's own repository) has no workspace, so alias the own name to the sources.
const ownName = (
    JSON.parse(
        readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
    ) as { name: string }
).name

export default defineProject(
    createReactConfig({
        plugins: [react()],
        test: {
            name: 'ui',
            environment: 'jsdom',
            include: [
                '**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
                '**/__tests__/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
            ],
            exclude: [
                'node_modules',
                'dist',
                'components/shadcn/**/*', // Exclude shadcn components from testing
            ],
            setupFiles: ['./vitest.setup.ts'],
            globals: true,
        },
        resolve: {
            alias: {
                [ownName]: path.resolve(process.cwd(), './src'),
                '@': path.resolve(process.cwd(), './src'),
                '~': path.resolve(process.cwd(), './'),
            },
        },
    })
)
