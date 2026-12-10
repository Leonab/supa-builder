# Deploying suparex to Vercel

Source: Vercel docs (TanStack Start, Services, Functions/WebSockets, Sandbox SDK),
2026-12-10. This doc is the deployment plan; update it as decisions land.

## What fits where

| Component | Target | Notes |
| --- | --- | --- |
| `apps/web` (TanStack Start + React 19 + Tailwind 4) | Vercel project, auto-detected | Add the `nitro` Vite plugin (`bun add nitro`, `nitro()` in `vite.config.ts`). Vercel Functions + Fluid compute by default. |
| `apps/backend` HTTP API (Elysia: session CRUD, auth, sharing) | Same project, second Vercel Service on the Bun runtime | Stateless already — all durable data is in Postgres. Elysia is a supported backend framework. |
| Terminal data plane (WS fan-out, replay buffer, driver election, PTY) | **Runs inside Vercel Sandbox microVMs**, one per session | See "Terminal plane" below. Cannot run in a Vercel Function (see "Why not"). |
| Session runner (`docker run suparex-runner`) | Replaced by Vercel Sandbox | Each session = one sandbox created from our runner image via Vercel Container Registry, or the universal image + `writeFiles`/clone. |
| Supabase (auth, Postgres, Realtime presence) | Hosted Supabase project | Marketplace integration or manual; same `@supabase/ssr` flow. Push `supabase/migrations` to the hosted project. |

## Why not Functions for the terminal plane

- Function max duration: 300s (Hobby), 800s (Pro), 1800s extended beta — every
  WebSocket is killed when the function hits it. Terminal sessions must outlive
  that.
- No Docker daemon in Functions — `Bun.spawn(["docker", "run", "-it", ...])`
  cannot run there.
- Session state (replay buffer, attachments, driver election, idle timers) is
  in-memory in `SessionManager`. Reconnects can land on a different function
  instance, so this state would have to move to Redis and the whole fan-out
  rebuilt — strictly worse than keeping it next to the PTY.

## Terminal plane: run the terminal server inside the sandbox

Keep today's architecture, change where it runs:

1. `POST /api/sessions` (Elysia on Vercel) → `Sandbox.create({ image, ports: [TERM_PORT], timeout: 15 * 60 * 1000, persistent: true })`, then start the
   terminal server inside the sandbox via `runCommand({ detached: true })`.
2. The in-sandbox server does exactly what `sessions.ts` does now: spawn a PTY
   (Bun or node-pty), hold the bounded replay buffer, accept WS attaches, elect
   the owner as driver, serve spectators read-only, run the 15-min idle timer.
   When the timer fires it exits; the backend calls `sandbox.stop()`.
3. Expose the server with `sandbox.domain(TERM_PORT)` → public wss URL. The
   backend mints a short-lived signed attach token (session id, user id,
   driver-capable flag) that the in-sandbox server verifies on upgrade. The
   browser connects directly to the sandbox domain — never through a Function.
4. Idle/stop: `sandbox.stop()` ends CPU+memory billing. Persistent sandboxes
   auto-snapshot on stop and resume on next `Sandbox.get()`/`openInteractive()`,
   which upgrades today's "reattach within 15 minutes" to "resume later".

Spike shortcut: `sandbox.openInteractive()` returns a WS URL + token to a
controller-hosted PTY — useful to prove the browser↔sandbox loop before the
in-sandbox server exists, but it has no fan-out, replay, driver election, or
per-user authz, and the token is a master credential. Not the sharing model.

## vercel.json (project root)

```jsonc
{
  "services": {
    "web": {
      "root": "apps/web",
      "bindings": [
        { "type": "service", "service": "api", "format": "url", "env": "API_INTERNAL_URL" }
      ]
    },
    "api": {
      "root": "apps/backend"
    }
  },
  "rewrites": [
    { "source": "/api/(.*)", "destination": { "service": "api" } },
    { "source": "/(.*)", "destination": { "service": "web" } }
  ]
}
```

- Terminal WS traffic goes browser → sandbox domain directly, so no top-level
  rewrite for `/ws`.
- Binding gives server-side code a private URL; browser-side code uses the
  same-origin `/api` path (works in previews too).

## Code changes needed

- `apps/web`: add `nitro` + `nitro()` plugin; replace hardcoded
  `http://127.0.0.1:3001` / `ws://127.0.0.1:3001` with `VITE_API_URL`
  (default `/api`) and `VITE_WS_BASE`.
- `apps/backend`: export the Elysia app/`Bun.serve` server for the Bun function
  runtime instead of unconditional `.listen()`; make `WEB_ORIGIN` env-driven
  (`VERCEL_URL` + prod domain); replace `Bun.spawn docker run` in
  `SessionManager.create` with `Sandbox.create` + sandbox-server bootstrap;
  mint attach tokens.
- `docker/` runner image → push to Vercel Container Registry (or fold fixture
  app into a custom sandbox image). Sandbox can also run Docker inside it if we
  ever need nested containers — not required for the pilot.
- Move the attach/replay/election logic from `sessions.ts` into a small
  `terminal-server` package/script shipped inside the runner image.
- Supabase: hosted project, `supabase db push`, set env vars (below).

## Environment variables

| Where | Vars |
| --- | --- |
| `web` service | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_URL=/api` |
| `api` service | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `WEB_ORIGIN`, `ATTACH_TOKEN_SECRET` |
| Sandbox SDK | `VERCEL_OIDC_TOKEN` automatic in deployments; `vercel link` + `vercel env pull` locally |

## Deploy + keep running

- Git integration → preview per PR, `main` → production. All services ship
  atomically (skew protection). Rollback is one click/CLI command.
- `vercel dev` runs all services locally with bindings injected.
- Functions: Fluid compute, single region near the Supabase region.
- Sandboxes: billed on Active CPU + provisioned memory; `stop()` ends charges.
  Idle auto-snapshot means "keep it running" costs ~nothing between uses.
  Watch spend via the Sandboxes dashboard / Observability alerts.
- Health: `/api/hello` works as a readiness check; terminal-server inside the
  sandbox needs its own liveness (backend polls or sandbox lifecycle webhooks).

## Open decisions

1. **Terminal plane**: in-sandbox server (recommended, preserves sharing model)
   vs. keeping today's backend on an external always-on host (Fly/Railway/VM)
   with frontend on Vercel — least code change, splits the deployment.
2. Runner image: custom image in Vercel Container Registry vs. universal image
   + bootstrap script.
3. Sandbox session length: 15-min idle TTL (current) vs. longer with
   `extendTimeout` while attached.
