#!/usr/bin/env bun
/**
 * Publish every org package whose current version is not on the registry yet. Idempotent: packages already
 * published are skipped, so it is safe to re-run. Publishing is OPT-IN: the default is a dry run.
 *
 *   bun scripts/publish-packages.ts              dry run (npm publish --dry-run)
 *   bun scripts/publish-packages.ts --execute    really publish
 *
 * Needs NODE_AUTH_TOKEN (a token with write:packages) and an npm that targets the package scope's registry.
 *
 * When NPM_READ_TOKEN is set, `npm view` uses it instead. A workflow token that can
 * publish one package often cannot READ every other org package (Actions access is
 * per package), so the existence check must use the read-everything token while
 * publish uses the write token.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const execute = process.argv.includes('--execute')
const readToken = process.env.NPM_READ_TOKEN?.trim() || process.env.NODE_AUTH_TOKEN

type Pkg = { name: string; version: string; dir: string; deps: string[]; private?: boolean }
const pkgs: Pkg[] = []
function visit(dir: string, depth: number) {
    if (depth > 6 || !existsSync(dir)) return
    for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === 'dist') continue
        const sub = join(dir, name)
        if (!statSync(sub).isDirectory()) continue
        const manifest = join(sub, 'package.json')
        if (existsSync(manifest)) {
            const m = JSON.parse(readFileSync(manifest, 'utf8')) as {
                name: string
                version: string
                private?: boolean
                dependencies?: Record<string, string>
                peerDependencies?: Record<string, string>
            }
            const deps = [...Object.keys(m.dependencies ?? {}), ...Object.keys(m.peerDependencies ?? {})]
            pkgs.push({ name: m.name, version: m.version, dir: sub, deps, private: m.private })
        }
        visit(sub, depth + 1)
    }
}
visit(join(ROOT, 'packages'), 0)
visit(join(ROOT, 'tooling'), 0)

const names = new Set(pkgs.map((p) => p.name))
// Dependencies first, so a consumer never lands before the version it needs.
const ordered: Pkg[] = []
const seen = new Set<string>()
const place = (p: Pkg) => {
    if (seen.has(p.name)) return
    seen.add(p.name)
    for (const dep of p.deps) {
        const target = pkgs.find((x) => x.name === dep)
        if (target && names.has(dep)) place(target)
    }
    ordered.push(p)
}
pkgs.forEach(place)

// npm ignores a per-package .npmrc inside a workspace, so give it a user config that reads the token from the
// environment (no secret on disk). Skipped when one is already provided (e.g. by actions/setup-node in CI).
const npmEnv: Record<string, string | undefined> = { ...process.env }
let tmpConfigDir: string | undefined
if (!process.env.NPM_CONFIG_USERCONFIG && process.env.NODE_AUTH_TOKEN) {
    const org = JSON.parse(readFileSync(join(ROOT, 'org.config.json'), 'utf8')) as { scope: string; registry: string }
    tmpConfigDir = mkdtempSync(join(tmpdir(), 'publish-npmrc-'))
    const file = join(tmpConfigDir, '.npmrc')
    writeFileSync(file, `${org.scope}:registry=${org.registry}\n//${new URL(org.registry).host}/:_authToken=\${NODE_AUTH_TOKEN}\n`, { mode: 0o600 })
    npmEnv.NPM_CONFIG_USERCONFIG = file
}
process.on('exit', () => {
    if (tmpConfigDir) rmSync(tmpConfigDir, { recursive: true, force: true })
})

function run(cmd: string[], cwd: string, token: string | undefined) {
    const env = token ? { ...npmEnv, NODE_AUTH_TOKEN: token } : npmEnv
    const p = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', env })
    return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() }
}

let published = 0
let skipped = 0
let failed = 0
for (const pkg of ordered) {
    if (pkg.private) continue
    const exists = run(['npm', 'view', `${pkg.name}@${pkg.version}`, 'version'], pkg.dir, readToken)
    if (exists.code === 0 && exists.out.trim() === pkg.version) {
        console.log(`= ${pkg.name}@${pkg.version} already published`)
        skipped += 1
        continue
    }
    const result = run(['npm', 'publish', ...(execute ? [] : ['--dry-run'])], pkg.dir, process.env.NODE_AUTH_TOKEN)
    if (result.code !== 0 && /E409|Cannot publish over existing version/.test(result.out)) {
        // `npm view` can miss a version the registry knows; a 409 is the registry saying it is already there.
        console.log(`= ${pkg.name}@${pkg.version} already published`)
        skipped += 1
        continue
    }
    if (result.code === 0) {
        console.log(`${execute ? '+ published' : '~ would publish'} ${pkg.name}@${pkg.version}  (${relative(ROOT, pkg.dir)})`)
        published += 1
    } else {
        console.error(`! ${pkg.name}@${pkg.version} failed:\n${result.out}`)
        failed += 1
    }
}
console.log(`\n${execute ? 'published' : 'dry run'}: ${published}, already there: ${skipped}, failed: ${failed}`)
process.exit(failed > 0 ? 1 : 0)
