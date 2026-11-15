import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const own = fileURLToPath(new URL('./src/index.ts', import.meta.url))

export default defineConfig({
    resolve: {
        // Self-imports by package name resolve to source so tests never depend on a prior build.
        alias: {
            '@n0safe-labs/effect-core': own,
        },
    },
    test: {
        name: 'effect-core',
        globals: true,
        environment: 'node',
        include: ['src/**/*.{test,spec}.ts'],
    },
})
