import { defineConfig } from 'vitest/config'

export default defineConfig({
    test: {
        name: 'lifecycle',
        globals: true,
        environment: 'node',
        include: ['src/**/*.{test,spec}.ts'],
    },
})
