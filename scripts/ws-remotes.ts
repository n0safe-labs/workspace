#!/usr/bin/env bun
/**
 * ws remotes: how this checkout is linked to GitHub.
 *
 *   bun run ws remotes
 *
 * The workspace root must be linked to the org's workspace repository, every org package (a git submodule) to its own package
 * repository, and every product to its own product repository. Nothing should point at an account's old single repository. This
 * prints each link with its branch and state, and exits 1 when a repository is linked outside the org.
 */
import { ORG, ROOT, currentBranch, git, isDirty, repos } from './lib/ws-shared'

type Row = { kind: string; name: string; origin: string; branch: string; state: string }
const originOf = (dir: string) => git(['remote', 'get-url', 'origin'], dir).out.trim()
const slugFrom = (url: string) => url.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? url
const aheadOf = (dir: string) => {
    const r = git(['rev-list', '--count', '@{u}..HEAD'], dir)
    return r.code === 0 ? Number(r.out.trim()) : 0
}
const stateOf = (dir: string) => [isDirty(dir) ? 'uncommitted changes' : '', aheadOf(dir) ? `${aheadOf(dir)} unpushed` : ''].filter(Boolean).join(', ') || 'clean'

const rows: Row[] = [{ kind: 'workspace', name: '(root)', origin: originOf(ROOT), branch: currentBranch(ROOT), state: stateOf(ROOT) }]
for (const r of repos()) rows.push({ kind: r.kind, name: r.name, origin: originOf(r.dir), branch: currentBranch(r.dir), state: stateOf(r.dir) })

let outside = 0
console.log(`${'kind'.padEnd(10)} ${'name'.padEnd(34)} ${'linked to'.padEnd(42)} ${'branch'.padEnd(12)} state`)
for (const row of rows.sort((a, b) => (a.kind === 'workspace' ? -1 : b.kind === 'workspace' ? 1 : a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)))) {
    const slug = slugFrom(row.origin)
    const inOrg = slug.toLowerCase().startsWith(`${ORG}/`.toLowerCase())
    if (!inOrg) outside += 1
    console.log(`${row.kind.padEnd(10)} ${row.name.padEnd(34)} ${(slug + (inOrg ? '' : '   <- NOT in ' + ORG)).padEnd(42)} ${row.branch.padEnd(12)} ${row.state}`)
}
const root = rows.find((r) => r.kind === 'workspace')!
const rootOk = slugFrom(root.origin).toLowerCase() === `${ORG}/workspace`.toLowerCase()
console.log(`\nroot is ${rootOk ? 'linked to the org workspace repository' : `NOT the org workspace repository (expected ${ORG}/workspace)`}; ${outside === 0 ? 'every link is inside the org' : `${outside} link(s) point outside the org`}`)
process.exit(outside === 0 && rootOk ? 0 : 1)
