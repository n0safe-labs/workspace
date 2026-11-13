#!/usr/bin/env bun
/**
 * ws pr: one change that spans several repositories (a package and the products that need it) as a set of linked PRs.
 *
 *   bun run ws pr start <branch> [repo...]       create/switch to <branch> in the named repos (default: every repo with uncommitted changes)
 *   bun run ws pr create [--title T] [--body B] [--commit MSG] [--draft] [--base BRANCH] [repo...]
 *                                                push the current branch of each repo and open a PR in each, each PR listing the others
 *   bun run ws pr status [branch]                state, checks and review of the PRs on a branch, packages first
 *
 * Repos are named by directory (`ui`, `deployer`) or `<org>/<repo>`. The PRs of one change share a branch name: that is
 * what ties them together, and the list of siblings is written into each PR body between ws-linked markers (re-running
 * `create` refreshes it). Nothing is merged by this command: merge the packages first, release them (`ws impact`), then the products.
 */
import { type Repo, currentBranch, defaultBranch, git, isDirty, live, pick, repos, run } from './lib/ws-shared'

const [sub, ...args] = process.argv.slice(2)
const flag = (name: string): string | undefined => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : undefined
}
const valueFlags = new Set(['--title', '--body', '--commit', '--base'])
const positional = args.filter((a, i) => !a.startsWith('--') && !valueFlags.has(args[i - 1] ?? ''))
const all = repos()
const order = (list: Repo[]) => [...list].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'package' ? -1 : 1))

const START = '<!-- ws-linked:start -->'
const END = '<!-- ws-linked:end -->'

function start(): void {
    const [branch, ...names] = positional
    if (!branch) {
        console.error('usage: ws pr start <branch> [repo...]')
        process.exit(2)
    }
    const targets = names.length ? pick(all, names) : all.filter((r) => isDirty(r.dir))
    if (targets.length === 0) {
        console.error('no repository named, and none has uncommitted changes')
        process.exit(1)
    }
    for (const r of order(targets)) {
        const exists = git(['rev-parse', '--verify', '-q', branch], r.dir).code === 0
        const res = git(exists ? ['switch', branch] : ['switch', '-c', branch], r.dir)
        console.log(`${res.code === 0 ? (exists ? '=' : '+') : '!'} ${r.name.padEnd(22)} ${res.code === 0 ? branch : res.out.trim()}`)
    }
    console.log('\ncommit in each repo, then: bun run ws pr create --title "..."')
}

type Pr = { repo: Repo; url: string; number: number; body: string }

function create(): void {
    const explicit = positional.length ? pick(all, positional) : undefined
    const base = flag('--base')
    const candidates = explicit ?? all.filter((r) => currentBranch(r.dir) !== (base ?? defaultBranch(r.dir)))
    if (candidates.length === 0) {
        console.error('no repository is on a feature branch (ws pr start <branch>)')
        process.exit(1)
    }
    const branches = new Set(candidates.map((r) => currentBranch(r.dir)))
    if (branches.size !== 1) {
        console.error(`the repositories are on different branches (${[...branches].join(', ')}); the PRs of one change share a branch name`)
        process.exit(1)
    }
    const branch = [...branches][0] as string
    const message = flag('--commit')
    for (const r of candidates) {
        const target = base ?? defaultBranch(r.dir)
        if (branch === target) {
            console.error(`${r.name} is on ${target}: start a branch first (ws pr start <branch> ${r.name})`)
            process.exit(1)
        }
        if (isDirty(r.dir)) {
            if (!message) {
                console.error(`${r.name} has uncommitted changes: commit them, or pass --commit "<message>" to commit everything`)
                process.exit(1)
            }
            git(['add', '-A'], r.dir)
            if (git(['commit', '-q', '-m', message], r.dir).code !== 0) process.exit(1)
        }
    }

    const title = flag('--title') ?? branch
    const body = flag('--body') ?? ''
    const prs: Pr[] = []
    for (const r of order(candidates)) {
        const target = base ?? defaultBranch(r.dir)
        console.log(`\n▶ ${r.name}`)
        if (live(['git', 'push', '-u', 'origin', 'HEAD'], r.dir) !== 0) process.exit(1)
        const existing = run(['gh', 'pr', 'view', branch, '--repo', r.slug, '--json', 'url,number,body'])
        if (existing.code === 0) {
            const j = JSON.parse(existing.out) as { url: string; number: number; body: string }
            prs.push({ repo: r, url: j.url, number: j.number, body: j.body })
            console.log(`  = PR already open: ${j.url}`)
            continue
        }
        const made = run(['gh', 'pr', 'create', '--repo', r.slug, '--head', branch, '--base', target, '--title', title, '--body', body || `Part of the change \`${branch}\`.`, ...(args.includes('--draft') ? ['--draft'] : [])])
        if (made.code !== 0) {
            console.error(`  gh pr create failed:\n${made.out}`)
            process.exit(1)
        }
        const url = made.out.trim().split('\n').pop() as string
        prs.push({ repo: r, url, number: Number(url.split('/').pop()), body: body || `Part of the change \`${branch}\`.` })
        console.log(`  + ${url}`)
    }

    // Cross-link: each PR lists the others (and itself is left out).
    if (prs.length > 1) {
        for (const pr of prs) {
            const siblings = prs.filter((o) => o !== pr).map((o) => `- ${o.repo.slug}#${o.number} (${o.repo.kind}): ${o.url}`)
            const block = `${START}\n### Linked PRs (same change, merge packages first)\n${siblings.join('\n')}\n${END}`
            const cleaned = pr.body.includes(START) ? pr.body.replace(new RegExp(`${START}[\\s\\S]*?${END}`), '').trimEnd() : pr.body.trimEnd()
            const edit = run(['gh', 'pr', 'edit', String(pr.number), '--repo', pr.repo.slug, '--body', `${cleaned}\n\n${block}\n`])
            console.log(`  ${edit.code === 0 ? 'linked' : 'could not update'} ${pr.repo.slug}#${pr.number}${edit.code === 0 ? '' : `: ${edit.out.trim()}`}`)
        }
    }
    console.log('\nnext: bun run ws pr status')
}

function status(): void {
    const wanted = positional[0]
    const targets = order(wanted ? all : all.filter((r) => currentBranch(r.dir) !== defaultBranch(r.dir)))
    if (targets.length === 0) {
        console.log('no repository is on a feature branch (pass a branch name to look it up everywhere)')
        return
    }
    for (const r of targets) {
        const branch = wanted ?? currentBranch(r.dir)
        const res = run(['gh', 'pr', 'list', '--repo', r.slug, '--head', branch, '--state', 'all', '--json', 'number,state,url,isDraft,reviewDecision,statusCheckRollup', '--limit', '1'])
        const pr = res.code === 0 ? (JSON.parse(res.out) as any[])[0] : undefined
        if (!pr) {
            console.log(`  -      ${r.name.padEnd(22)} no PR for ${branch}`)
            continue
        }
        const checks = (pr.statusCheckRollup ?? []) as { conclusion?: string; status?: string }[]
        const failing = checks.filter((c) => c.conclusion && !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c.conclusion)).length
        const running = checks.filter((c) => c.status && c.status !== 'COMPLETED').length
        const ci = checks.length === 0 ? 'no checks' : failing ? `${failing} failing` : running ? `${running} running` : 'green'
        console.log(`  ${pr.state.padEnd(6)} ${r.name.padEnd(22)} #${pr.number} ${pr.isDraft ? 'draft ' : ''}ci: ${ci}  review: ${pr.reviewDecision || 'none'}  ${pr.url}`)
    }
}

switch (sub) {
    case 'start': start(); break
    case 'create': create(); break
    case 'status': status(); break
    default:
        console.error('usage: ws pr <start|create|status> ...')
        process.exit(2)
}
