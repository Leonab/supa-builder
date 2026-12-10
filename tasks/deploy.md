# Deploying suparex to Vercel

Source: Vercel docs (TanStack Start, Services, Functions/WebSockets, Sandbox SDK)
+ SDK source, 2026-12-10. Decision: **in-sandbox terminal server** — each
session is a Vercel Sandbox microVM running `docker/terminal-server.ts`.

## What fits where

| Component | Target | Status |
| --- | --- | --- |
| `apps/web` (TanStack Start + React 19 + Tailwind 4) | Vercel project, `web` service | Done: `nitro` plugin added, Nitro `.output` builds |
| `apps/backend` HTTP API (Elysia) | Same project, `api` service, Bun runtime (`bunVersion: 1.4.x`, entrypoint `src/server.ts`) | Done: control plane refactored |
| Terminal data plane (WS fan-out, replay, driver election, PTY) | Inside each session's sandbox via `docker/terminal-server.ts` on `sandbox.domain(3100)` | Done: implemented + verified in local Docker |
| Session runner (`docker run -it`) | `docker/` image pushed to Vercel Container Registry; sandbox starts `bun /opt/suparex/terminal-server.ts` | Image builds; VCR push pending |
| Supabase | Hosted project (Marketplace or manual) | Pending: `supabase db push` + env vars |

## Why Functions can't host the terminal plane

- Function max duration (300s Hobby / 800s Pro) kills every WebSocket on it.
- No Docker daemon in Functions.
- `SessionManager` keeps replay/attachments/driver state in memory; reconnects
  can hit a different instance. Moving the terminal server into the sandbox
  keeps that state next to the PTY it serves.

## How it works now

1. `POST /api/sessions` → row in `terminal_sessions`, then
   `Sandbox.create({ name: suparex-<id>, ports: [3100], timeout: 1h, persistent })`
   + detached `bun /opt/suparex/terminal-server.ts` (via `sandbox-api.ts`).
2. `POST /api/sessions/:id/attach` → authz → `GET /v2/sandboxes/:name?resume=true`
   → health-check `https://<subdomain>.vercel.run/health` (starts server if
   down) → mint HMAC attach token → return `wss://<subdomain>.vercel.run/ws?token=`.
3. Browser connects to the sandbox domain directly. In-sandbox server: PTY
   `bash -l`, 256KB replay, owner-only driver election, spectator read-only,
   15-min idle TTL → process exits (sandbox bills ~idle CPU until its timeout).
4. Share revoke → `POST /control/visibility` (control-signed token) → server
   drops non-owner attachments immediately. `DELETE` → `sandbox.delete()`.

Token format (keep in sync between `attach-token.ts` and `terminal-server.ts`):
`base64url({sid,uid,drv,ctl?,exp}).base64url(hmac-sha256)`.

## vercel.json (root, written)

```jsonc
{
  "bunVersion": "1.4.x",
  "services": {
    "web": { "root": "apps/web", "bindings": [ { "type": "service", "service": "api", "format": "url", "env": "API_INTERNAL_URL" } ] },
    "api": { "root": "apps/backend", "entrypoint": "src/server.ts" }
  },
  "rewrites": [
    { "source": "/api/(.*)", "destination": { "service": "api" } },
    { "source": "/(.*)", "destination": { "service": "web" } }
  ]
}
```

## ⚠️ `@vercel/sandbox` doesn't run on Bun

`import { Sandbox }` throws under Bun 1.4.5 (locally and presumably on Vercel's
Bun runtime): it needs `undici`'s `Dispatcher1Wrapper`, which Bun's vendored
`undici` lacks even with npm undici installed. `apps/backend/src/sandbox-api.ts`
is a ~150-line REST client mirroring the SDK's API surface (create/get+cmd/
delete/routes). If we later want the real SDK, move the control plane to a
Node-runtime service.

## Environment variables

| Where | Vars |
| --- | --- |
| `web` service | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_URL=/api` |
| `api` service | `RUNNER_MODE=sandbox`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `WEB_ORIGIN` (prod domain), `ATTACH_TOKEN_SECRET`, `SANDBOX_RUNNER_IMAGE` (VCR ref), `VERCEL_OIDC_TOKEN` (auto on Vercel) |
| Local sandbox dev | `vercel link` + `vercel env pull` for `VERCEL_OIDC_TOKEN`, or `VERCEL_TOKEN`/`VERCEL_TEAM_ID`/`VERCEL_PROJECT_ID` |

Local dev is unchanged (`RUNNER_MODE` unset → local docker path, `bun dev`).

## Before first deploy

1. Push runner image to Vercel Container Registry; set `SANDBOX_RUNNER_IMAGE`.
   Build context: `docker/` (includes `terminal-server.ts`).
2. Hosted Supabase project + `supabase db push` + env vars; Site URL/redirects
   for the prod domain. Sandbox region near the Supabase region.
3. `vercel link`, `vercel env pull`, `vercel` for a preview; verify:
   sign-in → create session → attach → type → second browser spectates →
   revoke disconnects → `DELETE` cleans the sandbox.
4. Watch sandbox spend (Active CPU + provisioned memory; stopped = $0).

## Known gaps / open questions

- `GET /api/sessions` in sandbox mode returns `watchers: 0`, `expiresAt: null`
  (state lives in-sandbox). If the UI needs live counts, poll `/health` or
  surface through Realtime.
- Sandbox hard-timeout is 1h (`SANDBOX_TIMEOUT_MS`); attach resumes from the
  persistent snapshot. Longer sessions need `extend-timeout` calls.
- Service build settings (install/build commands) may need adjusting on first
  deploy — Bun preset detection with a workspace `bun.lock` at repo root is
  unverified.
- `Elysia().listen()` must be detected as `Bun.serve()` by the preset — verify
  on first deploy; fallback is exporting `Bun.serve({fetch: app.fetch})`.

## Verified locally

`lint`, `check-types`, `build` clean; backend boots + serves; terminal-server
in the runner image: health, token auth (wrong session rejected), driver input
runs (`echo 42`), spectator input ignored, watcher counts, `/control/visibility`
revocation disconnects immediately, idle TTL exits. **Unverified:** anything
touching real Vercel (OIDC auth, sandbox create/resume, domain routing, Nitro
preset, service bindings).
