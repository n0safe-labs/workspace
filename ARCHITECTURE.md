# Org architecture

This repository **is the org**: the shared packages and tooling every product can use, plus a place to mount
products for integration. One repo, one lockfile, one CI, one release; publishing is per package.

```
packages/<name>/   shared libraries            published as @<org>/<name>
tooling/<name>/    shared tooling/configs      published as @<org>/<name>
products/<cat>/<product>/   a product          -> its own repo, mounted here as a submodule for integration
scripts/           org-generic scripts only (boundary check, product runner, publish)
```

The 19 package repositories created by the first split are archived; they hold the original per-package history.

## The one rule

**Products need the org. The org never needs a product.**

- Nothing under `packages/**` or `tooling/**` may mention `products/`, depend on a product package,
  use `catalog:` / `workspace:` specifiers, or reference a path outside its own directory.
  `bun run check:boundaries` enforces this (it discovers products dynamically, so it also works with none).
- With `products/` empty, `bun install && bun run build && bun run test` must succeed.
- Adding or removing a product changes no org file.

## Org packages are self-contained

Each org package is shippable alone: its own `package.json` (name, version, `exports`, `files`,
`publishConfig`), concrete semver ranges for third-party deps (no catalogs), sibling org packages as
`^<version>` ranges, `tsconfig` extending `@n0safe-labs/config-typescript/config/<x>.json` by package name.
Bun links a sibling workspace package locally when the range matches its version, so the same manifest works
here and from the registry. That property is what keeps the repo splittable: a package that needs its own
repo later is a `git subtree split` away, and nothing has to change in its manifest.

## Products are self-contained roots

A product has its own `package.json` (workspace root with **its own catalogs**), `bun.lock`, `bunfig.toml`,
`turbo.json`, CI, env templates, Docker, scripts. It consumes org packages by version
(`"@n0safe-labs/ui": "^1.0.0"`). Inside this monorepo it also lists the org as external workspace globs
(`vendor/**` (nested org packages are fine)) so those versions resolve to the local sources. `vendor/` holds git-ignored COPIES of only the org packages the product needs (the transitive closure of its `@workspace/*` dependencies), synced automatically by `bun run product ...`: Turborepo rejects workspaces outside its root and canonicalizes symlinks, so a real directory inside the product is the only layout Bun and Turborepo both accept. After the split the same paths are git submodules of the org package repos. Standalone, `vendor/` is absent, the globs match nothing and the same ranges resolve from the registry. Edit org packages in the org checkout; the product picks changes up on its next `bun run product` run.
Checked out alone, it resolves the same ranges from the registry.

Product-specific tooling (eslint rules, vitest presets, dependency builder, ...) lives in the product
(`@<product>/config-*`) and extends the generic `@n0safe-labs/config-*` org packages.

## Local development modes

| Mode | Where you run | What resolves `@workspace/*` |
| --- | --- | --- |
| Org only | repo root | local `packages/**`, `tooling/**` |
| Product in monorepo | `products/<cat>/<product>` | local sources via the external workspace globs |
| Product standalone | the product repo | registry versions |

## Root `package.json` is orchestration only

It names no product. Org scripts (`build`, `type-check`, `lint`, `test`, ...) run through Turborepo over the org
packages. Products are driven through a generic runner that discovers them at call time:

```bash
bun run product                          # list mounted products
bun run product deployer                 # list that product's scripts
bun run product deployer type-check      # runs `bun run type-check` inside products/<cat>/deployer
bun run products type-check              # same script in every product that defines it
```

`typecheck` and `type-check` are interchangeable. A short alias such as `bun run deployer ...` would have to be a
root script named after the product, which would tie the org to it, so it is not provided.

## GitHub organisation

The repositories, CI, publishing (GitHub Packages) and the step-by-step setup are in [`docs/ORG-SETUP.md`](docs/ORG-SETUP.md).
`scripts/org-bootstrap.sh` created the repos from this checkout (dry run by default): the product repositories and
a `workspace` superproject. That step is historical: the 19 package repositories it also created are archived, and
their content lives here as plain directories. `scripts/set-org.ts` applies the org name.

## Splitting into repositories (superseded)

`scripts/split-repos.sh` (dry run by default) plans `git subtree split` of every org package and product,
keeping history. After pushing, replace each directory with a submodule (`git submodule add <url> <dir>`).
Releases stay here (`bun run publish:dry`, then the release workflow), whatever the layout.

## Checks and CI

| Check | Where | What it proves |
| --- | --- | --- |
| `bun run check:boundaries` | org root | the org has no reference to a product (works with zero products), and no org package uses `catalog:`/`workspace:` or paths outside itself |
| `check-product` (`bun run check:self-contained`) | each product root, from `@n0safe-labs/check-product` | the product has no path or glob leaving its root, depends on org packages only through semver ranges, and its lockfile mentions no outside path |
| `.github/workflows/ci.yml` | org | one job, one filtered `turbo run`: `check:boundaries` on the root plus `build`, `type-check`, `test` on the workspaces affected since the base commit, **without** product submodules |
| `.github/workflows/release.yml` | org | manual, dry run by default: `scripts/publish-packages.ts` publishes every package whose version is not on the registry yet, dependencies first |
| `.github/workflows/standalone.yml` | each product | clean checkout (`vendor/*` as submodules), `--frozen-lockfile`, `check:self-contained`, type-check |

Lockfile: `vendor/` has the same layout in the monorepo (synced copies) and standalone (submodules), so a product's
`bun.lock` does not depend on the mode. A stale lockfile or a vendored package that moved past its range fails
`--frozen-lockfile` in the standalone job, which is the guard.

## CI: two scopes, prefab steps, no shared pipeline

Products are not the same everywhere. A reusable *workflow* is all-or-nothing: it owns the whole job, so one
product that needs an extra step forces a change on every caller. That is how the 19 package repos ended up
with 38 byte-identical files that could not diverge.

So nothing shares a whole pipeline. Only the repetitive **steps** are shared, as composite actions in
[`n0safe-labs/.github/actions`](https://github.com/n0safe-labs/.github), one per piece of work and one per
stack:

| Action | What it does |
| --- | --- |
| `fetch-base` | fetches `origin/<base>` for diffs and `turbo --filter ...[origin/<base>]` |
| `setup-bun` | installs Bun, caches it, installs from `bun.lock` |
| `setup-node` | installs Node, enables npm/pnpm/yarn, caches the store, installs from the lockfile |
| `setup-rust` | installs the toolchain, components and targets, caches the cargo registry and `target/` |
| `cache-restore` / `save-cache` | a cache under a `prefix` (turbo, next, target, anything) |
| `changed-paths` | gates a job on a subdirectory, with git pathspecs |

Checkout stays in the job: a shared action must not decide the ref.

A product whose stack is none of these (Python, Docker, a Makefile) writes its own steps; nothing in the org
assumes a toolchain. Reusable workflows exist once per stack (`bun-ci`, `node-ci`, `rust-ci`), as thin
wrappers over those same actions, for a repository that wants no pipeline of its own — dropping one level
down never means rewriting the job.

The scopes, each with its own pipeline:

| Scope | Workflow | Runs |
| --- | --- | --- |
| the org repo | `ci.yml` | one job, one `turbo run`: the root boundary check plus every task of every workspace affected since the base commit |
| each product | the product's own `.github/workflows/ci.yml` | its own changes; its own steps, runner and services, composed from the same prefab or from nothing |

The org pipeline is one Turbo invocation on purpose: Turbo already owns the graph, the task dependencies
and the affected filter, so a job per command only pays the install several times.

```bash
bunx turbo run check:boundaries build type-check test --filter="//" --filter='...[origin/main]'
```

`--filter="//"` is the root package: `check:boundaries` reads the whole tree, so it is declared as
`//#check:boundaries` in `turbo.json` and runs once, on the root — not once per workspace, and not
recursing into the root `build` script. `--filter='...[<base>]'` is everything changed since the base plus
its dependents.

To customise, in order of preference:

1. **One workspace, different behaviour for a task** — its `package.json` script and `turbo.json` inputs.
   `turbo run test` runs whatever `test` means there; a workspace that defines no `test` is skipped.
2. **One workspace, extra CI** — a Turbo task if it is a command, a job in `ci.yml` if it is not, or its own
   workflow with a narrower `paths:`. Either way it never touches another package's job.
3. **A product that differs in kind** (not Bun, needs a browser, needs services, ships Docker) — its own
   workflow, its own runner, its own steps. The prefab is optional; only what repeats gets reused.

`bun-ci.yml` in `n0safe-labs/.github` remains for a repository that deliberately wants no pipeline of its own.
It is a convenience, not the intended shape.

## Turning `vendor/` into submodules

```bash
bun run product deployer plan-submodules https://github.com/<org>      # prints the commands, changes nothing
```

It lists one `git submodule add <base>/<package>.git vendor/<path>` per vendored org package (nested packages
belong to their parent repo). Remove `vendor/` from the product's `.gitignore` first.

## Known gaps (not done yet)

- Docker images still assume the monorepo as build context (`TODO(split)` markers in the product's Dockerfiles).
- `ws` still carries the submodule commands from the split era (`ws packages update`, `ws remotes`, `ws link`); the
  packages are plain directories now, so those need pruning.
- `@n0safe-labs/ui` styling tokens are still bundled in the package (`design-tokens` extraction pending).
- `@n0safe-labs/config-eslint` builds a ~179 MB `dist` (bundled TypeScript copies): trim before publishing.
