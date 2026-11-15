/**
 * compose-run: the ONE entry point for a product's compose files.
 *
 *   compose-run --file <name> [--dir <path>] [--require-profile] [--default "<args>"] [profiles...] [compose args...]
 *
 * ── WHY A TOOL AND NOT A SHELL ONE-LINER ───────────────────────────────────
 * A package.json one-liner has to split "which profiles" from "which compose command" inside `sh -c`, and `sh` cannot do it.
 * `bun run dev:filter api web up --build` gives `$1=api` and `$@=web up --build`, so the shell either consumes only ONE profile
 * or passes `web` to compose as a SERVICE name. Both are silent wrong answers: the second starts nothing and reports success.
 *
 * So the split is done here, against a set that is DISCOVERED rather than hardcoded: the leading arguments are consumed as
 * profiles only while they name a profile the file actually declares (`docker compose config --profiles`). Every one of these is
 * then correct, with no separator syntax to remember:
 *
 *   bun run dev                                  -> all
 *   bun run dev:filter api                       -> api
 *   bun run dev:filter api web                   -> api,web
 *   bun run dev:filter api,web                   -> api,web
 *   bun run dev:filter api up --build            -> api, then `up --build`
 *   bun run dev down                             -> all, then `down`
 *
 * ── PROFILES ───────────────────────────────────────────────────────────────
 * A profile decides whether a service starts. Infrastructure declares NO profile and is therefore active in every case.
 * Application services list `all` (the default) plus the names that select them. A compose file with no profiles at all works
 * too: nothing is consumed as a profile and every argument goes to compose.
 *
 * `COMPOSE_PROFILES` is set rather than passed as `--profile` flags: the variable both ACTIVATES the profiles and INTERPOLATES
 * into the compose files' `environment:` entries, which is how a container can learn the selection it was started with.
 *
 * Precedence: profiles named on the command line, then `COMPOSE_PROFILES` from the environment / `.env`, then `all`.
 *
 * ── WHERE THE COMPOSE FILE IS ──────────────────────────────────────────────
 * `--file` names a file. It is looked up in `--dir` when given, otherwise in `infra/docker/compose`, `docker/compose` and the
 * project root, in that order. The project root is the current directory (package.json scripts run from the package root).
 *
 * ── WHEN NO COMMAND IS GIVEN ───────────────────────────────────────────────
 * The dev loop is the default: `up --watch` (start, attach to the logs, run the `develop.watch` rules). A project without watch
 * rules passes `--default "up --build"`. An explicit command always wins and reaches compose verbatim.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** The profile every application service belongs to; the default selection. */
export const DEFAULT_PROFILE = 'all'

/** Where compose files are looked for when `--dir` is not given, relative to the project root. */
export const SEARCH_DIRS = ['infra/docker/compose', 'docker/compose', '.']

/**
 * Compose's own subcommands, only used to phrase an error: when no profile is selected, knowing whether the first argument was a
 * command (`up`) or a mistyped profile (`nope`) is the difference between "you forgot the profile" and "that profile does not
 * exist".
 */
export const COMMANDS = new Set([
    'attach', 'build', 'commit', 'config', 'cp', 'create', 'down', 'events', 'exec', 'images', 'kill', 'logs', 'ls', 'pause',
    'port', 'ps', 'publish', 'pull', 'push', 'restart', 'rm', 'run', 'scale', 'start', 'stats', 'stop', 'top', 'unpause', 'up',
    'version', 'wait', 'watch',
])

/** A mistake in how the tool was called: reported as a message, not a stack trace. */
export class UsageError extends Error {}

export type Parsed = {
    file: string
    dir: string | undefined
    requireProfile: boolean
    defaultCommand: string[]
    rest: string[]
}

/** Split the tool's own options out of the argument list; everything else is profiles and compose arguments. */
export function parseArgs(argv: string[]): Parsed {
    let file: string | undefined
    let dir: string | undefined
    let requireProfile = false
    let defaultCommand = ['up', '--watch']
    const rest: string[] = []

    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index] as string
        const value = (): string => {
            const next = argv[index + 1]
            if (next === undefined) throw new UsageError(`${arg} needs a value`)
            index += 1
            return next
        }
        if (arg === '--file' || arg === '-f') file = value()
        else if (arg.startsWith('--file=')) file = arg.slice('--file='.length)
        else if (arg === '--dir') dir = value()
        else if (arg.startsWith('--dir=')) dir = arg.slice('--dir='.length)
        else if (arg === '--default') defaultCommand = value().split(/\s+/).filter(Boolean)
        else if (arg.startsWith('--default=')) defaultCommand = arg.slice('--default='.length).split(/\s+/).filter(Boolean)
        else if (arg === '--require-profile') requireProfile = true
        else rest.push(arg)
    }

    if (file === undefined || file.length === 0) {
        throw new UsageError('--file <name> is required (e.g. --file docker-compose.dev.yml)')
    }
    return { file, dir, requireProfile, defaultCommand, rest }
}

/**
 * Consume the leading profile arguments. A head is taken as profiles only while EVERY name in it is a profile the file declares.
 * `up`, `down` and `--build` are not, so the first compose command ends the scan, which is what lets the two forms coexist
 * without a separator.
 *
 * Both `,` and whitespace separate names, because the argument arrives differently depending on how it was typed and which shell
 * expanded it: `bun run dev:filter api web` yields two arguments, while `bun run dev:filter 'api web'` yields one. Splitting on
 * both makes every spelling mean the same thing instead of one of them silently selecting `all`.
 */
export function takeProfiles(args: string[], known: string[]): { profiles: string[]; rest: string[] } {
    const profiles: string[] = []
    const rest = [...args]
    while (rest.length > 0) {
        const names = (rest[0] as string)
            .split(/[,\s]+/)
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0)
        if (names.length === 0 || !names.every((name) => known.includes(name))) break
        for (const name of names) if (!profiles.includes(name)) profiles.push(name)
        rest.shift()
    }
    return { profiles, rest }
}

/** The compose file to use, and the directories that were searched (for the error message). */
export function locateComposeFile(root: string, file: string, dir: string | undefined): { path: string | undefined; searched: string[] } {
    const searched = (dir !== undefined ? [dir] : SEARCH_DIRS).map((d) => resolve(root, d))
    for (const d of searched) {
        const candidate = join(d, file)
        if (existsSync(candidate)) return { path: candidate, searched }
    }
    return { path: undefined, searched }
}

function availableFiles(dirs: string[]): string[] {
    const found: string[] = []
    for (const d of dirs) {
        try {
            for (const name of readdirSync(d)) if (/^(docker-)?compose.*\.ya?ml$/.test(name)) found.push(join(d, name))
        } catch {
            // a directory that does not exist is just not searched
        }
    }
    return found
}

/** The profiles a compose file declares, asked of compose itself: a list kept here would drift from the files. */
function declaredProfiles(file: string): string[] {
    const result = spawnSync('docker', ['compose', '-f', file, 'config', '--profiles'], { encoding: 'utf8' })
    if (result.error !== undefined && result.error !== null) {
        throw new UsageError(`could not run docker compose (is docker installed and on PATH?)\n  ${result.error.message}`)
    }
    if (result.status !== 0) {
        throw new UsageError(`could not read the profiles declared by ${file}\n${(result.stderr ?? '').trim() || '(no output)'}`)
    }
    return (result.stdout ?? '').split(/\s+/).filter(Boolean)
}

/** Run the tool. Returns the exit code instead of exiting, so it can be tested and reused. */
export function run(argv: string[], root: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): number {
    try {
        const { file, dir, requireProfile, defaultCommand, rest: afterOptions } = parseArgs(argv)
        const located = locateComposeFile(root, file, dir)
        if (located.path === undefined) {
            throw new UsageError(
                `no such compose file: ${file}\n  looked in: ${located.searched.join(', ')}\n  available: ${availableFiles(located.searched).join(', ') || '(none)'}`
            )
        }
        const composeFile = located.path
        const known = declaredProfiles(composeFile)
        const { profiles, rest } = takeProfiles(afterOptions, known)

        if (profiles.length === 0) {
            // A named-but-unknown profile is the common mistake (a typo, or a profile another compose file declares). Reporting it
            // as "no profile named" would send the operator looking for a missing argument instead of at the name they typed.
            const firstNonFlag = rest.find((arg) => !arg.startsWith('-'))
            const looksLikeProfile = firstNonFlag !== undefined && !COMMANDS.has(firstNonFlag)
            if (requireProfile) {
                const hint = looksLikeProfile ? `"${firstNonFlag}" is not a profile ${file} declares` : 'no profile named'
                throw new UsageError(`${hint}\n  usage: bun run dev:filter <profile...> [compose args...]\n  profiles ${file} declares: ${known.join(', ') || '(none)'}`)
            }
            const fromEnv = env['COMPOSE_PROFILES']?.trim()
            profiles.push(fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : DEFAULT_PROFILE)
        }
        const selected = profiles.join(',')
        const command = rest.length > 0 ? rest : defaultCommand

        console.log(`compose: ${file}  profiles=${selected}  args=${command.join(' ')}`)
        const result = spawnSync('docker', ['compose', '-f', composeFile, ...command], {
            stdio: 'inherit',
            env: { ...env, COMPOSE_PROFILES: selected },
        })
        // Forward the child's status so the tool is usable in a pipeline and a failed compose command is not reported as success.
        if (result.error !== undefined && result.error !== null) throw new UsageError(result.error.message)
        return result.status ?? 0
    } catch (error) {
        if (error instanceof UsageError) {
            console.error(`compose-run: ${error.message}`)
            return 1
        }
        throw error
    }
}
