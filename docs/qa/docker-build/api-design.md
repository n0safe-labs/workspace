# Q&A — Docker Build: Context Model

> **Module**: docker-build
> **Category**: api-design
> **Last updated**: 2026-11-12

---

## Which root is the Docker build context?

**Q**: Every compose `context:` resolved to the superproject root (`v3/`), where the install uses the superproject `package.json`/`bun.lock` (no `catalogs`, no product workspaces), while the copied tree contains product manifests that need `catalog:build` and `@n0safe-labs/*`. Which context should the Docker builds use?

**A**: Product root — `context:` points at `products/internal/deployer` for every compose file, and the `products/internal/deployer/` prefix is stripped from all Dockerfile `COPY`/`ADD` paths.

**Rationale** (from the offered options): matches `v3/package.json`'s "products are separate repos mounted under `products/`" model, the product's own `package.json`/`bun.lock`/catalogs/`vendor` tree, and the Dockerfile TODO. The rejected alternatives were merging the product workspaces + catalogs into the superproject root manifest (couples the root lock to one product) and patching only the dev profile (leaves prod/supervised compose broken).

---
