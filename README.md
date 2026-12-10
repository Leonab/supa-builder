# suparex

A small TypeScript playground with two Bun workspaces and one root `bun.lock`.
Turborepo runs tasks across both apps. Both use strict TypeScript, and Biome
handles linting and formatting.

## Run locally

Install Bun 1.4.5 or later, then run from the repository root:

```sh
bun install
bun dev
```

- `apps/web` runs React and TanStack Start on Vite with Tailwind CSS. Open
  [127.0.0.1:3000](http://127.0.0.1:3000) to see the API response.
- `apps/backend` runs Elysia on Bun. Its
  [`GET /api/hello`](http://127.0.0.1:3001/api/hello) endpoint returns data from memory.

The web app calls the API from its TanStack Start route loader and displays the
formatted JSON. Reload the page to fetch the response again.

## Root commands

| Command               | What it does                                         |
| --------------------- | ---------------------------------------------------- |
| `bun dev`             | Starts both apps in watch mode.                      |
| `bun run build`       | Builds both apps into their own `dist/` directories. |
| `bun run lint`        | Checks lint rules and formatting with Biome.         |
| `bun run check-types` | Runs strict TypeScript checks for both apps.         |
| `bun run format`      | Formats source and config files with Biome.          |

## Tools to consider later

- **mise** for managing tool versions and local tasks.
- **GitHub Actions** for running the root checks and build in CI.
- **Beads** for persistent task tracking.
