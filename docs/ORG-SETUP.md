# GitHub org setup

Everything here is a manual or opt-in step. Nothing is published or deployed automatically, and the existing
personal repository (`origin`) is never touched.

## 0. What you get

| Repository | Content | CI |
| --- | --- | --- |
| `<org>/.github` | org profile, reusable `bun-ci` workflow, and the shared step prefabs (`actions/setup-env`, `actions/save-cache`) | -- |
| `<org>/catalog` | the product listing: one `products/<name>.json` per product (repo, branch, category) | `validate.yml` |
| `<org>/workspace` | the org: every package, every tooling config, org scripts/docs, and the product clones (`products/*`) | `ci.yml` (one filtered `turbo run`: boundaries + build + type-check + test on affected packages), `release.yml` (manual publish, dry-run by default) |
| `<org>/deployer` | the Deployer product **with the full history of the original repository** | `ci.yml` via `bun-ci` (self-containment check, type-check, build). **No deploy.** The old deploy workflow is parked in `.github/workflows-disabled/`. |
| `<org>/agent-platform` | the agent-platform product | `ci.yml` via `bun-ci` |

`deployer` carries every branch of the original repository and ends with one `Split into a self-contained product` commit on
top of `rewrite-v3` (the default branch). The other repos start from one import commit that records the original repository
and commit; the history of the packages that moved out of Deployer is in the `deployer` repo.

## Quick start on a new machine

```bash
git config --global url."git@github.com:<org>/".insteadOf "https://github.com/<org>/"   # or your SSH alias; private repos
git clone git@github.com:<org>/workspace.git && cd workspace
bun install
bun run ws init                            # guided: 4 steps, safe to re-run
bun run ws products list                   # what the catalog offers
bun run ws products add deployer           # clone into products/internal/deployer and install it
bun run ws products remove deployer        # delete the checkout (refuses on unpushed work unless --force)
bun run ws code                            # workspace.code-workspace: this repo + every installed product
bun run ws status                          # every org repository and its last CI run
```

`ws init` walks through four numbered steps: **check this machine** (tools, GitHub login, scopes, org membership; for each
fixable problem it offers to run the exact `gh auth` command and re-checks), **connect to the org** (SSH or HTTPS, read the
catalog), **pick your products** (a numbered multi-select such as `1,3`, `2-4`, `all`, `none`), and **install dependencies**.
It ends with the commands you are likely to need next. Re-running it is safe.

Without a terminal (CI, pipes) it never prompts: `bun run ws init --yes --products deployer --no-install`.

`ws doctor` reports what is missing, grouped by Tools / GitHub / Workspace with a fix under each problem, and changes nothing. Tokens are never stored: `ws` reads `gh auth token` when needed.

## 1. Create the org (web UI only)

GitHub does not allow creating an org through the API for a personal account: https://github.com/organizations/new
(free plan is enough). Pick the name once: it becomes the package scope (`@<org>/*`).

## 2. Log in with `gh`

```bash
gh auth login        # scopes: repo, workflow, read:org
```

## 3. Apply the org name to the code

```bash
bun scripts/set-org.ts <org>            # dry run: shows how many files change
bun scripts/set-org.ts <org> --apply    # renames @workspace/* -> @<org>/*, sets publishConfig, product .npmrc
bun install                              # org root: regenerates its lockfile
bun run product deployer install && bun run product agent-platform install
bun run check:boundaries && bun run build && bun run type-check
```

## 4. Repositories

Five of them, all created: `workspace` (this one), `.github` (the CI prefabs), `catalog` (the product listing), and
one per product. A new product means `gh repo create <org>/<name> --private`, an entry in `catalog`, and a CI file
in that product composed from the prefabs — nothing in this repo changes.

## 5. Org settings (one time)

1. **Actions > General > Access** of the `.github` repository: allow repositories in the org to use its workflows
   (needed because the repos are private).
2. **Packages**: after the first publish, open each package > *Package settings* > *Manage Actions access* and add
   `deployer` and `agent-platform` with *Read*. Alternative: create an org secret `PACKAGES_TOKEN` (a token with
   `read:packages`) shared with the product repos; `bun-ci` uses it when present.
3. **Branch protection** on `main` of every repo: require the `ci` check, require a pull request, no force-push.
4. Local installs of org packages need `NODE_AUTH_TOKEN` (token with `read:packages`) in your environment.

## 5b. CI access to published packages

Product and package CI install `@<org>/*` from GitHub Packages. The workflow token cannot read packages of other repos,
so create **one** classic personal access token with `read:packages` in the web UI, then store it as an org secret:

```bash
bun run ws secrets packages-token      # hidden prompt (or: PACKAGES_TOKEN=... bun run ws secrets packages-token)
```

It is set as a **repository** secret `PACKAGES_TOKEN` on every repository of the org (org-level secrets are not delivered to private
repositories on the Free plan, so CI would fall back to the workflow token and get a 403). The token needs `read:packages` and `repo`.
`bun-ci` uses it automatically and prints whether it received it.

## 6. First publish (manual)

The package repos depend on each other through the registry, so the very first publish must go leaf-first. Do it once from
this checkout (it publishes in dependency order and skips versions that already exist):

```bash
gh auth refresh -h github.com -s read:packages -s write:packages
bun run ws publish               # builds, then dry run: shows what would be published
bun run ws publish --execute     # for real
```

Do this from a fresh `workspace` clone so that what you publish is exactly what is in the package repositories.

After that, each package repo releases itself: Actions > *release* > Run workflow (dry run by default).

## 7. Product lockfiles

The committed `bun.lock` of a product must be the registry-mode one (no `vendor/` entries): generate it from a clean
clone after the first publish. In the monorepo `bun run product <name> install` installs with `--no-save`, so it does
not rewrite the committed lockfile (pass `--save` to override).

## 8. Daily development

```bash
git config --global url."git@github.com:<org>/".insteadOf "https://github.com/<org>/"   # private repos over SSH
git clone git@github.com:<org>/workspace.git && cd workspace
bun install
bun run ws products add deployer              # clone + install; org packages come from the registry (like CI)
bun run ws products add deployer --local      # same, but with this workspace's own packages
```

### How the checkout is linked to GitHub

A workspace checkout has two kinds of links, and neither points at an account's old single repository:

- the **root** is a clone of `<org>/workspace`, and it holds the org packages and tooling directly;
- each **product** (`products/<category>/<name>`) is a clone of its OWN repository.

```bash
bun run ws status                  # every active org repository, its default branch and last CI run
```

An old pre-split checkout (where one repository holds everything) is not converted in place: its history and
uncommitted work belong to that repository.

### Editor: every product repository in the Source Control view

A product checkout is its own git repository, and it stays git-ignored here so the org never tracks one. For
the editor to see those repositories:

```bash
bun run ws code      # writes workspace.code-workspace (root + each installed product), then: code workspace.code-workspace
```

This works because of `.vscode/settings.json`, not because of the ignore rules: the editor's repository scan
walks the filesystem and skips only `repositoryScanIgnoredFolders`; it never reads `.gitignore`. The products sat
3 levels down while the default scan depth is 1, which is why they were missing. The committed settings raise the
depth to 5, so opening this repo as a plain folder is enough.

`bun run ws code` is optional: it lists the installed products as extra roots, which is convenient when working on
one product at a time.

Removing the ignore is not recommended: an un-ignored nested repository shows as `?? <product>/` in this repo and
`git add -A` stages a gitlink for it (git warns "adding embedded git repository"), which recreates the submodule
problem without a `.gitmodules`.

### Local packages: opt in and out

A product normally installs the published `@<org>/*` packages. To work on a package and a product together, opt the
product in; it then uses the packages checked out in this workspace:

```bash
bun run ws link on deployer        # mirror the needed packages into deployer/vendor and install (lockfile untouched)
bun run ws link watch deployer     # keep the mirror in step while you edit packages/* or tooling/* (Ctrl+C to stop)
bun run ws link sync               # one-off refresh of every linked product
bun run ws link status             # LOCAL or PUBLISHED per product
bun run ws link off deployer       # back to the published versions (drops vendor/, installs from the registry)
```

The mirror is a copy, not a symlink: Turborepo refuses workspaces outside the product and follows symlinks. The product's
lockfile stays the registry one, so linking never creates a lockfile change to commit.

### What does my change require? (`ws impact`)

```bash
bun run ws impact                  # all products
bun run ws impact deployer
```

Read-only. It lists packages whose version is not on the registry, or whose shipped files differ from the release tag of
their current version (`<package>@<version>` in this repository), plus uncommitted and unpushed work. Tag a release when
you publish one (`git tag @<org>/<name>@<version> && git push --tags`); a published version without a tag shows `?`.
It then prints a release order (dependencies first) and, per product, whether the range already allows the new version
(relock only) or needs a bump.

Edit org packages directly in this repo (`packages/*`, `tooling/*`, one commit, one CI run) and products in their own clones.

## Product pipelines

Every product owns `.github/workflows/` in its own repository, because every product is different: a different
stack, a different runtime, different services, a different deploy.

The org provides one prefab per stack (Bun, Node with npm/pnpm/yarn, Rust) and one prefab per repetitive step
(`fetch-base`, `cache-restore`, `save-cache`, `changed-paths`). Pick the pieces that match, write the rest:

```yaml
# Bun product, with the org's own package registry
jobs:
  ci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: n0safe-labs/.github/actions/setup-bun@main
        with: { node-auth-token: '${{ secrets.PACKAGES_TOKEN }}' }
      - run: bun run check:self-contained
      - run: bun run type-check
```

```yaml
# Node product with pnpm, only when its own directory changed
      - uses: n0safe-labs/.github/actions/fetch-base@main
      - uses: n0safe-labs/.github/actions/changed-paths@main
        id: changed
        with: { paths: apps/web/** }
      - uses: n0safe-labs/.github/actions/setup-node@main
        if: steps.changed.outputs.matched == 'true'
        with: { package-manager: pnpm, working-directory: apps/web }
```

A product that is Python, Docker-only, browser-driven or anything else writes its own steps and ignores the
catalog. Nothing in the org assumes a toolchain. That file belongs to the product: add, remove and reorder
freely.

The reusable workflows (`bun-ci`, `node-ci`, `rust-ci` in `n0safe-labs/.github`) are the zero-config version
of the same thing, for a repository that deliberately wants no pipeline of its own. They own the whole job, so
they cannot grow a step — a product that needs one drops to the actions above.

## CI caching

The reusable workflow (`.github/workflows/bun-ci.yml`) caches the Bun install cache (keyed by `bun.lock`), Turborepo's
local task cache (`.turbo-cache`) and the Next.js build cache (`.next/cache`). The turbo and Next caches are also saved when a
run fails, so a retry resumes from the tasks that already finished. Turborepo only replays a task whose input hash matches,
so restoring a cache from another branch or job cannot return a stale result. Opt out with `turbo-cache: false`.

### Turborepo Remote Cache (Vercel)

CI and every developer machine can also share ONE task cache, so a task that already ran with the same inputs (a type-check,
a build) is replayed instead of re-run. The backend is Vercel's Remote Cache; the credentials are a Vercel **team slug** and an
**access token** for that team (vercel.com/account/tokens).

```bash
bun run ws secrets turbo      # CI: sets TURBO_TEAM + TURBO_TOKEN as repository secrets on every org repo (hidden prompts)
bun run ws cache setup        # this machine: turbo login + turbo link in the workspace and each product
bun run ws cache status       # connected? does Vercel answer?
bun run ws cache env          # or: TURBO_TEAM / TURBO_TOKEN as environment variables instead of login/link
```

`ws secrets turbo` asks Vercel whether the team/token pair works BEFORE storing it, and refuses a bad pair (`--force` overrides).
GitHub secrets are write-only, so `bun run ws secrets check` shows what exists instead: per repository, which of
`PACKAGES_TOKEN`, `TURBO_TEAM`, `TURBO_TOKEN` is set (with its last update date) or `MISSING`; add `--validate` to test a pair you
type in. The stored values are tested by CI itself: each run logs `Turborepo Remote Cache: ... Vercel answered 200`.

**Repository secrets or one org secret?** Repository secrets are the default because on the GitHub **Free** plan an org-level
secret is NOT delivered to private repositories: CI would run without it and nothing would say so (that is what happened with
`PACKAGES_TOKEN`). On a paid plan (Team or Enterprise) prefer a single org-level secret, rotated in one place:
`bun run ws secrets turbo --org` (the command checks the plan first and refuses on Free; the gh token needs `admin:org`).
Repository secrets of the same name win over the org one, so delete them with `gh secret delete NAME --repo <org>/<repo>` when
you switch.

`bun-ci.yml` hands the two secrets to turbo and prints whether Vercel answered (never the token). Without them (forks, a repo
with no secret) turbo uses the per-run cache above, so nothing breaks. A remote hit is only ever a result for identical inputs,
because turbo hashes a task's inputs first. To make CI the only writer, set `TURBO_REMOTE_CACHE_READ_ONLY=true` on developer
machines. Repository secrets are used rather than org secrets for the same reason as `PACKAGES_TOKEN`: org secrets are not
delivered to private repositories on the Free plan.

## 9. Rollback

Delete the org. Nothing in `N0SAFE/deployer` or in this checkout was changed by the setup.

## Pitfall: tsconfig `extends` must be a relative path (Bun 1.4.4)

Bun silently ignores a tsconfig `extends` that is a package specifier (`@<org>/config-typescript/config/nestjs.json`): `bun build`
then runs without `experimentalDecorators` and drops every `@Inject(...)` constructor-parameter decorator, so NestJS injects
`undefined` at run time while `tsc` stays green. Use the relative form into the package's own node_modules instead:
`"extends": "./node_modules/@<org>/config-typescript/config/nestjs.json"` (the package must be a declared dependency of
that package). `python3 scripts/relativize-tsconfig-extends.py <product-dir>` rewrites a product mechanically.

## Known gaps

- Docker image builds still assume the monorepo layout (`TODO(split)` in the product Dockerfiles) and are not part of CI.
- The Deployer `setup` build's boot check starts a real Traefik container on the Docker daemon it runs on (harmless, logged as an error when the `deployer-platform` network is missing); it should be guarded in CI.
- agent-platform's `typecheck` fails on an in-progress harness change (`answer-style.spec.ts`).
- Versioning is manual (bump `version` in a package's `package.json` before releasing); a Changesets flow can be added later.
