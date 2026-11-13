#!/usr/bin/env bun
/**
 * ws link: opt a product in or out of using the org packages from THIS workspace instead of the published ones.
 *
 *   bun run ws link status                    which products use local packages, and which packages they mirror
 *   bun run ws link on <product...|--all>     use the local packages: mirror them into <product>/vendor and install
 *   bun run ws link off <product...|--all>    back to the published versions: drop vendor/ and install from the registry
 *   bun run ws link watch <product>           keep the mirror in step while you edit a package (Ctrl+C to stop)
 *   bun run ws link sync [product...]         refresh the mirror once (all linked products when none are named)
 *
 * How it works: the packages are mirrored (not symlinked) into `<product>/vendor/...` because Turborepo refuses workspaces
 * outside its root and follows symlinks. The product's lockfile stays the registry one (`--no-save` installs), so linking
 * never produces a lockfile change to commit. Unlinked products are exactly what CI and other contributors get.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ghToken, linkedProducts, live, rel, repos, setLinkedProducts } from './lib/ws-shared'

const [sub, ...rest] = process.argv.slice(2)
const flags = new Set(rest.filter((a) => a.startsWith('--')))
const named = rest.filter((a) => !a.startsWith('--'))

const products = repos().filter((r) => r.kind === 'product')
function chosen(): typeof products {
    if (flags.has('--all')) return products
    if (named.length === 0) {
        console.error('name a product, or pass --all')
        process.exit(2)
    }
    return named.map((n) => {
        const hit = products.find((p) => p.name === n)
        if (!hit) {
            console.error(`"${n}" is not checked out here. Checked out: ${products.map((p) => p.name).join(', ') || 'none'}`)
            process.exit(2)
        }
        return hit
    })
}

const mirrored = (dir: string): string[] => {
    const out: string[] = []
    for (const top of ['packages', 'tooling']) {
        const base = join(dir, 'vendor', top)
        if (!existsSync(base)) continue
        for (const name of readdirSync(base)) out.push(`${top}/${name}`)
    }
    return out
}

switch (sub) {
    case 'status': {
        const linked = new Set(linkedProducts())
        if (products.length === 0) console.log('no products checked out')
        for (const p of products) {
            if (linked.has(p.name)) {
                const m = mirrored(p.dir)
                console.log(`LOCAL      ${p.name.padEnd(16)} ${m.length} package(s) mirrored from this workspace${m.length ? `: ${m.join(', ')}` : ' (run: ws link sync)'}`)
            } else {
                console.log(`PUBLISHED  ${p.name.padEnd(16)} org packages come from the registry${existsSync(join(p.dir, 'vendor')) ? '  (stale vendor/ present: ws link off)' : ''}`)
            }
        }
        break
    }
    case 'on': {
        const picked = chosen()
        setLinkedProducts([...linkedProducts(), ...picked.map((p) => p.name)])
        for (const p of picked) {
            console.log(`\n▶ ${p.name}: using the local org packages`)
            if (live(['bun', 'scripts/product.ts', p.name, 'install']) !== 0) process.exit(1)
        }
        console.log('\nlinked. Edit a package, then re-sync with `ws link sync` (or keep `ws link watch <product>` running).')
        break
    }
    case 'off': {
        const picked = chosen()
        setLinkedProducts(linkedProducts().filter((n) => !picked.some((p) => p.name === n)))
        const token = ghToken()
        if (!token) console.log('WARN no gh token: the registry install below may fail (gh auth login; ws env)')
        for (const p of picked) {
            console.log(`\n▶ ${p.name}: back to the published packages`)
            rmSync(join(p.dir, 'vendor'), { recursive: true, force: true })
            const frozen = existsSync(join(p.dir, 'bun.lock')) ? ['--frozen-lockfile'] : []
            if (live(['bun', 'install', ...frozen], p.dir, { NODE_AUTH_TOKEN: token }) !== 0) {
                console.error(`install failed in ${rel(p.dir)}; if the lockfile is out of date, run it without --frozen-lockfile there`)
                process.exit(1)
            }
        }
        break
    }
    case 'sync': {
        const wanted = named.length || flags.has('--all') ? chosen().map((p) => p.name) : linkedProducts()
        if (wanted.length === 0) console.log('nothing is linked (ws link on <product>)')
        for (const name of wanted) if (live(['bun', 'scripts/product.ts', name, 'link-sync']) !== 0) process.exit(1)
        break
    }
    case 'watch': {
        const [p] = chosen()
        if (!linkedProducts().includes(p!.name)) {
            console.error(`${p!.name} is not linked: run \`ws link on ${p!.name}\` first`)
            process.exit(2)
        }
        process.exit(live(['bun', 'scripts/product.ts', p!.name, 'link-watch']))
    }
    default:
        console.error('usage: ws link <status|on|off|sync|watch> [product...] [--all]')
        process.exit(2)
}
