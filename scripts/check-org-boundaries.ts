#!/usr/bin/env bun
/**
 * Org boundary check. The org (`packages/**`, `tooling/**`) must be product-agnostic:
 * it has to install, build and test with ZERO products checked out, and every package must be
 * publishable as its own repository.
 *
 * Fails when an org package:
 *   1. mentions a `products/` path,
 *   2. depends on any package that lives under `products/` (names are discovered dynamically,
 *      nothing product-specific is hardcoded here),
 *   3. uses `catalog:` or `workspace:` specifiers (not resolvable outside the monorepo),
 *   4. has a tsconfig/vitest/etc. path that climbs out of the package directory.
 *
 * Usage: bun scripts/check-org-boundaries.ts
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
// `vendor` holds a product's synced COPIES of org packages (see scripts/product.ts): not product packages.
const SKIP = new Set(['node_modules', 'dist', '.turbo', '.next', 'coverage', '.git', 'vendor'])
const TEXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|jsonc|yml|yaml|sh|toml|css)$/

function walk(dir: string, out: string[] = []): string[] {
    if (!existsSync(dir)) return out
    for (const name of readdirSync(dir)) {
        if (SKIP.has(name)) continue
        const full = join(dir, name)
        const st = statSync(full)
        if (st.isDirectory()) walk(full, out)
        else if (TEXT.test(name)) out.push(full)
    }
    return out
}

/** Names of every workspace package that lives under `products/` (whatever products exist). */
function productPackageNames(): Set<string> {
    const names = new Set<string>()
    for (const file of walk(join(ROOT, 'products'))) {
        if (!file.endsWith(`${sep}package.json`)) continue
        try {
            const name = (JSON.parse(readFileSync(file, 'utf8')) as { name?: string }).name
            if (name) names.add(name)
        } catch {
            // unreadable manifest: not a package we can name
        }
    }
    return names
}

/** The package directory (nearest ancestor holding a package.json) of a file. */
function packageDir(file: string): string {
    let dir = resolve(file, '..')
    while (dir.startsWith(ROOT) && dir !== ROOT) {
        if (existsSync(join(dir, 'package.json'))) return dir
        dir = resolve(dir, '..')
    }
    return ROOT
}

const productNames = productPackageNames()
const problems: string[] = []
const report = (file: string, msg: string) =>
    problems.push(`${relative(ROOT, file)}: ${msg}`)

for (const file of [...walk(join(ROOT, 'packages')), ...walk(join(ROOT, 'tooling'))]) {
    const text = readFileSync(file, 'utf8')
    const isManifest = file.endsWith(`${sep}package.json`)

    if (/(^|[^\w])products\//.test(text) && !file.endsWith('.md')) {
        report(file, 'mentions a `products/` path')
    }

    if (isManifest) {
        let manifest: Record<string, Record<string, string> | undefined> = {}
        try {
            manifest = JSON.parse(text) as typeof manifest
        } catch {
            report(file, 'invalid JSON')
            continue
        }
        if (/"(?:catalog|workspace):/.test(text)) {
            const where = Object.entries(manifest).filter(([, v]) => JSON.stringify(v).match(/"(?:catalog|workspace):/)).map(([k]) => k)
            if (where.some((k) => !['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].includes(k))) {
                report(file, `uses catalog:/workspace: in ${where.join(', ')} (not resolvable outside the monorepo)`)
            }
        }
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
            for (const [dep, spec] of Object.entries(manifest[field] ?? {})) {
                if (productNames.has(dep)) report(file, `${field} depends on product package ${dep}`)
                if (spec.startsWith('catalog:') || spec.startsWith('workspace:')) {
                    report(file, `${field}.${dep} uses "${spec}" (use a semver range)`)
                }
            }
        }
        continue
    }

    // Paths that climb out of the package directory.
    if (/\.(json|mts|ts|mjs|js)$/.test(file)) {
        const pkg = packageDir(file)
        for (const m of text.matchAll(/["'`]((?:\.\.\/)+)[^"'`\s]*["'`]/g)) {
            const target = resolve(resolve(file, '..'), m[0].slice(1, -1))
            const rel = relative(pkg, target)
            if (rel.startsWith('..') && !/node_modules/.test(m[0])) {
                report(file, `path ${m[0]} escapes the package directory`)
            }
        }
    }
}

if (problems.length > 0) {
    console.error(`Org boundary check failed (${problems.length}):\n` + problems.map((p) => `  - ${p}`).join('\n'))
    process.exit(1)
}
console.log(`Org boundary check passed (${productNames.size} product package(s) discovered).`)
