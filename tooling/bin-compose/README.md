# compose-run

The one entry point for a product's docker compose files. It splits "which profiles" from "which compose command" correctly,
which a `sh -c` one-liner in `package.json` cannot do.

```json
{
  "scripts": {
    "dev": "dotenv -e .env -- compose-run --file docker-compose.dev.yml",
    "dev:filter": "dotenv -e .env -- compose-run --file docker-compose.dev.yml --require-profile",
    "dev:down": "compose-run --file docker-compose.dev.yml down",
    "dev:logs": "compose-run --file docker-compose.dev.yml logs -f"
  }
}
```

```bash
bun run dev                      # profile `all`, then `up --watch`
bun run dev:filter api web       # only those profiles
bun run dev:filter api up --build
bun run dev down
```

Options: `--file <name>` (required), `--dir <path>` (default: `infra/docker/compose`, `docker/compose`, then the project root),
`--require-profile`, `--default "<args>"` (the command when none is given; default `up --watch`).
See the header of `src/compose-run.ts` for the reasoning behind each rule.
