#!/usr/bin/env bun
/**
 * Apply the GitHub org name to this checkout: renames the package scope everywhere, and points every
 * publishable org package at GitHub Packages. GitHub Packages requires the scope to equal the org name.
 *
 *   bun scripts/set-org.ts <org>            dry run: report what would change
 *   bun scripts/set-org.ts <org> --apply    rewrite files
 *
 * Reads/writes org.config.json. Lockfiles are not rewritten: regenerate them with `bun install` in the org
 * root and in every product afterwards.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const [org, ...flags] = process.argv.slice(2)
const apply = flags.includes('--apply')
if (!org || !/^[a-z0-9][a-z0-9-]*$/i.test(org)) {
    console.error('usage: bun scripts/set-org.ts <org-name> [--apply]')
    process.exit(2)
}

const configPath = join(ROOT, 'org.config.json')
const config = JSON.parse(readFileSync(configPath, 'utf8')) as { org: string; scope: string; registry: string; workspaceRepo: string }
const from = config.scope
const to = `@${org.toLowerCase()}`

const git = (args: string[]) => {
    const p = Bun.spawnSync(['git', ...args], { cwd: ROOT })
    return p.stdout.toString().split('\0').filter(Boolean)
}
const files = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
const SKIP_PREFIX = ['graphify-out/', 'tmp/', '.tmp/', 'node_modules/']
const SKIP_EXT = /\.(png|jpe?g|gif|ico|svg|woff2?|ttf|zip|gz|pdf|lock|lockb)$/i
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// every use of the scope prefix, including bare prefixes such as startsWith('@scope/') and globs like '@scope/**'
const pattern = new RegExp(`${escape(from)}/`, 'g')

let changed = 0
let replaced = 0
for (const file of files) {
    if (SKIP_PREFIX.some((p) => file.startsWith(p)) || SKIP_EXT.test(file) || file.includes('/node_modules/')) continue
    const abs = join(ROOT, file)
    if (!existsSync(abs) || statSync(abs).size > 2_000_000) continue
    let text: string
    try {
        text = readFileSync(abs, 'utf8')
    } catch {
        continue
    }
    const next = text.replace(pattern, () => {
        replaced += 1
        return `${to}/`
    })
    if (next !== text) {
        changed += 1
        if (apply) writeFileSync(abs, next)
    }
}

// Publish metadata for the org packages (packages/**, tooling/**).
let manifests = 0
const registry = config.registry
// a nested package (e.g. tooling/eslint/plugins/progress) belongs to the repository of its top-level package
const nestedTop = (sub: string) => relative(ROOT, sub).split('/').slice(0, 2).join('/')
const nestedRepo = (sub: string) =>
    String((JSON.parse(readFileSync(join(ROOT, nestedTop(sub), 'package.json'), 'utf8')) as { name: string }).name).split('/').pop()
function visit(dir: string, depth: number) {
    if (depth > 6 || !existsSync(dir)) return
    for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === 'dist') continue
        const sub = join(dir, name)
        if (!statSync(sub).isDirectory()) continue
        const manifest = join(sub, 'package.json')
        if (existsSync(manifest)) {
            const raw = readFileSync(manifest, 'utf8')
            const pkg = JSON.parse(raw) as Record<string, unknown>
            if (!pkg.private) {
                pkg.publishConfig = { registry, access: 'restricted' }
                // one repository per top-level package (named after the package); a nested package lives inside its parent's repo
                const top = relative(ROOT, sub).split('/').length <= 2
                const repoName = String(pkg.name).split('/').pop()
                pkg.repository = top
                    ? { type: 'git', url: `git+https://github.com/${org}/${repoName}.git` }
                    : { type: 'git', url: `git+https://github.com/${org}/${nestedRepo(sub)}.git`, directory: relative(join(ROOT, nestedTop(sub)), sub) }
                manifests += 1
                if (apply) writeFileSync(manifest, JSON.stringify(pkg, null, raw.includes('\n    "') ? 4 : 2) + '\n')
            }
        }
        visit(sub, depth + 1)
    }
}
visit(join(ROOT, 'packages'), 0)
visit(join(ROOT, 'tooling'), 0)

// Products read the org packages from GitHub Packages: scope -> registry, token from the environment.
const npmrcLines = [`${to}:registry=${registry}`, `//${new URL(registry).host}/:_authToken=\${NODE_AUTH_TOKEN?}`]
let npmrcs = 0
const productsDir = join(ROOT, 'products')
if (existsSync(productsDir)) {
    for (const category of readdirSync(productsDir)) {
        const catDir = join(productsDir, category)
        if (!statSync(catDir).isDirectory()) continue
        for (const product of readdirSync(catDir)) {
            const dir = join(catDir, product)
            if (!existsSync(join(dir, 'package.json'))) continue
            const npmrc = join(dir, '.npmrc')
            let text = existsSync(npmrc) ? readFileSync(npmrc, 'utf8') : ''
            text = text.split('\n').filter((l) => !/registry=https:\/\/npm\.pkg\.github\.com|npm\.pkg\.github\.com\/:_authToken/.test(l)).join('\n').trimEnd()
            text = `${text}\n\n# org packages come from GitHub Packages (set NODE_AUTH_TOKEN to a token with read:packages)\n${npmrcLines.join('\n')}\n`
            npmrcs += 1
            if (apply) writeFileSync(npmrc, text.replace(/^\n+/, ''))
        }
    }
}

if (apply) writeFileSync(configPath, JSON.stringify({ ...config, org: org.toLowerCase(), scope: to }, null, 4) + '\n')
console.log(`${apply ? 'applied' : 'dry run'}: scope ${from} -> ${to}`)
console.log(`  ${replaced} references in ${changed} files, ${manifests} publishable manifests, ${npmrcs} product .npmrc files`)
if (!apply) console.log('re-run with --apply, then `bun install` in the org root and in each product (lockfiles are not rewritten)')
