import fs from 'fs-extra'
import path from 'path'
import { fileURLToPath } from 'url'

const PACKAGE_NAME = '@n0safe-labs/cli-declarative-routing'

/**
 * Directory of this package (the one holding `assets/` and `package.json`), found at RUN time.
 *
 * Not `__dirname` / `import.meta.*`: Bun's bundler replaces them with constants holding the BUILD machine's absolute
 * path, so a published copy would look for its assets in the author's checkout. The running script (`process.argv[1]`,
 * i.e. `dist/index.js`, symlink resolved) is real at run time, so walk up from it. When the CLI is not the entry
 * (tests, other tools importing the source) fall back to the source layout, where `import.meta` is accurate.
 */
export function packageRoot(): string {
    try {
        let dir = path.dirname(fs.realpathSync(process.argv[1] ?? ''))
        for (let depth = 0; depth < 4; depth++) {
            const manifest = path.join(dir, 'package.json')
            if (
                fs.existsSync(manifest) &&
                fs.readJSONSync(manifest).name === PACKAGE_NAME
            ) {
                return dir
            }
            dir = path.dirname(dir)
        }
    } catch {
        // fall through to the source layout
    }
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
}
