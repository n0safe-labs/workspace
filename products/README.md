# Products

Each directory `products/<category>/<product>/` is a self-contained product root (it becomes its own git repo,
mounted here as a submodule). Products need the org (`packages/`, `tooling/` at the repo root); the org never
needs a product. See [`../ARCHITECTURE.md`](../ARCHITECTURE.md).

```text
products/internal/deployer/         # own package.json (catalogs, workspaces), bun.lock, turbo.json, CI, Docker
products/internal/agent-platform/   # own package.json (workspaces + external org link), Docker
```

Run a product from its own directory (`cd products/internal/deployer && bun install`).
