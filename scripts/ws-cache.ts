#!/usr/bin/env bun
/**
 * ws cache: use the org's Turborepo Remote Cache (Vercel) from this machine, so a task CI or a teammate already ran is
 * replayed from the cache instead of re-run.
 *
 *   bun run ws cache status     is each turbo repo here (the workspace and every product) connected, and does Vercel answer?
 *   bun run ws cache setup      `turbo login`, then `turbo link` in the workspace and in every checked-out product
 *   bun run ws cache env        the environment variables that do the same without login/link (CI-style, or a shell profile)
 *
 * Two ways to connect, either is enough:
 *   - interactive: `ws cache setup` (stores your login in turbo's user config and the chosen team in each repo's .turbo/config.json)
 *   - environment: TURBO_TOKEN (a Vercel access token) and TURBO_TEAM (the team slug), which also works in scripts
 * Turborepo hashes a task's inputs before using a cached result, so a remote hit can only be a result for identical inputs.
 * Tokens are read but never printed. Add TURBO_REMOTE_CACHE_READ_ONLY=true to use the cache without ever writing to it.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ROOT, live, rel, repos } from './lib/ws-shared'

const [sub] = process.argv.slice(2)

/** Directories that hold a turbo.json: the workspace root and every checked-out product. */
function turboDirs(): string[] {
    return [ROOT, ...repos().filter((r) => r.kind === 'product').map((r) => r.dir)].filter((d) => existsSync(join(d, 'turbo.json')))
}

function readJson(path: string): Record<string, any> | undefined {
    try {
        return JSON.parse(readFileSync(path, 'utf8'))
    } catch {
        return undefined
    }
}

/** Turborepo keeps the login token in its user config; the location depends on the OS. */
function loginToken(): string | undefined {
    const candidates = [
        join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'turborepo', 'config.json'),
        join(homedir(), 'Library', 'Application Support', 'turborepo', 'config.json'),
        join(homedir(), '.turbo', 'config.json'),
    ]
    for (const c of candidates) {
        const token = readJson(c)?.token
        if (typeof token === 'string' && token) return token
    }
    return undefined
}

async function status(): Promise<void> {
    const envToken = process.env.TURBO_TOKEN
    const envTeam = process.env.TURBO_TEAM
    const token = envToken || loginToken()
    console.log(`credentials   ${envToken ? 'TURBO_TOKEN (environment)' : token ? 'turbo login (user config)' : 'none: run `ws cache setup`, or export TURBO_TOKEN and TURBO_TEAM (`ws cache env`)'}`)
    console.log(`read only     ${process.env.TURBO_REMOTE_CACHE_READ_ONLY === 'true' ? 'yes (TURBO_REMOTE_CACHE_READ_ONLY)' : 'no (this machine also uploads what it builds)'}`)
    for (const dir of turboDirs()) {
        const linked = readJson(join(dir, '.turbo', 'config.json'))
        const team = envTeam || linked?.teamslug || linked?.teamId
        const param = envTeam || linked?.teamslug ? `slug=${encodeURIComponent(String(envTeam || linked?.teamslug))}` : linked?.teamId ? `teamId=${encodeURIComponent(String(linked.teamId))}` : ''
        let answer = 'no team selected here: run `ws cache setup` (or export TURBO_TEAM)'
        if (token && param) {
            try {
                const res = await fetch(`https://api.vercel.com/v8/artifacts/status?${param}`, { headers: { Authorization: `Bearer ${token}` } })
                const body = res.ok ? ((await res.json()) as { status?: string }) : undefined
                answer = res.ok ? `Vercel: remote cache ${body?.status ?? 'reachable'}` : `Vercel answered ${res.status} (token without access to this team?)`
            } catch (err) {
                answer = `cannot reach Vercel: ${err instanceof Error ? err.message : String(err)}`
            }
        } else if (token && !team) {
            answer = 'logged in, but no team is linked here: run `ws cache setup`'
        }
        console.log(`${(rel(dir) || '.').padEnd(34)} ${answer}`)
    }
}

function setup(): void {
    const dirs = turboDirs()
    if (dirs.length === 0) {
        console.error('no turbo.json found here: nothing to connect')
        process.exit(1)
    }
    console.log('1/2  log in to Vercel (opens a browser; skip with Ctrl+C if you use TURBO_TOKEN instead)')
    if (!loginToken() && !process.env.TURBO_TOKEN && live(['bunx', 'turbo', 'login']) !== 0) process.exit(1)
    console.log('\n2/2  choose the team in each repository that uses turbo')
    for (const dir of dirs) {
        console.log(`\n▶ ${rel(dir) || '.'}`)
        if (live(['bunx', 'turbo', 'link'], dir) !== 0) process.exit(1)
    }
    console.log('\ndone: check with `bun run ws cache status`')
}

function env(): void {
    console.log(`# Turborepo Remote Cache: put these in your shell profile (or a git-ignored .env). Never commit the token.
export TURBO_TEAM="<your Vercel team slug>"
export TURBO_TOKEN="<a Vercel access token for that team: vercel.com/account/tokens>"
# optional: download from the cache but never upload from this machine (CI is the writer)
# export TURBO_REMOTE_CACHE_READ_ONLY=true`)
}

switch (sub) {
    case 'status': await status(); break
    case 'setup': setup(); break
    case 'env': env(); break
    default:
        console.error('usage: ws cache <status|setup|env>')
        process.exit(2)
}
