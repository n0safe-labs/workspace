import { build } from '@n0safe-labs/pkg-build/config'

/** Build configuration for `@n0safe-labs/config-vitest`. */
export default build({
    root: 'src',
    formats: ['esm', 'cjs'],
})
