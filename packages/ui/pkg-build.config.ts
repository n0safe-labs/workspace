import { build } from '@n0safe-labs/pkg-build/config'

/** Build configuration for `@n0safe-labs/ui`. */
export default build({
    root: 'src',
    entries: ['index.ts'],
    include: ['components', 'hooks', 'lib'],
    variants: ['development', 'production'],
    copy: [
        {
            from: 'src/styles',
            to: 'dist/styles',
        },
    ],
})
