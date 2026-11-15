/// <reference types="vitest" />
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig, type ViteUserConfigExport } from 'vitest/config'

/**
 * Alias every workspace package name to its `src` directory.
 *
 * Tests must run against **source**, not built output. Packages publish
 * `exports` whose runtime targets are `dist/**`, so an import of
 * `@scope/some-package/builder/x` would load the built copy while a sibling module
 * imports the source directly — two module instances, which breaks shared state
 * and circular initialisation (`Cannot access 'X' before initialization`).
 *
 * String keys prefix-match in Vite, so `@scope/utils` also covers
 * `@scope/utils/anything`.
 *
 * Walks upward from cwd to the nearest manifest declaring `workspaces`, expands
 * its globs (including globs that point outside the root directory), then
 * registers each package that has both a manifest and a `src` directory.
 */
export function workspaceSourceAliases(): Record<string, string> {
    const aliases: Record<string, string> = {}

    const root = findWorkspaceRoot(process.cwd())
    if (root === null) return aliases

    for (const pkgDir of expandWorkspaceGlobs(root.dir, root.patterns)) {
        const src = join(pkgDir, 'src')
        // `src` may itself be absent for root-entry or config-only packages.
        if (!existsSync(src)) continue
        try {
            const manifest = JSON.parse(
                readFileSync(join(pkgDir, 'package.json'), 'utf8')
            ) as { name?: string }
            if (manifest.name) aliases[manifest.name] = src
        } catch {
            // Ignore unreadable manifests.
        }
    }
    return aliases
}

/** The workspace globs a manifest declares, in either `workspaces` form. */
function workspacePatterns(manifest: unknown): string[] {
    if (typeof manifest !== 'object' || manifest === null) return []
    const workspaces = (manifest as { workspaces?: unknown }).workspaces
    const list = Array.isArray(workspaces)
        ? workspaces
        : (workspaces as { packages?: unknown } | undefined)?.packages
    return Array.isArray(list)
        ? list.filter((entry): entry is string => typeof entry === 'string')
        : []
}

/**
 * Walk up from `start` to the nearest `package.json` that declares `workspaces`.
 * That directory is the workspace root of WHICHEVER checkout runs the tests: the monorepo,
 * or one product on its own. Nothing here knows what the repository contains.
 */
function findWorkspaceRoot(
    start: string
): { dir: string; patterns: string[] } | null {
    let current = start
    for (let depth = 0; depth < 10; depth += 1) {
        const manifestPath = join(current, 'package.json')
        if (existsSync(manifestPath)) {
            try {
                const patterns = workspacePatterns(
                    JSON.parse(readFileSync(manifestPath, 'utf8'))
                )
                if (patterns.length > 0) return { dir: current, patterns }
            } catch {
                // Not a readable manifest: keep walking.
            }
        }
        const parent = resolve(current, '..')
        if (parent === current) break
        current = parent
    }
    return null
}

/** Directories that are never workspace members and never worth descending into. */
const SKIP_DIRS = new Set([
    'node_modules',
    'dist',
    'build',
    'out',
    'coverage',
    'src',
    'test',
    'tests',
    '__tests__',
    'e2e',
    'docs',
    'public',
    'scripts',
])

/** How deep a `**` is followed below its base directory. */
const MAX_DEPTH = 6

const hasGlob = (segment: string): boolean => /[*?[\]{}]/.test(segment)

/** Every directory with a `package.json` that the workspace globs select. Negations are skipped. */
function expandWorkspaceGlobs(root: string, patterns: string[]): string[] {
    const found = new Set<string>()

    const children = (dir: string): string[] => {
        try {
            return readdirSync(dir, { withFileTypes: true })
                .filter(
                    (entry) =>
                        entry.isDirectory() &&
                        !entry.name.startsWith('.') &&
                        !SKIP_DIRS.has(entry.name)
                )
                .map((entry) => join(dir, entry.name))
        } catch {
            return []
        }
    }

    const collect = (dir: string, depth: number): void => {
        if (existsSync(join(dir, 'package.json'))) found.add(dir)
        if (depth >= MAX_DEPTH) return
        for (const child of children(dir)) collect(child, depth + 1)
    }

    const walk = (dir: string, segments: string[]): void => {
        const [head, ...rest] = segments
        if (head === undefined) {
            if (existsSync(join(dir, 'package.json'))) found.add(dir)
            return
        }
        if (head === '**') {
            // `**` matches zero or more directories.
            walk(dir, rest)
            if (rest.length === 0) {
                for (const child of children(dir)) collect(child, 1)
            } else {
                const descend = (current: string, depth: number): void => {
                    if (depth >= MAX_DEPTH) return
                    for (const child of children(current)) {
                        walk(child, rest)
                        descend(child, depth + 1)
                    }
                }
                descend(dir, 0)
            }
            return
        }
        if (hasGlob(head)) {
            const source = head
                .replace(/[.+^$(){}|\\[\]]/g, '\\$&')
                .replace(/\*/g, '[^/]*')
                .replace(/\?/g, '.')
            const matcher = new RegExp(`^${source}$`)
            for (const child of children(dir)) {
                if (matcher.test(child.slice(dir.length + 1))) walk(child, rest)
            }
            return
        }
        walk(resolve(dir, head), rest)
    }

    for (const pattern of patterns) {
        if (pattern.startsWith('!')) continue
        walk(
            root,
            pattern.split('/').filter((segment) => segment !== '' && segment !== '.')
        )
    }
    return [...found]
}

/** One alias rule. The array form, because object keys have no guaranteed order. */
export type AliasEntry = { find: string | RegExp; replacement: string }

/**
 * The base alias rules, in ARRAY form and in a deliberate order.
 *
 * ── WHY THIS IS NO LONGER AN OBJECT ─────────────────────────────────────────
 * The object form was `{ '@': './src', '~': './', ...packages }`, and Vite gives
 * object keys no guaranteed precedence. That worked only because no consumer had
 * two aliases where one was a prefix of the other — until `apps/api` needed
 * `@/core/*` to resolve into `../shared/src/core/*` while `@/*` still resolved into
 * its own `./src/*`. With `'@'` winning, every `@/core/...` import was rewritten to
 * `./src/core/...`, a directory that does not exist.
 *
 * Order, most specific first:
 *   1. `<scope>/<name>` — workspace packages, so a test loads SOURCE not `dist/`
 *   2. `~`             — the project root
 *   3. `@/`            — the project's own `src/`, LAST because `'@'` also
 *                        prefix-matches `<scope>/...` and every `@/…` subpath
 *
 * `@/` is expressed as a regex capturing the remainder so a consumer can put its
 * own `@/core` rule ahead of it without the two fighting.
 */
function baseAliasEntries(): AliasEntry[] {
    return [
        ...Object.entries(workspaceSourceAliases()).map(
            ([find, replacement]) => ({ find, replacement })
        ),
        { find: '~', replacement: '.' },
        { find: /^@\/(.*)$/, replacement: 'src/$1' },
        // A bare `@` import (no subpath) still resolves to `src`.
        //
        // ── WHY THIS IS A REGEX AND NOT THE STRING '@' ──────────────────────────
        // `@rollup/plugin-alias` orders its entries with REGEX rules last, whatever
        // position they hold in the array. A string `'@'` is therefore evaluated
        // before `/^@\/core/`, and its match rule (`importee.startsWith(find + '/')`)
        // makes it swallow every `@/core/...` import — rewriting it to
        // `src/@/core/...` and undoing the shared remap entirely. Anchoring the regex
        // to `@` alone means it matches only a bare `@` and defers everything else to
        // the rules above it.
        { find: /^@$/, replacement: 'src' },
    ]
}

/**
 * Base Vitest configuration for all packages
 */
export const createBaseConfig = (
    overrides: ViteUserConfigExport = {}
): ViteUserConfigExport => {
    const baseAliases: AliasEntry[] = baseAliasEntries()

    // `resolve.alias` from an override must ADD to the base aliases, not replace
    // them — otherwise a package that declares its own alias silently loses source
    // resolution for every dependency.
    //
    // An override ARRAY is prepended (its rules are more specific) and the base
    // array appended after it. An override OBJECT keeps the historical spread
    // behaviour so existing consumers are unaffected.
    const overrideResolve = (
        overrides as {
            resolve?: { alias?: Record<string, string> | AliasEntry[] }
        }
    ).resolve
    const overrideAlias = overrideResolve?.alias

    const alias: Record<string, string> | AliasEntry[] = Array.isArray(
        overrideAlias
    )
        ? [...overrideAlias, ...baseAliases]
        : {
              ...Object.fromEntries(
                  baseAliases.map((entry) => [
                      String(entry.find),
                      entry.replacement,
                  ])
              ),
              ...(overrideAlias ?? {}),
          }

    // ── WHY THE WORKER COUNT IS CAPPED ───────────────────────────────────────
    // Every service/web project runs with `server.deps.inline: true` and
    // `esbuild: false` + the SWC decorator plugin, so each worker re-transforms the
    // whole inlined `node_modules` graph in its own heap. Defaulting to one worker
    // per core (12 on the reference machine) did not make the suite faster:
    // measured 449% CPU over 5m05s with a 1.37 GB peak, i.e. memory-bound
    // thrashing rather than parallelism. Half the cores keeps each heap below the
    // point where v8 spends its time in major GC.
    const merged: ViteUserConfigExport = {
        ...overrides,
        resolve: {
            ...overrideResolve,
            alias,
        },
    }

    const result = defineConfig({
        test: {
            globals: true,
            environment: 'node',
            include: ['**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
            exclude: [
                '**/node_modules/**',
                '**/dist/**',
                '**/cypress/**',
                '**/.{idea,git,cache,output,temp}/**',
                '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build}.config.*',
            ],
            coverage: {
                provider: 'v8',
                reporter: ['text', 'json', 'html'],
                reportsDirectory: './coverage',
                clean: true,
                exclude: [
                    'coverage/**',
                    'dist/**',
                    '**/[.]**',
                    'packages/*/test{,s}/**',
                    '**/*.d.ts',
                    '**/virtual:*',
                    '**/__x00__*',
                    '**/\x00*',
                    'cypress/**',
                    'test{,s}/**',
                    'test{,-*}.{js,cjs,mjs,ts,tsx,jsx}',
                    '**/*{.,-}test.{js,cjs,mjs,ts,tsx,jsx}',
                    '**/*{.,-}spec.{js,cjs,mjs,ts,tsx,jsx}',
                    '**/tests/**',
                    '**/__tests__/**',
                ],
            },
            // Common setup files
            setupFiles: [],
            maxWorkers: maxWorkersSetting(),
            // Timeout settings
            testTimeout: 10000,
            hookTimeout: 10000,
        },
        // Aliases are merged into `merged.resolve` above, including any package
        // overrides.
        ...merged,
    })

    // ── WHY THIS IS SET AFTER THE SPREAD ─────────────────────────────────────
    // `...merged` is shallow, so a consumer that passes its own `test` block — every
    // service app does, through `createServiceTestConfig` — replaces the base `test`
    // block wholesale and would drop the cap. Applying it here keeps the cap on both
    // paths without changing the merge semantics the consumers already rely on
    // (notably: a config that declares `projects` must NOT inherit the base
    // `include`, or the root run would collect every spec a second time). A consumer
    // that sets its own `maxWorkers` keeps it.
    const resultTest = (result as { test?: { maxWorkers?: number | string } })
        .test
    if (resultTest !== undefined && resultTest.maxWorkers === undefined) {
        resultTest.maxWorkers = maxWorkersSetting()
    }

    return result
}

/**
 * The worker cap for this run.
 *
 * `50%` rather than a fixed number so a small CI box is not oversubscribed and a
 * large one still gains. `VITEST_MAX_WORKERS` wins so a beefy machine can raise
 * it without a code change.
 */
function maxWorkersSetting(): number | string {
    const fromEnv = process.env.VITEST_MAX_WORKERS
    if (fromEnv !== undefined && fromEnv.length > 0) {
        const asNumber = Number(fromEnv)
        return Number.isInteger(asNumber) && asNumber > 0 ? asNumber : fromEnv
    }
    return '50%'
}

export const defaultConfig = createBaseConfig()

export default defaultConfig
