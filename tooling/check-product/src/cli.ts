#!/usr/bin/env bun
/**
 * check-product — run from a product root (or pass a directory).
 *
 * A product needs the org; it must work from its own repository. This fails when the product:
 *   1. lists a workspace glob that leaves its root (starts with two dots),
 *   2. depends on an org package (`@n0safe-labs/*`) with anything but a semver range
 *      (`*`, `workspace:`, `catalog:`, `file:`, `link:` only work inside the monorepo),
 *   3. has a relative path in code/config that climbs out of the product root,
 *   4. has a bun.lock that mentions paths outside the product root.
 * Org packages live in `vendor/` (copies in the monorepo, git submodules once split) and are skipped.
 * Add `check-product-ignore` to a line to silence it on purpose.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const root = resolve(process.argv[2] ?? process.cwd())
const SKIP = new Set(['node_modules', 'dist', '.turbo', '.next', 'out', 'coverage', '.git', 'vendor', '.source'])
const TEXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|jsonc|yml|yaml|sh|toml)$/
const problems: string[] = []
const report = (file: string, msg: string) => problems.push(`${relative(root, file) || '.'}: ${msg}`)

function files(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (SKIP.has(name)) continue
        const full = join(dir, name)
        const st = statSync(full)
        if (st.isDirectory()) files(full, out)
        else if (TEXT.test(name) && st.size < 1_500_000) out.push(full)
    }
    return out
}

const semver = /^[~^]?\d+(\.\d+){0,2}([-+][\w.-]+)?$|^[<>=]+\s*\d|^\d+(\.\d+|\.x)*\s*\|\|/

const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    workspaces?: string[] | { packages?: string[] }
}
const globs = Array.isArray(rootManifest.workspaces) ? rootManifest.workspaces : (rootManifest.workspaces?.packages ?? [])
for (const glob of globs) {
    if (glob.replace(/^!/, '').startsWith('..')) report(join(root, 'package.json'), `workspace glob "${glob}" leaves the product root`)
}

for (const file of files(root)) {
    const text = readFileSync(file, 'utf8')

    if (file.endsWith(`${sep}package.json`)) {
        const manifest = JSON.parse(text) as Record<string, Record<string, string> | undefined>
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
            for (const [dep, spec] of Object.entries(manifest[field] ?? {})) {
                if (dep.startsWith('@n0safe-labs/') && !semver.test(spec)) {
                    report(file, `${field}.${dep} is "${spec}" (org packages need a semver range)`)
                }
                if (/^(file|link):/.test(spec) && /\.\.\//.test(spec)) report(file, `${field}.${dep} uses "${spec}" outside the root`)
            }
        }
        continue
    }

    const dir = dirname(file)
    text.split('\n').forEach((line, index) => {
        if (line.includes('check-product-ignore')) return
        for (const m of line.matchAll(/["'`]((?:\.\.\/)+[^"'`\s]*)["'`]/g)) {
            const target = resolve(dir, m[1] as string)
            if (target !== root && !target.startsWith(root + sep)) {
                report(file, `line ${index + 1}: path "${m[1]}" climbs out of the product root`)
            }
        }
    })
}

const lock = join(root, 'bun.lock')
if (existsSync(lock)) {
    const text = readFileSync(lock, 'utf8')
    for (const m of text.matchAll(/"((?:\.\.\/)+[^"]*)"/g)) report(lock, `mentions "${m[1]}" outside the product root`)
    if (/"\.org\//.test(text)) report(lock, 'mentions ".org/" (old vendoring layout): regenerate it')
}

if (problems.length > 0) {
    console.error(`check-product failed (${problems.length}):\n` + problems.map((p) => `  - ${p}`).join('\n'))
    process.exit(1)
}
console.log('check-product passed: the product only needs the org, through vendor/ and semver ranges.')
