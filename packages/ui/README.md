# @n0safe-labs/ui

Repo-wide React component library (shadcn `radix-mira`, Tailwind v4). Consumed by every product.

**Rule:** this package must never import from `products/**` (no `@deployer/*`, no `@agent-platform/*`).

## What is shared here

| Path                                                | Content                                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `components/shadcn/*`                               | shadcn primitives (button, dialog, sidebar, table, accordion, alert-dialog, toggle-group, ...) |
| `components/atomics/*`                              | small generic atoms/molecules                                                                  |
| `components/data-table/*`                           | TanStack-table based data table                                                                |
| `components/theme-provider`, `calendar-date-picker` | generic providers/inputs                                                                       |
| `hooks/*`, `lib/utils`                              | `useIsMobile`, `cn`                                                                            |
| `styles/globals.css`                                | Deployer-flavoured Tailwind v4 theme tokens (import it from an app, or keep your own tokens)   |

Import as `@n0safe-labs/ui/components/shadcn/button`, `@n0safe-labs/ui/lib/utils`, ...
Packages export built output (`dist/`, build with `bun run build`). Vite/Vitest apps can alias `@n0safe-labs/ui` to `packages/ui/src`
(agent-platform does, see its `vite.config.ts` + `tsconfig.json`).

## What stays product-owned

- Deployer: setup wizard -> `products/internal/deployer/packages/ui` (`@deployer/ui/components/setup/*`).
- agent-platform: chat/session components (`components/shadcn/{bubble,message,trace,marker,message-scroller,collapsible}`,
  `session/`, `platforms/`, ...), its `sonner` wrapper (theme comes from its own `lib/theme`), and its theme tokens in `src/styles.css`.

## Provenance

Base = Deployer's UI. Merged in from agent-platform: `accordion`, `alert-dialog`, `toggle-group` (kept in nova formatting;
run `bun fmt` on them). Note: Deployer's primitives are the `radix-mira` style (denser, `rounded-md`), agent-platform's were
`radix-nova` (`rounded-lg`, `text-sm`); the exported APIs and variant names are identical, only visuals differ.
