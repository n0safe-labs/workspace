#!/usr/bin/env bun
/**
 * Generic product runner. The org root only orchestrates: it never names a product.
 *
 *   bun run product                         list discovered products
 *   bun run product <name>                  list that product's scripts
 *   bun run product <name> <script> [args]  run `bun run <script> [args]` in products/<cat>/<name>
 *   bun run product <name> install          install the product's dependencies (syncs vendor/ first)
 *   bun run product <name> plan-submodules <base-url>   print the commands that turn vendor/ into git submodules
 *   bun run products <script> [args]        run <script> in EVERY product that defines it
 *
 * Products are discovered from `products/<category>/<name>/package.json` at call time, so adding or
 * removing a product needs no change here or in the root package.json.
 * `typecheck` and `type-check` are treated as the same script name.
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, watch } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { linkedProducts } from './lib/ws-shared'

const ROOT = resolve(import.meta.dir, '..')
const PRODUCTS = join(ROOT, 'products')

/**
 * Inside the monorepo a product vendors the org packages it needs into `<product>/vendor/{packages,tooling}`
 * (git-ignored COPIES, kept in sync on every run). Turborepo refuses workspaces outside its root and
 * canonicalizes symlinks, so a real directory inside the product is the only layout both Bun and Turborepo
 * accept. It is also the shape the product has after the split, when `vendor/*` are git submodules of the org
 * package repos. Only the transitive closure of the `@n0safe-labs/*` dependencies the product declares is copied.
 * Standalone (no org checkout), `vendor` is absent, the workspace globs match nothing and the same semver ranges
 * resolve from the registry.
 *
 * Vendoring is OPT-IN per product (`bun run ws link on <product>`, recorded in .ws/link.json): an unlinked product
 * installs from the registry like it does on CI and for any contributor, and `ws link off` goes back to that.
 */
const ORG_SKIP = new Set(['node_modules', 'dist', '.turbo', '.next', 'coverage'])

function orgManifests(): Map<string, string> {
    const found = new Map<string, string>() // package name -> absolute dir
    const visit = (dir: string, depth: number) => {
        if (depth > 6 || !existsSync(dir)) return
        for (const name of readdirSync(dir)) {
            if (ORG_SKIP.has(name)) continue
            const sub = join(dir, name)
            if (!statSync(sub).isDirectory()) continue
            const manifest = join(sub, 'package.json')
            if (existsSync(manifest)) {
                const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }
                if (pkg.name) found.set(pkg.name, sub)
            }
            visit(sub, depth + 1)
        }
    }
    visit(join(ROOT, 'packages'), 0)
    visit(join(ROOT, 'tooling'), 0)
    return found
}

function declaredOrgDeps(productDir: string): Set<string> {
    const names = new Set<string>()
    const visit = (dir: string, depth: number) => {
        if (depth > 6) return
        for (const name of readdirSync(dir)) {
            if (ORG_SKIP.has(name) || name === 'vendor' || name.startsWith('.git')) continue
            const sub = join(dir, name)
            let st
            try {
                st = statSync(sub)
            } catch {
                continue
            }
            if (st.isDirectory()) visit(sub, depth + 1)
            else if (name === 'package.json') {
                const pkg = JSON.parse(readFileSync(sub, 'utf8')) as Record<string, Record<string, string> | undefined>
                for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
                    for (const dep of Object.keys(pkg[field] ?? {})) if (dep.startsWith('@n0safe-labs/')) names.add(dep)
                }
            }
        }
    }
    visit(productDir, 0)
    return names
}

/** Mirror `src` into `dest`: copy new/changed files, delete stale ones, keep node_modules/dist/.turbo in dest. */
function mirror(src: string, dest: string): void {
    mkdirSync(dest, { recursive: true })
    const wanted = new Set<string>()
    for (const name of readdirSync(src)) {
        if (ORG_SKIP.has(name)) continue
        wanted.add(name)
        const from = join(src, name)
        const to = join(dest, name)
        const st = statSync(from)
        if (st.isDirectory()) {
            mirror(from, to)
        } else {
            let same = false
            try {
                const cur = statSync(to)
                same = cur.size === st.size && cur.mtimeMs >= st.mtimeMs
            } catch {
                // missing
            }
            if (!same) {
                copyFileSync(from, to)
                utimesSync(to, st.atime, st.mtime)
            }
        }
    }
    for (const name of readdirSync(dest)) {
        if (!wanted.has(name) && !ORG_SKIP.has(name)) rmSync(join(dest, name), { recursive: true, force: true })
    }
}

function syncOrg(productDir: string): Set<string> {
    const org = orgManifests()
    const closure = new Set<string>()
    const queue = [...declaredOrgDeps(productDir)]
    while (queue.length) {
        const name = queue.pop() as string
        if (closure.has(name) || !org.has(name)) continue
        closure.add(name)
        const dir = org.get(name) as string
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
            for (const dep of Object.keys(pkg[field] ?? {})) if (dep.startsWith('@n0safe-labs/')) queue.push(dep)
        }
    }
    const orgDir = join(productDir, 'vendor')
    // Replace the old symlink layout, if present.
    for (const name of ['packages', 'tooling']) {
        const link = join(orgDir, name)
        try {
            if (lstatSync(link).isSymbolicLink()) rmSync(link)
        } catch {
            // absent
        }
    }
    const keep = new Set<string>()
    for (const name of closure) {
        const src = org.get(name) as string
        const rel = relative(ROOT, src)
        keep.add(rel)
        mirror(src, join(orgDir, rel))
    }
    // Drop vendored packages the product no longer needs (nested packages included).
    const prune = (base: string, rel: string) => {
        if (!existsSync(base)) return
        for (const entry of readdirSync(base)) {
            if (ORG_SKIP.has(entry)) continue
            const childRel = `${rel}/${entry}`
            if (keep.has(childRel)) continue // mirrored (and pruned) by mirror()
            if ([...keep].some((k) => k.startsWith(`${childRel}/`))) {
                prune(join(base, entry), childRel)
            } else {
                rmSync(join(base, entry), { recursive: true, force: true })
            }
        }
    }
    for (const top of ['packages', 'tooling']) prune(join(orgDir, top), top)
    return keep
}

type Product = { name: string; dir: string; scripts: Record<string, string>; vendored: Set<string> }

function dirs(path: string): string[] {
    if (!existsSync(path)) return []
    return readdirSync(path).filter((n) => statSync(join(path, n)).isDirectory() && !n.startsWith('.'))
}

function discover(): Product[] {
    const found: Product[] = []
    const linked = new Set(linkedProducts())
    for (const category of dirs(PRODUCTS)) {
        for (const name of dirs(join(PRODUCTS, category))) {
            const dir = join(PRODUCTS, category, name)
            const manifest = join(dir, 'package.json')
            if (!existsSync(manifest)) continue
            const scripts = (JSON.parse(readFileSync(manifest, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {}
            const vendored = linked.has(name) ? syncOrg(dir) : new Set<string>()
            found.push({ name, dir, scripts, vendored })
        }
    }
    return found
}

/** `typecheck` <-> `type-check`: use whichever spelling the product defines. */
function resolveScript(product: Product, wanted: string): string | undefined {
    if (wanted === 'install' || product.scripts[wanted]) return wanted
    const alt = wanted === 'typecheck' ? 'type-check' : wanted === 'type-check' ? 'typecheck' : undefined
    return alt && product.scripts[alt] ? alt : undefined
}

async function run(product: Product, script: string, args: string[]): Promise<number> {
    console.log(`\n▶ ${product.name}: bun run ${script} ${args.join(' ')}`.trimEnd())
    // `install` is a package-manager command, not a script.
    // In the monorepo the org packages come from vendor/ copies; the committed lockfile is the registry-mode one,
    // so a dev install must not rewrite it (`--no-save`).
    const cmd =
        script === 'install'
            ? ['bun', 'install', ...(product.vendored.size > 0 && !args.includes('--save') ? ['--no-save'] : []), ...args.filter((a) => a !== '--save')]
            : ['bun', 'run', script, ...args]
    const proc = Bun.spawn(cmd, {
        cwd: product.dir,
        stdio: ['inherit', 'inherit', 'inherit'],
        env: process.env,
    })
    return await proc.exited
}

const [, , first, script, ...rest] = process.argv
const products = discover()

if (first === undefined) {
    console.log(products.length ? products.map((p) => `${p.name}\t${p.dir.replace(`${ROOT}/`, '')}`).join('\n') : 'no products mounted')
    process.exit(0)
}

if (first === '--all') {
    if (!script) {
        console.error('usage: bun run products <script> [args]')
        process.exit(2)
    }
    let failed = 0
    for (const product of products) {
        const resolved = resolveScript(product, script)
        if (!resolved) {
            console.log(`\n⏭ ${product.name}: no "${script}" script`)
            continue
        }
        if ((await run(product, resolved, rest)) !== 0) failed += 1
    }
    process.exit(failed ? 1 : 0)
}

const product = products.find((p) => p.name === first)
if (!product) {
    console.error(`unknown product "${first}". Mounted: ${products.map((p) => p.name).join(', ') || 'none'}`)
    process.exit(2)
}
if (!script) {
    console.log(Object.keys(product.scripts).join('\n'))
    process.exit(0)
}
if (script === 'link-sync') {
    const keep = syncOrg(product.dir)
    console.log(`${product.name}: ${keep.size} org package(s) mirrored into vendor/`)
    process.exit(0)
}
if (script === 'link-watch') {
    // Re-mirror whenever a local org package changes, so the product always sees the packages as they are on disk.
    const keep = syncOrg(product.dir)
    console.log(`${product.name}: watching ${keep.size} org package(s) (Ctrl+C to stop)`)
    let timer: ReturnType<typeof setTimeout> | undefined
    const resync = (why: string) => {
        clearTimeout(timer)
        timer = setTimeout(() => {
            const again = syncOrg(product.dir)
            console.log(`${new Date().toLocaleTimeString()} synced ${again.size} package(s) (${why})`)
        }, 300)
    }
    for (const rel of keep) {
        watch(join(ROOT, rel), { recursive: true }, (_event, file) => {
            const name = String(file ?? '')
            if (!name || name.split('/').some((part) => ORG_SKIP.has(part) || part === '.git')) return
            resync(`${rel}/${name}`)
        })
    }
    await new Promise(() => {})
}
if (script === 'plan-submodules') {
    // After the split, each vendored org package becomes a git submodule of its own repo (repo name = package dir name).
    const base = rest[0]
    if (!base) {
        console.error(`usage: bun run product ${first} plan-submodules <base-url>`)
        process.exit(2)
    }
    const roots = [...product.vendored].filter((rel) => ![...product.vendored].some((other) => other !== rel && rel.startsWith(`${other}/`)))
    console.log(`# in ${relative(ROOT, product.dir)}: remove "vendor/" from .gitignore, delete the synced copies, then:`)
    console.log('rm -rf vendor')
    for (const rel of roots.sort()) console.log(`git submodule add ${base}/${rel.split('/').pop()}.git vendor/${rel}`)
    process.exit(0)
}
const resolved = resolveScript(product, script)
if (!resolved) {
    console.error(`product "${first}" has no "${script}" script. Run: bun run product ${first}`)
    process.exit(2)
}
process.exit(await run(product, resolved, rest))
