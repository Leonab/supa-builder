# suparex — working decisions

Collaborative terminal workspace: private shells in resizable browser panes,
explicit read-only sharing, spectator presence. Plan: `tasks/plan.md`,
checklist: `tasks/todo.md`.

## Decisions (2026-12-10)

- **Runner**: one Docker container per terminal session on local Docker
  Desktop. Backend spawns `docker run -it` under a Bun.spawn PTY — the Docker
  CLI forwards window resizes over the attached TTY. Cloudflare Sandbox stays
  the managed option to evaluate later.
- **Session image**: a tiny fixture app is baked into the image at
  `/workspace/app` instead of cloning a repo at session start. Every
  container gets its own copy for free; dev server and tests work
  immediately. Real repo checkout is deferred with private-repo access.
- **Pilot scope**: local only. Verified with two browser contexts on this
  machine. No deployment.
- **Parallel start**: terminal loop (xterm.js ↔ WS ↔ docker PTY) on a
  throwaway route while Supabase auth scaffolding lands in parallel.
- **Supabase CLI**: managed by mise (`mise.toml` `[tools]`), not brew.
- **Fun layer, in scope**: follow-a-teammate with presence, HTML-in-Canvas
  overview, View Transitions (with reduced-motion fallback). WebMCP and
  command palette presets are deferred.
- **Vibe**: sleek multiplayer tool — dark, Linear/Figma-style polish.
  Restraint over arcade/retro.

## Repo layout

- `apps/web` — TanStack Start + React 19 + Tailwind 4 (Vite), port 3000.
- `apps/backend` — Elysia on Bun, port 3001.
- `docker/` — session runner image (`suparex-runner`) and fixture app.
- `supabase/` — local Supabase project config and migrations.
- `tasks/` — plan and checklist (source of truth for scope).

## Commands

| Command                                                  | What it does                          |
| -------------------------------------------------------- | ------------------------------------- |
| `bun install`                                            | Install workspace deps.               |
| `bun dev`                                                | Run both apps in watch mode (turbo).  |
| `bun run build` / `bun run lint` / `bun run check-types` | Build, Biome check, strict TS.        |
| `docker build -t suparex-runner docker/`                 | Rebuild the session image.            |
| `supabase start` / `supabase db reset`                   | Local stack + rerun migrations.       |
| `bun scripts/provision-fixtures.ts`                      | Seed accounts: ada/grace members, eve outsider. |
| `bun scripts/collab-test.ts`                             | Pilot smoke test (share/spectate/revoke/deny). |

## Notes for agents

- Terminal output lives in bounded runtime memory (per-session replay
  buffer), not Postgres. Postgres stores metadata and layouts only.
- Sharing is always explicit and read-only; revoking must disconnect active
  viewers immediately.
- Keep platform credentials out of session containers.

# Agent instructions

- Start with the README and check `git status`. Preserve other people’s edits and keep changes scoped to the request.
- Use `mise install` to install the pinned local tools, then `bun install` for project dependencies. Use the root Bun scripts and Biome for linting and formatting.
- Keep `apps/web` and `apps/backend` independently runnable. The web app talks to the backend over HTTP. Put types or schemas in `packages/contracts` when both apps need them.
- Keep routes thin. Validate inputs at the boundary, return predictable errors, and keep credentials in server-side environment variables.
- Reuse existing code and framework features. Ask before adding dependencies or new tests. Prefer a small working slice over speculative abstractions.
- Before handing off, run the relevant lint, type, and build checks, run existing tests where applicable, and smoke-test the changed flow. Say what you verified and what remains unverified.
