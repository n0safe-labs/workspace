import { build } from '@n0safe-labs/pkg-build/config'

/** Build configuration for `@n0safe-labs/config-prettier`. */
export default build({
    root: 'src',
    formats: ['esm', 'cjs'],
})
