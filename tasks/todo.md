# suparex implementation checklist

## 1. Prove the terminal loop

- [x] Render two xterm.js panes in `apps/web`, backed by independent PTYs in a
  local Linux sandbox via `apps/backend`. Verify that changing directory or
  interrupting a command in one pane leaves the other pane's process and state
  intact.
- [~] Verify resizing, idle expiry, and disconnect/reconnect with a running
  full-screen program. Show the 15-minute expiry after the last browser
  disconnects and verify that reconnecting within that window restores the same
  shell. Check that large output cannot grow buffering unbounded.
  (Resize + reattach + 256KB bounded replay verified via `scripts/ws-test.ts`.
  Not yet checked: full-screen program redraw on reattach, observing the
  15-minute timer actually fire.)

## 2. Add a private workspace

- [~] Set up local Supabase, schema migrations, and fixture accounts via the
  Auth Admin API. Verify sign-in, sign-out, and page refresh against the local
  stack from two separate browser contexts. Test a confirmation or recovery
  email in Mailpit.
  (All verified except the Mailpit email — fixture users are pre-confirmed.)
- [~] Add Supabase sign-in, workspace invites, and per-user saved layouts.
  Verify a returning user sees their own layout and an authenticated non-member
  cannot read workspace rows or attach a terminal socket.
  (Sign-in + non-member denial verified via `scripts/collab-test.ts`.
  Not yet built: invites flow, saved layouts.)
- [x] Move arbitrary command execution into the chosen isolated runner before
  opening access to teammates. Verify that sessions lack access to platform
  credentials and each other's filesystems. Run a dev server and tests using
  separate checkouts of the sample repository.

## 3. Share a session

- [x] Let a session owner share and revoke a read-only view. Verify in two
  authenticated browser contexts that the owner sees who's watching, the
  spectator sees live output without input or resize permission, and revocation
  disconnects the spectator immediately.
- [ ] Add workspace and pane presence. Verify join, leave, and focus markers
  without exposing which private pane someone has open.

## 4. Polish the pilot

- [ ] Add keyboard split, focus, zoom, and a follow action. Verify the core
  workflow with optional browser features disabled.
- [~] Prototype the HTML-in-Canvas overview and WebMCP pane controls separately.
  Verify the overview falls back to usable DOM and tools respect session access.
  (DOM version shipped: Overview button → bento grid of live `TerminalTile`
  attaches, hero 2×2 for the latest shell, View Transitions morph via
  `view-transition-name: pane-<id>`, Esc/click to return; own panes resume the
  same session id on zoom-back. Canvas rasterization + WebMCP still open.)
