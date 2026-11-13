/**
 * Helpers shared by the workspace commands (`ws link`, `ws impact`, `ws pr`): where the repositories are, how to run git
 * and gh, and the small state file recording which products use the local org packages.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

export const ROOT = resolve(import.meta.dir, '..', '..')
export const config = JSON.parse(readFileSync(join(ROOT, 'org.config.json'), 'utf8')) as { org: string; scope: string }
export const ORG = config.org
export const SCOPE = config.scope // e.g. @n0safe-labs

const SKIP = new Set(['node_modules', 'dist', '.turbo', '.next', 'coverage', 'vendor', '.git'])

export type Result = { code: number; out: string }
export function run(cmd: string[], cwd: string = ROOT, env: Record<string, string> = {}): Result {
    const p = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
    return { code: p.exitCode ?? 1, out: p.stdout.toString() + p.stderr.toString() }
}
export function live(cmd: string[], cwd: string = ROOT, env: Record<string, string> = {}): number {
    const p = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env }, stdio: ['inherit', 'inherit', 'inherit'] })
    return p.exitCode ?? 1
}
export const git = (args: string[], cwd: string = ROOT) => run(['git', ...args], cwd)
export const ghToken = () => run(['gh', 'auth', 'token']).out.trim()

// ---- repositories ---------------------------------------------------------------------------------------------------
export type Repo = {
    kind: 'package' | 'product'
    /** Short name used on the command line: the directory name (`ui`, `deployer`). */
    name: string
    dir: string
    /** `<org>/<repo>` */
    slug: string
}

export function slugOf(dir: string): string {
    const url = git(['remote', 'get-url', 'origin'], dir).out.trim()
    return url.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? ''
}

/** The package repositories (submodules of the workspace) and the checked-out products, each with its own git repo. */
export function repos(): Repo[] {
    const found: Repo[] = []
    const modules = join(ROOT, '.gitmodules')
    if (existsSync(modules)) {
        for (const m of readFileSync(modules, 'utf8').matchAll(/^\s*path\s*=\s*(.+)$/gm)) {
            const dir = join(ROOT, (m[1] as string).trim())
            if (existsSync(join(dir, '.git'))) found.push({ kind: 'package', name: dir.split('/').pop() as string, dir, slug: slugOf(dir) })
        }
    }
    const products = join(ROOT, 'products')
    if (existsSync(products)) {
        for (const category of readdirSync(products)) {
            const base = join(products, category)
            if (!statSync(base).isDirectory()) continue
            for (const name of readdirSync(base)) {
                const dir = join(base, name)
                if (existsSync(join(dir, '.git'))) found.push({ kind: 'product', name, dir, slug: slugOf(dir) })
            }
        }
    }
    return found
}

/** Pick repositories by short name or `<org>/<repo>` slug; unknown names stop the command. */
export function pick(all: Repo[], wanted: string[]): Repo[] {
    return wanted.map((w) => {
        const hit = all.find((r) => r.name === w || r.slug === w)
        if (!hit) {
            console.error(`unknown repository "${w}". Known: ${all.map((r) => r.name).join(', ')}`)
            process.exit(2)
        }
        return hit
    })
}

export function currentBranch(dir: string): string {
    return git(['rev-parse', '--abbrev-ref', 'HEAD'], dir).out.trim()
}
export function defaultBranch(dir: string): string {
    const head = git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], dir)
    return head.code === 0 ? head.out.trim().replace(/^origin\//, '') : 'main'
}
export const isDirty = (dir: string) => git(['status', '--porcelain'], dir).out.trim() !== ''

// ---- org packages -----------------------------------------------------------------------------------------------------
export type OrgPackage = { name: string; version: string; dir: string; repo: Repo; deps: string[] }

/** Every `@org/*` package in the package repositories (a repo can hold nested ones, e.g. config-eslint). */
export function orgPackages(all: Repo[]): OrgPackage[] {
    const out: OrgPackage[] = []
    for (const repo of all.filter((r) => r.kind === 'package')) {
        const visit = (dir: string, depth: number) => {
            if (depth > 4) return
            const manifest = join(dir, 'package.json')
            if (existsSync(manifest)) {
                const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, any>
                if (pkg.name?.startsWith(`${SCOPE}/`)) {
                    const deps = ['dependencies', 'peerDependencies', 'optionalDependencies']
                        .flatMap((f) => Object.keys(pkg[f] ?? {}))
                        .filter((d) => d.startsWith(`${SCOPE}/`))
                    out.push({ name: pkg.name, version: pkg.version, dir, repo, deps })
                }
            }
            for (const entry of readdirSync(dir)) {
                if (SKIP.has(entry)) continue
                const sub = join(dir, entry)
                if (statSync(sub).isDirectory()) visit(sub, depth + 1)
            }
        }
        visit(repo.dir, 0)
    }
    return out
}

/** The git tag that records which commit of a package repository a version was released from. */
export const releaseTag = (pkg: { name: string; version: string }) => `${pkg.name.replace(`${SCOPE}/`, '')}@${pkg.version}`

/** `@org/*` ranges a product declares, anywhere in its manifests: name -> distinct ranges. */
export function declaredOrgRanges(productDir: string): Map<string, Set<string>> {
    const found = new Map<string, Set<string>>()
    const visit = (dir: string, depth: number) => {
        if (depth > 6) return
        for (const entry of readdirSync(dir)) {
            if (SKIP.has(entry)) continue
            const sub = join(dir, entry)
            let st
            try {
                st = statSync(sub)
            } catch {
                continue
            }
            if (st.isDirectory()) visit(sub, depth + 1)
            else if (entry === 'package.json') {
                const pkg = JSON.parse(readFileSync(sub, 'utf8')) as Record<string, Record<string, string> | undefined>
                for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
                    for (const [dep, range] of Object.entries(pkg[field] ?? {})) {
                        if (dep.startsWith(`${SCOPE}/`)) (found.get(dep) ?? found.set(dep, new Set()).get(dep)!).add(range)
                    }
                }
            }
        }
    }
    visit(productDir, 0)
    return found
}

// ---- link state ---------------------------------------------------------------------------------------------------------
const LINK_FILE = join(ROOT, '.ws', 'link.json')
export function linkedProducts(): string[] {
    try {
        return (JSON.parse(readFileSync(LINK_FILE, 'utf8')) as { linked: string[] }).linked
    } catch {
        return []
    }
}
export function setLinkedProducts(list: string[]): void {
    mkdirSync(join(ROOT, '.ws'), { recursive: true })
    writeFileSync(LINK_FILE, `${JSON.stringify({ linked: [...new Set(list)].sort() }, null, 2)}\n`)
}

export const rel = (p: string) => relative(ROOT, p)
