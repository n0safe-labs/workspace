import { build } from '@n0safe-labs/pkg-build/config'

/** Build configuration for `@n0safe-labs/cli-declarative-routing`. */
export default build({
    root: 'src',
    entries: ['index.ts'],
    formats: ['cjs'],
    flat: true,
    target: 'node',
    splitting: false,
    sourcemap: 'external',
    external: ['@parcel/watcher'],
})
