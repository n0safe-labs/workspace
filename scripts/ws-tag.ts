#!/usr/bin/env bun
/**
 * ws tag: record which commit each published package version was released from, as a git tag `<package>@<version>` in the
 * package's own repository. `ws impact` compares the files against that tag to tell what changed since the release.
 *
 *   bun run ws tag [--push]               tag published versions that have no tag yet (only from a clean, pushed checkout)
 *   bun run ws tag --baseline [--push]    same, but accept the current state of the package as "what is published" (one-time
 *                                         adoption of packages that were released before tags existed)
 *
 * `ws publish --execute` runs this afterwards, so tags follow releases automatically. Existing tags are never moved.
 */
import { ghToken, git, orgPackages, releaseTag, repos } from './lib/ws-shared'

const baseline = process.argv.includes('--baseline')
const push = process.argv.includes('--push')
const token = ghToken()
if (!token) {
    console.error('no gh token: run `gh auth login`')
    process.exit(1)
}

let failed = 0
for (const pkg of orgPackages(repos())) {
    const tag = releaseTag(pkg)
    if (git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`], pkg.repo.dir).code === 0) continue
    const res = await fetch(`https://npm.pkg.github.com/${pkg.name.replace('/', '%2f')}`, { headers: { Authorization: `Bearer ${token}` } })
    const meta = res.ok ? ((await res.json()) as { versions?: Record<string, unknown> }) : undefined
    if (!meta?.versions || !(pkg.version in meta.versions)) {
        console.log(`  skip  ${tag}: v${pkg.version} is not on the registry`)
        continue
    }
    const dirty = git(['status', '--porcelain', '--', '.'], pkg.dir).out.trim() !== ''
    const ahead = git(['rev-list', '--count', '@{u}..HEAD'], pkg.repo.dir)
    const unpushed = ahead.code === 0 && Number(ahead.out.trim()) > 0
    if ((dirty || unpushed) && !baseline) {
        console.log(`  skip  ${tag}: ${dirty ? 'uncommitted changes' : 'unpushed commits'} (the release may not match HEAD; use --baseline to accept it)`)
        continue
    }
    if (dirty || unpushed) {
        console.log(`  skip  ${tag}: even for a baseline, commit and push ${pkg.repo.name} first`)
        continue
    }
    const made = git(['tag', tag], pkg.repo.dir)
    if (made.code !== 0) {
        console.log(`  FAIL  ${tag}: ${made.out.trim()}`)
        failed += 1
        continue
    }
    if (push) {
        const pushed = git(['push', '-q', 'origin', `refs/tags/${tag}`], pkg.repo.dir)
        if (pushed.code !== 0) {
            console.log(`  FAIL  ${tag}: push: ${pushed.out.trim()}`)
            failed += 1
            continue
        }
    }
    console.log(`  tag   ${tag} -> ${git(['rev-parse', '--short', 'HEAD'], pkg.repo.dir).out.trim()} (${pkg.repo.name})${push ? ' pushed' : ' (local; add --push)'}`)
}
process.exit(failed ? 1 : 0)
