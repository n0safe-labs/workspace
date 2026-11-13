#!/usr/bin/env bun
/**
 * ws impact: what has to be released because of the changes in this workspace, and what each product must then do.
 *
 *   bun run ws impact [product...]      packages that differ from the registry, a release order, and the follow-up per product
 *
 * A package "needs a release" when its version is not on the registry yet, or when the files it ships differ from the release
 * tag of its current version (`<package>@<version>`, created by `ws publish` or `ws tag --baseline`). A tag, not a date, is the
 * reference: it survives rewritten history and says exactly what was released. A published version without a tag is shown as
 * `?` (run `ws tag --baseline` once). It also flags uncommitted and unpushed work, because a release is built from what is
 * pushed. Read-only: it changes nothing and publishes nothing.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type OrgPackage, SCOPE, releaseTag, declaredOrgRanges, ghToken, git, isDirty, linkedProducts, orgPackages, rel, repos } from './lib/ws-shared'

const token = ghToken()
if (!token) {
    console.error('no gh token: run `gh auth login` (the registry needs read:packages)')
    process.exit(1)
}
const wantedProducts = process.argv.slice(2).filter((a) => !a.startsWith('--'))

type Meta = { versions?: Record<string, unknown>; time?: Record<string, string> }
async function registry(name: string): Promise<Meta | undefined> {
    const res = await fetch(`https://npm.pkg.github.com/${name.replace('/', '%2f')}`, { headers: { Authorization: `Bearer ${token}` } })
    return res.ok ? ((await res.json()) as Meta) : undefined
}

const bumpPatch = (v: string) => v.replace(/^(\d+\.\d+\.)(\d+)(.*)$/, (_m, a, b, c) => `${a}${Number(b) + 1}${c}`)

type State = 'ok' | 'unpublished' | 'changed' | 'unknown'
type Row = { pkg: OrgPackage; state: State; target: string; why: string; dirty: boolean; unpushed: number }

const all = repos()
const packages = orgPackages(all)
const rows: Row[] = []
for (const pkg of packages) {
    const meta = await registry(pkg.name)
    const published = Object.keys(meta?.versions ?? {})
    // What the tarball ships: the manifest's `files` (or everything except repo plumbing when it names no tracked path, e.g.
    // only `dist`). CI workflows, READMEs and a version bump alone are not a change to release.
    const files = (JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8')) as { files?: string[] }).files
    const plumbing = ['.', ':(exclude).github', ':(exclude).gitignore', ':(exclude).npmrc', ':(exclude)README.md', ':(exclude)__tests__']
    const listed = (files ?? []).map((f) => (f.startsWith('!') ? `:(exclude)${f.slice(1)}` : f.replace(/^\.\//, '')))
    const tracked = listed.filter((f) => !f.startsWith(':')).some((f) => git(['ls-files', '--', f], pkg.dir).out.trim() !== '')
    const shipped = listed.length && tracked ? listed : plumbing
    const dirty = git(['status', '--porcelain', '--', '.'], pkg.dir).out.trim() !== ''
    const ahead = git(['rev-list', '--count', '@{u}..HEAD'], pkg.repo.dir)
    const unpushed = ahead.code === 0 ? Number(ahead.out.trim()) : 0

    let state: State = 'ok'
    let target = pkg.version
    let why = `v${pkg.version} is published and its files match the release tag`
    const tag = releaseTag(pkg)
    const hasTag = git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`], pkg.repo.dir).code === 0
    if (!meta) {
        state = 'unknown'
        why = 'registry gave no answer (not published yet, or the token cannot read it)'
    } else if (!published.includes(pkg.version)) {
        state = 'unpublished'
        why = `v${pkg.version} is not on the registry yet (latest there: ${published.at(-1) ?? 'none'})`
    } else if (!hasTag) {
        state = 'unknown'
        why = `no release tag ${tag}: run \`ws tag --baseline\` once to record that the current files are what was published`
    } else {
        const touched = git(['diff', '--name-only', tag, 'HEAD', '--', ...shipped, ':(exclude)package.json'], pkg.dir)
            .out.split('\n')
            .filter(Boolean)
        if (touched.length > 0) {
            state = 'changed'
            target = bumpPatch(pkg.version)
            why = `changed since ${tag}: ${touched.slice(0, 3).join(', ')}${touched.length > 3 ? ` +${touched.length - 3} more` : ''}`
        }
    }
    rows.push({ pkg, state, target, why, dirty, unpushed })
}

console.log('PACKAGES')
for (const r of rows.sort((a, b) => a.pkg.name.localeCompare(b.pkg.name))) {
    const flag = r.state === 'ok' ? '  ok     ' : r.state === 'unknown' ? '  ?      ' : '  RELEASE'
    const notes = [r.dirty ? 'UNCOMMITTED changes' : '', r.unpushed ? `${r.unpushed} unpushed commit(s)` : ''].filter(Boolean).join(', ')
    console.log(`${flag} ${r.pkg.name.padEnd(46)} ${r.pkg.version.padEnd(8)} ${r.state === 'ok' ? '' : r.why}${notes ? `  [${notes}]` : ''}`)
}

// Release order: dependencies first, among the packages that need a release.
const need = rows.filter((r) => r.state === 'changed' || r.state === 'unpublished')
const ordered: Row[] = []
const seen = new Set<string>()
const visit = (r: Row) => {
    if (seen.has(r.pkg.name)) return
    seen.add(r.pkg.name)
    for (const dep of r.pkg.deps) {
        const d = need.find((x) => x.pkg.name === dep)
        if (d) visit(d)
    }
    ordered.push(r)
}
for (const r of need) visit(r)

console.log('\nRELEASE PLAN')
if (ordered.length === 0) console.log('  nothing to release')
ordered.forEach((r, i) => {
    const step = r.state === 'changed' ? `bump ${r.pkg.version} -> ${r.target} in ${rel(r.pkg.dir)}/package.json, commit, push` : 'push, then publish as is'
    const blocked = r.dirty || r.unpushed ? '  (commit and push the pending work first)' : ''
    console.log(`  ${i + 1}. ${r.pkg.name}: ${step}${blocked}`)
})
if (ordered.length) console.log('  then: bun run ws publish --execute        (publishes only versions the registry does not have)')

console.log('\nPRODUCTS')
const linked = new Set(linkedProducts())
const products = all.filter((r) => r.kind === 'product' && (wantedProducts.length === 0 || wantedProducts.includes(r.name)))
if (products.length === 0) console.log('  no products checked out')
for (const p of products) {
    const ranges = declaredOrgRanges(p.dir)
    const own = [isDirty(p.dir) ? 'uncommitted changes' : '', Number(git(['rev-list', '--count', '@{u}..HEAD'], p.dir).out.trim()) > 0 ? 'unpushed commits' : ''].filter(Boolean)
    console.log(`  ${p.name}${linked.has(p.name) ? '  [uses LOCAL packages: it already sees the changes below]' : '  [uses PUBLISHED packages]'}${own.length ? `  (own work: ${own.join(', ')})` : ''}`)
    const affected = ordered.filter((r) => ranges.has(r.pkg.name))
    if (affected.length === 0) console.log('    not affected by the pending releases')
    for (const r of affected) {
        const declared = [...(ranges.get(r.pkg.name) as Set<string>)]
        const fits = declared.every((range) => Bun.semver.satisfies(r.target, range))
        console.log(
            fits
                ? `    ${r.pkg.name} ${r.target}: already allowed by ${declared.join(' / ')} -> relock only (bun update ${r.pkg.name}, commit bun.lock)`
                : `    ${r.pkg.name} ${r.target}: NOT allowed by ${declared.join(' / ')} -> bump the range to ^${r.target} in the manifests, then relock`
        )
    }
    // Packages that depend on a released one do not need a change unless their own range excludes it; the registry resolves them.
    const indirect = ordered.filter((r) => !ranges.has(r.pkg.name) && [...ranges.keys()].some((n) => packages.find((q) => q.name === n)?.deps.includes(r.pkg.name)))
    if (indirect.length) console.log(`    indirect (through packages it uses, picked up on relock): ${indirect.map((r) => r.pkg.name.replace(`${SCOPE}/`, '')).join(', ')}`)
}
