# suparex collaborative terminal plan

## First experience

Two teammates sign in, open the same workspace, and run independent shells side
by side. Each person arranges their own panes. A shell stays private until its
owner shares a live read-only view. A teammate can follow that view and see who
is watching. Refreshing the page reattaches to the same running shell while its
runtime is alive.

## Pilot scope

- Each session runs in an isolated Linux shell with its own checkout of a
  sample repository. Use it to run a dev server and tests. The pilot uses
  independent checkouts and live spectating.
- Sharing is explicit and read-only. The owner can see who's watching and
  revoke the share at any time. Revoking access disconnects active viewers
  immediately.
- Keep the shell alive for 15 minutes after the last browser disconnects. A
  browser can reattach to the same process during that window. Show the expiry
  when a session is disconnected and an expired state once the shell stops.

## Architecture

| Area | Proposed design |
| --- | --- |
| Browser | Keep TanStack Start, React, and Tailwind. Put one xterm.js instance in each resizable pane. Each pane points at a session ID and each user's layout is independent. Provide keyboard split, focus, and zoom controls. |
| Identity and storage | Use Supabase Auth with email/password as the first provider and invite-only workspaces. Use the same cookie-based SSR flow against local and hosted Supabase. Apply row-level security to workspace and session data. |
| Terminal runtime | Use Elysia for session operations and WebSocket authorization. Prototype Bun's native PTY in an isolated Linux runner. Give each session its own shell and filesystem in the first team pilot. Keep platform credentials outside the runner and bound CPU, memory, runtime, and network access. Evaluate Cloudflare Sandboxes as a managed runner option. |
| Terminal stream | Start with one WebSocket per attached session in each browser. Verify identity, origin, membership, and session permissions on attach. Recheck access during long-lived connections and close revoked viewers. The server grants one connection input and resize permission. Spectators render the driver's terminal dimensions within their own layout. |
| Reconnect | Keep bounded terminal replay in the runtime. Test reattaching during an active full-screen program, and use a screen snapshot or a fresh baseline when the replay window is insufficient. Show an ended or expired state if the shell is gone. |
| Collaboration | Use a private Supabase Realtime channel per workspace. Presence carries online state and focus on shared panes. Broadcast can notify clients about persisted share and session changes. Display the driver from server-authorized session state. |

Postgres holds metadata and layouts. Terminal output stays in bounded runtime
memory for the MVP. A closed pane detaches its local view. Ending a session stops
its process and removes access for viewers. Splitting creates a new session by
default.

## Supabase data model

| Table | Key fields and purpose |
| --- | --- |
| `auth.users` | Supabase-managed account and credentials. Its UUID identifies the user throughout the app. |
| `profiles` | `id` references `auth.users.id`. Store `display_name`, `avatar_url`, and optionally `avatar_color` for teammate markers. |
| `workspaces` | `id`, `name`, `created_at`. Creating a workspace also creates its owner membership in the same transaction. |
| `workspace_members` | Unique `(workspace_id, user_id)`. Store the `owner` or `member` role and `joined_at`. This is the source of workspace permissions. |
| `workspace_invites` | `id`, `workspace_id`, `invited_email`, `invited_by`, `token_hash`, `expires_at`, `accepted_at`, `revoked_at`. Redeem once in a transaction using the verified account email. Keep token hashes server-side. |
| `terminal_sessions` | `id`, `workspace_id`, `owner_id`, `title`, `visibility` (`private` or `workspace`), `status`, `created_at`, `ended_at`. Session lifecycle fields are written by the backend. |
| `workspace_layouts` | One row per `(workspace_id, user_id)`. Store a versioned `layout` JSONB document with split directions, sizes, and pane leaves referencing session IDs. |

A terminal session is the running shell. A pane is a view of that session in a
user's layout. Closing a pane updates the layout. Ending a session is a separate
server action. Ignore inaccessible or expired pane references when restoring a
layout. Store terminal output, input ownership, and sandbox routing state in the
runtime for the MVP. Online and focused-pane markers belong in private Realtime
Presence.

Row-level security limits workspace data to current members, layouts to their
owners, and private session metadata to its session owner. Current workspace
members can see sessions explicitly shared with the workspace. Elysia checks
those same permissions when attaching a socket and enforces input and resize
privileges on the live connection.

## Local Supabase Auth

- Initialize a root `supabase/` project and check in its config and SQL
  migrations. Start Auth, Postgres, and Realtime with `supabase start`, then run
  the apps with `bun dev`. Both apps use the local project URL and publishable
  key from `supabase status`. The default project URL is `http://127.0.0.1:54321`.
- Use regular Supabase email/password sign-in for the initial local and hosted
  flow. Configure the local site URL and allowed callbacks for the web origin
  at `http://127.0.0.1:3000`. GitHub OAuth can be added as a second provider.
- Provision login-capable fixture accounts using the local Auth Admin API from
  a development-only script. Create two workspace members and a third account
  outside the workspace. Use the local secret key server-side for provisioning.
  Test confirmation and recovery emails through local Mailpit at
  `http://127.0.0.1:54324`.
- TanStack Start uses `@supabase/ssr` for the cookie-backed session. Elysia
  verifies the Supabase user before granting terminal access. Local tokens are
  verified against the local Supabase project, and hosted tokens against the
  corresponding hosted project.

## Interaction ideas

- **Follow a teammate.** Select an avatar to jump to the session they shared.
  Their active-pane marker tracks focus. A second click returns to your layout.
- **Command palette and workspace presets.** Use named layouts such as Build,
  Test, and Logs. Palette actions handle split, focus, zoom, and switching views.
- **View Transitions** can animate split and zoom with a reduced-motion fallback.
  Try HTML-in-Canvas as a feature-detected, zoomable overview of pane cards and
  avatar positions in Chrome. Keep raw terminal content outside the overview.
- **WebMCP** can expose the same scoped app actions, such as listing visible
  panes, focusing a pane, and showing its status. Keep shell input and raw
  terminal output outside the initial tool set. Chrome currently documents an
  origin trial, and the imperative API uses `document.modelContext`.

## Decisions to validate

- Choose the production runner after verifying shell startup, reconnect,
  resize, and output bursts with a real PTY.
- Revisit private repository access, recovery after a runtime restart, and
  browser experiments after the terminal loop works.

## Implementation sequence

See [the task checklist](todo.md). The pilot passes when two users sign in
through local Supabase, run commands in independent panes, and share a live
read-only view. The owner sees who's watching, and reloading a browser reattaches
without interrupting the running command. An authenticated non-member is denied
access, and revoking the share disconnects any active spectators.

## References

- [Bun PTY](https://bun.com/docs/runtime/child-process#terminal-pty-support), [Elysia WebSocket](https://elysiajs.com/patterns/websocket), [xterm.js flow control](https://xtermjs.org/docs/guides/flowcontrol/), and [Cloudflare browser terminals](https://developers.cloudflare.com/sandbox/commands/open-a-terminal-in-the-browser/)
- [Supabase SSR](https://supabase.com/docs/guides/auth/server-side/creating-a-client), [local CLI setup](https://supabase.com/docs/guides/local-development/cli/getting-started), [local Auth testing](https://supabase.com/docs/guides/auth/testing-auth-flows), and [Auth Admin user creation](https://supabase.com/docs/reference/javascript/auth-admin-createuser)
- [Supabase user management](https://supabase.com/docs/guides/auth/managing-user-data), [row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security), [Presence](https://supabase.com/docs/guides/realtime/presence), and [Realtime authorization](https://supabase.com/docs/guides/realtime/authorization)
- [HTML-in-Canvas](https://developer.chrome.com/blog/html-in-canvas), [WebMCP](https://developer.chrome.com/docs/ai/webmcp), [WebMCP API updates](https://developer.chrome.com/docs/ai/webmcp/updates), and [View Transitions](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API)
