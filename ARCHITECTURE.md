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
| `.github/workflows/ci.yml` | org | one job per concern (boundaries, build, type-check, test), each running only the workspaces affected since the base commit, **without** product submodules |
| `.github/workflows/release.yml` | org | manual, dry run by default: `scripts/publish-packages.ts` publishes every package whose version is not on the registry yet, dependencies first |
| `.github/workflows/standalone.yml` | each product | clean checkout (`vendor/*` as submodules), `--frozen-lockfile`, `check:self-contained`, type-check |

Lockfile: `vendor/` has the same layout in the monorepo (synced copies) and standalone (submodules), so a product's
`bun.lock` does not depend on the mode. A stale lockfile or a vendored package that moved past its range fails
`--frozen-lockfile` in the standalone job, which is the guard.

## CI: jobs stay local, repetitive steps are shared

Reusable *workflows* are all-or-nothing: a called workflow owns the whole job, so one package that needs an
extra step forces a change on every caller. That is why the 19 package repos ended up with 38 copies of two
identical files, and why nothing could diverge.

So the org repo composes its own jobs in `.github/workflows/ci.yml`, and shares only the *steps* that are
genuinely repetitive, as composite actions:

| `.github/actions/` | What it does |
| --- | --- |
| `setup-env` | fetches the base branch, installs Bun, caches and installs from `bun.lock`, restores the Turborepo cache. Inputs: `bun-version`, `frozen-lockfile`, `base-ref`, `turbo-cache` |
| `save-cache` | writes the Turborepo cache; last step of a job with `if: always()` |

Checkout stays in the job, because a local action cannot run before the repo is checked out.

To customise CI, in order of preference:

1. **One workspace, different behaviour for a task** — it is that workspace's `package.json` script and its
   `turbo.json` inputs. `turbo run test` runs whatever `test` means there; a workspace that defines no `test`
   is simply skipped.
2. **One workspace, extra CI** — add a job to `.github/workflows/ci.yml` (or a new workflow file with a
   `paths:` filter) with `actions/checkout`, `./.github/actions/setup-env`, your command, and
   `./.github/actions/save-cache`. A package's own job never touches anyone else's.
3. **A whole different pipeline** — write the workflow. Nothing is imported; the two actions above are the
   only prefab, and a job can skip them entirely.

Product repos (separate repositories) still call the org `bun-ci.yml` when they want the zero-config version;
that reusable workflow is a convenience for them, not a constraint on this repo.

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
