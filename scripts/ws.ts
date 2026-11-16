#!/usr/bin/env bun
/**
 * ws: the workspace CLI. The org lives in this repository (packages/*, tooling/*); products are separate repositories
 * cloned under products/<category>/<name>. The product listing lives in the org's `catalog` repository.
 *
 *   bun run ws init [--products a,b] [--no-install]   check tools + GitHub login, fetch the catalog, install
 *   bun run ws doctor                                  what is missing, without changing anything
 *   bun run ws products list [--installed]             the catalog, marking what is checked out
 *   bun run ws products add <name...> [--no-install] [--local]   clone from the catalog into products/<category>/<name> and install (--local: with the workspace's own org packages)
 *   bun run ws products remove <name...> [--force] [--yes]   delete a checkout (refuses on unpushed work unless --force)
 *   bun run ws products update [name...]               fast-forward the checkouts
 *   bun run ws link <status|on|off|sync|watch> [product]   use the LOCAL org packages in a product (opt in/out), see scripts/ws-link.ts
 *   bun run ws impact [product...]                     what must be released because of local changes, and what each product must do after
 *   bun run ws code                                    write workspace.code-workspace: this repo + every installed product
 *   bun run ws status                                  every org repository: default branch, last CI run
 *   bun run ws env                                     how to export NODE_AUTH_TOKEN for GitHub Packages
 *   bun run ws secrets packages-token                  set PACKAGES_TOKEN as a secret on every org repository (from $PACKAGES_TOKEN or a hidden prompt)
 *   bun run ws secrets turbo [--org] [--force]         validate against Vercel, then set TURBO_TOKEN + TURBO_TEAM (--org: one org-level secret, paid plans only)
 *   bun run ws secrets check [--validate]              which secrets each repository has (names + dates) and, optionally, whether a token/team pair works
 *   bun run ws cache <setup|status|env>                Turborepo Remote Cache on this machine, see scripts/ws-cache.ts
 *   bun run ws publish [--execute] [--skip-build]      publish the org packages (dry run by default)
 *
 * Tokens are never printed or written to disk: `gh auth token` is read at the moment it is needed.
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const config = JSON.parse(readFileSync(join(ROOT, 'org.config.json'), 'utf8')) as { org: string; workspaceRepo?: string; catalogRepo?: string }
const ORG = config.org
if (!ORG) {
    console.error('org.config.json has no "org": run `bun scripts/set-org.ts <org> --apply` first')
    process.exit(2)
}
const CATALOG_REPO = config.catalogRepo ?? 'catalog'
const CACHE = join(ROOT, '.ws', 'catalog')

type Entry = { name: string; category: string; repo: string; branch: string; description: string; status?: string }

// ---- helpers ------------------------------------------------------------------------------------------------------
type Result = { code: number; out: string }
function run(cmd: string[], opts: { cwd?: string; input?: string; env?: Record<string, string> } = {}): Result {
    const p = Bun.spawnSync(cmd, {
        cwd: opts.cwd ?? ROOT,
        stdin: opts.input !== undefined ? new TextEncoder().encode(opts.input) : undefined,
        env: { ...process.env, ...(opts.env ?? {}) },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    return { code: p.exitCode ?? 1, out: p.stdout.toString() + p.stderr.toString() }
}
function live(cmd: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): number {
    const p = Bun.spawnSync(cmd, { cwd: opts.cwd ?? ROOT, env: { ...process.env, ...(opts.env ?? {}) }, stdio: ['inherit', 'inherit', 'inherit'] })
    return p.exitCode ?? 1
}
const has = (tool: string) => run(['bash', '-c', `command -v ${tool}`]).code === 0
const ok = (msg: string) => console.log(`  ok    ${msg}`)
const warn = (msg: string) => console.log(`  WARN  ${msg}`)
const bad = (msg: string) => console.log(`  FAIL  ${msg}`)
const git = (args: string[], cwd = ROOT) => run(['git', ...args], { cwd })

/** The remote style of this checkout decides how other org repositories are cloned (SSH alias or HTTPS). */
function repoUrl(ownerRepo: string): string {
    const origin = git(['remote', 'get-url', 'origin']).out.trim()
    const ssh = origin.match(/^git@([^:]+):/)
    return ssh ? `git@${ssh[1]}:${ownerRepo}.git` : `https://github.com/${ownerRepo}.git`
}
function ghScopes(): string[] {
    const r = run(['gh', 'auth', 'status'])
    const line = r.out.split('\n').find((l) => /Token scopes:/i.test(l)) ?? ''
    return [...line.matchAll(/'([^']+)'/g)].map((m) => m[1] as string)
}

// ---- catalog --------------------------------------------------------------------------------------------------------
function syncCatalog(): void {
    const url = repoUrl(`${ORG}/${CATALOG_REPO}`)
    if (existsSync(join(CACHE, '.git'))) {
        const r = git(['pull', '--ff-only', '-q'], CACHE)
        if (r.code !== 0) warn(`could not update the catalog cache: ${r.out.trim()}`)
    } else {
        const r = run(['git', 'clone', '-q', url, CACHE])
        if (r.code !== 0) {
            console.error(`cannot clone ${url}:\n${r.out}`)
            process.exit(1)
        }
    }
}
function catalog(): Entry[] {
    syncCatalog()
    const dir = join(CACHE, 'products')
    return readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Entry)
        .filter((e) => e.status !== 'archived')
}
const productDir = (e: Entry) => join(ROOT, 'products', e.category, e.name)
const installed = (e: Entry) => existsSync(join(productDir(e), 'package.json'))

// ---- commands ---------------------------------------------------------------------------------------------------------
function doctor(): boolean {
    console.log('tools')
    let good = true
    for (const tool of ['git', 'bun', 'gh']) {
        if (has(tool)) ok(tool)
        else {
            bad(`${tool} is not installed`)
            good = false
        }
    }
    console.log('GitHub')
    if (!has('gh') || run(['gh', 'auth', 'status']).code !== 0) {
        bad('gh is not logged in: run `gh auth login`')
        return false
    }
    ok('gh is logged in')
    const scopes = ghScopes()
    // A broader scope includes the narrower ones: admin:org > write:org > read:org, write:packages > read:packages.
    const implied: Record<string, string[]> = { 'read:org': ['write:org', 'admin:org'], 'read:packages': ['write:packages'] }
    const hasScope = (need: string) => scopes.includes(need) || (implied[need] ?? []).some((s) => scopes.includes(s))
    for (const need of ['repo', 'read:org']) hasScope(need) ? ok(`scope ${need}`) : (bad(`missing scope ${need}: gh auth refresh -s ${need}`), (good = false))
    hasScope('read:packages')
        ? ok('scope read:packages/write:packages')
        : warn('no packages scope: `gh auth refresh -h github.com -s read:packages` (and write:packages to publish)')
    const member = run(['gh', 'api', `user/memberships/orgs/${ORG}`, '--jq', '.role'])
    member.code === 0 ? ok(`member of ${ORG} (${member.out.trim()})`) : (bad(`not a member of ${ORG}`), (good = false))
    console.log('workspace')
    const missing = ['packages', 'tooling'].filter((d) => !existsSync(join(ROOT, d)))
    missing.length ? (bad(`missing ${missing.join(', ')}: is this the org checkout?`), (good = false)) : ok('org packages in place')
    existsSync(join(ROOT, 'node_modules')) ? ok('dependencies installed') : warn('run `bun install`')
    return good
}

function init(args: string[]): void {
    console.log(`workspace init for ${ORG}\n`)
    if (!doctor() && !args.includes('--force')) {
        // keep going when only soft problems are left; hard ones (tools/login) stop here
        if (!has('git') || !has('gh') || run(['gh', 'auth', 'status']).code !== 0) process.exit(1)
    }
    // Products are cloned over the same transport as this checkout: SSH alias when it was cloned that way.
    const origin = git(['remote', 'get-url', 'origin']).out.trim()
    const ssh = origin.match(/^git@([^:]+):/)
    if (ssh) {
        git(['config', '--local', `url.git@${ssh[1]}:${ORG}/.insteadOf`, `https://github.com/${ORG}/`])
        ok(`git: https://github.com/${ORG}/ is fetched via ${ssh[1]} in this checkout`)
    }
    console.log('\ncatalog')
    const entries = catalog()
    ok(`${entries.length} product(s) listed`)
    const wanted = (args[args.indexOf('--products') + 1] ?? '').split(',').filter(Boolean)
    if (args.includes('--products')) productsAdd(wanted, args.includes('--no-install'))
    if (!args.includes('--no-install')) {
        console.log('\nbun install')
        if (live(['bun', 'install']) !== 0) process.exit(1)
    }
    console.log('\nnext')
    console.log('  bun run ws products list            see the catalog')
    console.log('  bun run ws products add <name>      check a product out')
    console.log('  export NODE_AUTH_TOKEN="$(gh auth token)"   (to install published org packages)')
}

function productsList(onlyInstalled: boolean): void {
    for (const e of catalog()) {
        if (onlyInstalled && !installed(e)) continue
        console.log(`${installed(e) ? '*' : ' '} ${e.name.padEnd(18)} ${e.category.padEnd(12)} ${e.repo}@${e.branch}  ${e.description}`)
    }
}

function productsAdd(names: string[], noInstall: boolean, local = false): void {
    if (names.length === 0) {
        console.error('usage: ws products add <name...>')
        process.exit(2)
    }
    const entries = catalog()
    for (const name of names) {
        const e = entries.find((x) => x.name === name)
        if (!e) {
            console.error(`"${name}" is not in the catalog (bun run ws products list)`)
            process.exit(1)
        }
        if (installed(e)) {
            console.log(`= ${name} already checked out at products/${e.category}/${e.name}`)
            continue
        }
        const dir = productDir(e)
        console.log(`+ cloning ${e.repo}@${e.branch} into products/${e.category}/${e.name}`)
        if (live(['git', 'clone', '--branch', e.branch, repoUrl(e.repo), dir]) !== 0) process.exit(1)
        if (noInstall) continue
        // --local: opt the product into the workspace's own org packages (this also installs it).
        const cmd = local ? ['bun', 'scripts/ws-link.ts', 'on', e.name] : ['bun', 'scripts/product.ts', e.name, 'install']
        if (live(cmd) !== 0) process.exit(1)
    }
}

function productsRemove(names: string[], force: boolean, yes: boolean): void {
    if (names.length === 0) {
        console.error('usage: ws products remove <name...> [--force] [--yes]')
        process.exit(2)
    }
    const entries = catalog()
    for (const name of names) {
        const e = entries.find((x) => x.name === name)
        if (!e || !installed(e)) {
            console.log(`= ${name} is not checked out`)
            continue
        }
        const dir = productDir(e)
        const dirty = git(['status', '--porcelain'], dir).out.trim()
        const unpushed = git(['log', '--oneline', '@{upstream}..HEAD'], dir)
        const ahead = unpushed.code === 0 ? unpushed.out.trim() : '(no upstream branch)'
        if ((dirty || ahead) && !force) {
            console.error(`refusing to remove ${name}: it has ${dirty ? 'uncommitted changes' : ''}${dirty && ahead ? ' and ' : ''}${ahead ? `unpushed work: ${ahead.split('\n')[0]}` : ''}. Push or stash it, or pass --force.`)
            process.exit(1)
        }
        if (!yes) {
            const answer = run(['bash', '-c', `read -r -p "delete ${dir}? [y/N] " a </dev/tty; printf %s "$a"`]).out.trim().toLowerCase()
            if (answer !== 'y') {
                console.log(`kept ${name}`)
                continue
            }
        }
        rmSync(dir, { recursive: true, force: true })
        const parent = join(ROOT, 'products', e.category)
        if (existsSync(parent) && readdirSync(parent).length === 0) rmSync(parent, { recursive: true, force: true })
        console.log(`- removed products/${e.category}/${e.name} (the repository on GitHub is untouched)`)
    }
}

function productsUpdate(names: string[]): void {
    for (const e of catalog().filter((x) => installed(x) && (names.length === 0 || names.includes(x.name)))) {
        console.log(`~ ${e.name}`)
        live(['git', 'pull', '--ff-only'], { cwd: productDir(e) })
    }
}

function status(): void {
    const repos = JSON.parse(
        run(['gh', 'repo', 'list', ORG, '--limit', '100', '--json', 'name,visibility,defaultBranchRef,pushedAt,isArchived']).out || '[]',
    ).filter((r: { isArchived: boolean }) => !r.isArchived) as {
        name: string
        visibility: string
        defaultBranchRef: { name: string } | null
        pushedAt: string
    }[]
    if (repos.length === 0) {
        console.error('no repositories found (is gh logged in?)')
        process.exit(1)
    }
    console.log(`${'repository'.padEnd(40)} ${'branch'.padEnd(12)} ${'last CI run'}`)
    for (const r of repos.sort((a, b) => a.name.localeCompare(b.name))) {
        // the default branch's latest run, so a Dependabot or feature-branch run does not hide it
        const branchArgs = r.defaultBranchRef ? ['--branch', r.defaultBranchRef.name] : []
        const runs = JSON.parse(run(['gh', 'run', 'list', '--repo', `${ORG}/${r.name}`, ...branchArgs, '--limit', '1', '--json', 'conclusion,status,workflowName,headBranch']).out || '[]') as {
            conclusion: string
            status: string
            workflowName: string
            headBranch: string
        }[]
        const last = runs[0] ? `${runs[0].workflowName}: ${runs[0].conclusion || runs[0].status} (${runs[0].headBranch})` : '-'
        console.log(`${r.name.padEnd(40)} ${(r.defaultBranchRef?.name ?? '-').padEnd(12)} ${last}`)
    }
}

/** Ask for a secret value without echoing it: it goes straight into `gh secret set`, never to the screen or to disk. */
function promptSecret(label: string): string {
    const r = Bun.spawnSync(['bash', '-c', `read -rs -p "${label}: " t </dev/tty; echo >&2; printf %s "$t"`], { stdin: 'inherit', stdout: 'pipe', stderr: 'inherit' })
    return r.stdout.toString().trim()
}

/** The org's GitHub plan (`free`, `team`, `enterprise`...). Org-level secrets only reach PRIVATE repositories on a paid plan. */
function orgPlan(): string {
    const r = run(['gh', 'api', `orgs/${ORG}`, '--jq', '.plan.name'])
    return r.code === 0 ? r.out.trim().toLowerCase() : ''
}

/** Set secrets for the org. Default: as REPOSITORY secrets on every org repository, because on the GitHub Free plan an
 *  org-level secret is not delivered to private repositories (CI would silently run without it). With `orgWide` (a paid
 *  plan) it is set ONCE at the org level for all repositories, which is simpler to rotate. */
function setSecrets(secrets: Record<string, string>, orgWide = false): void {
    if (orgWide) {
        const plan = orgPlan()
        if (!plan || plan === 'free') {
            console.error(`the org plan is "${plan || 'unknown (needs read:org / admin:org on the gh token)'}": org-level secrets would NOT reach private repositories. Use repository secrets (omit --org), or upgrade the org.`)
            process.exit(1)
        }
        let failed = 0
        for (const [name, value] of Object.entries(secrets)) {
            const set = run(['gh', 'secret', 'set', name, '--org', ORG, '--visibility', 'all'], { input: value })
            if (set.code === 0) console.log(`  ${name} set at the org level (all repositories)`)
            else {
                failed += 1
                console.error(`  FAILED ${name}: ${set.out.replace(value, '***').trim()}  (the gh token needs: gh auth refresh -h github.com -s admin:org)`)
            }
        }
        if (failed > 0) process.exit(1)
        console.log('note: repository secrets of the same name take precedence over org secrets; remove them with `gh secret delete NAME --repo ' + ORG + '/<repo>` if you switch')
        return
    }
    const repos = run(['gh', 'repo', 'list', ORG, '--limit', '200', '--json', 'name,isArchived', '--jq', '.[] | select(.isArchived | not) | .name']).out.split('\n').filter(Boolean)
    if (repos.length === 0) {
        console.error('no repositories found')
        process.exit(1)
    }
    let failed = 0
    for (const [name, value] of Object.entries(secrets)) {
        for (const repo of repos) {
            const set = run(['gh', 'secret', 'set', name, '--repo', `${ORG}/${repo}`], { input: value })
            if (set.code === 0) console.log(`  ${name} set on ${repo}`)
            else {
                failed += 1
                console.error(`  FAILED ${name} on ${repo}: ${set.out.replace(value, '***').trim()}`)
            }
        }
    }
    console.log(`${Object.keys(secrets).join(' + ')} set on ${repos.length} repositories of ${ORG} (${failed} failure(s))`)
    if (failed > 0) process.exit(1)
}

function secretsPackagesToken(orgWide = false): void {
    const token = process.env.PACKAGES_TOKEN || promptSecret('PACKAGES_TOKEN (a token with read:packages)')
    if (!token) {
        console.error('no token given')
        process.exit(1)
    }
    setSecrets({ PACKAGES_TOKEN: token }, orgWide)
}

/** Ask Vercel whether this team slug + token pair works for the Remote Cache. The values are only sent to Vercel's API. */
async function checkVercel(team: string, token: string): Promise<{ ok: boolean; detail: string }> {
    try {
        const res = await fetch(`https://api.vercel.com/v8/artifacts/status?slug=${encodeURIComponent(team)}`, { headers: { Authorization: `Bearer ${token}` } })
        if (res.ok) return { ok: true, detail: `remote cache ${((await res.json()) as { status?: string }).status ?? 'reachable'}` }
        return { ok: false, detail: res.status === 401 || res.status === 403 ? `Vercel answered ${res.status}: the token is invalid or has no access to team "${team}"` : `Vercel answered ${res.status}: check the team slug` }
    } catch (err) {
        return { ok: false, detail: `cannot reach Vercel: ${err instanceof Error ? err.message : String(err)}` }
    }
}

/** Turborepo Remote Cache on Vercel: a team slug and an access token (vercel.com/account/tokens, scoped to that team). */
async function secretsTurbo(flags: string[]): Promise<void> {
    const team = process.env.TURBO_TEAM || promptSecret('TURBO_TEAM (the Vercel team slug)')
    const token = process.env.TURBO_TOKEN || promptSecret('TURBO_TOKEN (a Vercel access token for that team)')
    if (!team || !token) {
        console.error('both a team slug and a token are required')
        process.exit(1)
    }
    // Check the pair BEFORE storing it: a wrong value would otherwise only show up as a quiet "not configured" in every CI run.
    const check = await checkVercel(team, token)
    console.log(`  Vercel: ${check.detail}`)
    if (!check.ok && !flags.includes('--force')) {
        console.error('not stored. Fix the values, or pass --force to store them anyway.')
        process.exit(1)
    }
    setSecrets({ TURBO_TEAM: team, TURBO_TOKEN: token }, flags.includes('--org'))
}

/** What GitHub has stored (names and dates only: secret values are write-only) and, if the values are at hand, whether they work. */
async function secretsCheck(flags: string[]): Promise<void> {
    const wanted = ['PACKAGES_TOKEN', 'TURBO_TEAM', 'TURBO_TOKEN']
    const plan = orgPlan()
    console.log(`org ${ORG}: plan ${plan || 'unknown'}${plan === 'free' ? ' (org-level secrets do not reach private repositories: repository secrets are the right choice)' : ''}`)
    const orgSecrets = run(['gh', 'secret', 'list', '--org', ORG, '--json', 'name']).out
    const orgNames = (() => {
        try { return (JSON.parse(orgSecrets) as { name: string }[]).map((x) => x.name) } catch { return [] as string[] }
    })()
    if (orgNames.length) console.log(`org-level secrets: ${orgNames.join(', ')}`)
    const repos = run(['gh', 'repo', 'list', ORG, '--limit', '200', '--json', 'name,isArchived', '--jq', '.[] | select(.isArchived | not) | .name']).out.split('\n').filter(Boolean)
    console.log(`\n${'repository'.padEnd(34)} ${wanted.map((w) => w.padEnd(15)).join(' ')}`)
    for (const repo of repos.sort()) {
        const list = run(['gh', 'secret', 'list', '--repo', `${ORG}/${repo}`, '--json', 'name,updatedAt'])
        const have = (() => {
            try { return new Map((JSON.parse(list.out) as { name: string; updatedAt: string }[]).map((x) => [x.name, x.updatedAt.slice(0, 10)])) } catch { return new Map<string, string>() }
        })()
        console.log(`${repo.padEnd(34)} ${wanted.map((w) => (have.get(w) ?? (orgNames.includes(w) ? 'org' : 'MISSING')).padEnd(15)).join(' ')}`)
    }
    const team = process.env.TURBO_TEAM
    const token = process.env.TURBO_TOKEN
    if (flags.includes('--validate') || (team && token)) {
        const t = team || promptSecret('TURBO_TEAM (the Vercel team slug)')
        const k = token || promptSecret('TURBO_TOKEN (the token to test)')
        console.log(`\nthe values you gave: ${(await checkVercel(t, k)).detail}`)
        console.log('(GitHub cannot show stored values; CI tests the STORED ones itself: look for "Turborepo Remote Cache: ... Vercel answered 200" in a run log)')
    } else {
        console.log('\nto also test a token/team pair against Vercel: bun run ws secrets check --validate')
    }
}

function publish(args: string[]): void {
    const execute = args.includes('--execute')
    if (!ghScopes().includes('write:packages')) {
        console.error('the gh token lacks write:packages: run `gh auth refresh -h github.com -s write:packages`')
        process.exit(1)
    }
    if (!args.includes('--skip-build') && live(['bun', 'run', 'build']) !== 0) process.exit(1)
    const token = run(['gh', 'auth', 'token']).out.trim()
    const code = live(['bun', 'scripts/publish-packages.ts', ...(execute ? ['--execute'] : [])], { env: { NODE_AUTH_TOKEN: token } })
    process.exit(code)
}

/** A multi-root workspace file, so the editor opens each product as its own folder, and its own git repository. */
function codeWorkspace(): void {
    const products = join(ROOT, 'products')
    const folders = [{ name: 'workspace', path: '.' }]
    for (const category of readdirSync(products)) {
        const categoryDir = join(products, category)
        if (!statSync(categoryDir).isDirectory()) continue
        for (const name of readdirSync(categoryDir)) {
            const dir = join(categoryDir, name)
            // A product checkout is a repository; anything else under products/ is not one.
            if (!existsSync(join(dir, '.git'))) continue
            folders.push({ name, path: relative(ROOT, dir) })
        }
    }
    const file = join(ROOT, 'workspace.code-workspace')
    // The settings live in the workspace file so nothing has to be added to the (git-ignored) .vscode/.
    const settings = {
        'git.autoRepositoryDetection': 'subFolders',
        'git.repositoryScanMaxDepth': 5,
        'git.repositoryScanIgnoredFolders': ['node_modules', 'dist', '.turbo', '.next', 'vendor', 'coverage'],
    }
    writeFileSync(file, JSON.stringify({ folders, settings }, null, 4) + '\n')
    console.log(`wrote ${relative(ROOT, file)} (${folders.length} folder(s))`)
    console.log(`open it with: code ${relative(ROOT, file)}`)
}

// ---- dispatch -------------------------------------------------------------------------------------------------------------
const [cmd, sub, ...rest] = process.argv.slice(2)
const names = (list: string[]) => list.filter((a) => !a.startsWith('--'))
switch (cmd) {
    case 'init': init([sub, ...rest].filter(Boolean) as string[]); break
    case 'doctor': process.exit(doctor() ? 0 : 1)
    case 'products':
        switch (sub) {
            case 'list': productsList(rest.includes('--installed')); break
            case 'add': productsAdd(names(rest), rest.includes('--no-install'), rest.includes('--local')); break
            case 'remove': productsRemove(names(rest), rest.includes('--force'), rest.includes('--yes')); break
            case 'update': productsUpdate(names(rest)); break
            default: console.error('usage: ws products <list|add|remove|update>'); process.exit(2)
        }
        break
    case 'link': process.exit(live(['bun', 'scripts/ws-link.ts', ...[sub, ...rest].filter(Boolean) as string[]]))
    case 'impact': process.exit(live(['bun', 'scripts/ws-impact.ts', ...[sub, ...rest].filter(Boolean) as string[]]))
    case 'cache': process.exit(live(['bun', 'scripts/ws-cache.ts', ...[sub, ...rest].filter(Boolean) as string[]]))
    case 'code': codeWorkspace(); break
    case 'status': status(); break
    case 'env':
        console.log('export NODE_AUTH_TOKEN="$(gh auth token)"   # needs the read:packages scope: gh auth refresh -h github.com -s read:packages')
        break
    case 'secrets':
        if (sub === 'packages-token') secretsPackagesToken(rest.includes('--org'))
        else if (sub === 'turbo') await secretsTurbo(rest)
        else if (sub === 'check') await secretsCheck(rest)
        else { console.error('usage: ws secrets <packages-token|turbo|check> [--org] [--force] [--validate]'); process.exit(2) }
        break
    case 'publish': publish([sub, ...rest].filter(Boolean) as string[]); break
    default:
        console.log(readFileSync(import.meta.path, 'utf8').split('*/')[0]?.replace(/^#!.*\n\/\*\*\n/, '').replace(/^ \* ?/gm, '') ?? '')
        process.exit(cmd ? 2 : 0)
}
