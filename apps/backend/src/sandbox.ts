/**
 * Sandbox-mode session control plane. Each terminal session is a Vercel
 * Sandbox microVM running docker/terminal-server.ts; Postgres
 * (terminal_sessions) holds metadata, the sandbox holds runtime state.
 *
 * Uses the REST client in sandbox-api.ts — the official SDK can't run on
 * Bun (undici `Dispatcher1Wrapper` is missing from Bun's vendored undici).
 */
import { mintAttachToken } from "./attach-token";
import { allowedOriginEnv, attachTokenSecret } from "./config";
import {
  createSandbox as apiCreateSandbox,
  deleteSandbox as apiDeleteSandbox,
  domain,
  getSandbox,
  runCommand,
  type SandboxSession,
} from "./sandbox-api";

const TERM_PORT = 3100;
/** Hard backstop on a session's lifetime; the in-sandbox idle TTL exits sooner. */
const SANDBOX_TIMEOUT_MS = 60 * 60 * 1000;
const HEALTH_WINDOW_MS = 15_000;
const RUNNER_IMAGE =
  process.env.SANDBOX_RUNNER_IMAGE ?? "vercel/sandbox/universal";

export const sandboxName = (sessionId: string) => `suparex-${sessionId}`;

function wsBase(httpBase: string): string {
  return httpBase.replace(/^http/, "ws");
}

async function startTerminalServer(session: SandboxSession): Promise<void> {
  await runCommand(session.sessionId, {
    command: "bun",
    args: ["/opt/suparex/terminal-server.ts"],
    cwd: "/workspace/app",
  });
}

async function healthy(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function createSandbox(
  sessionId: string,
  ownerId: string,
): Promise<void> {
  const session = await apiCreateSandbox({
    name: sandboxName(sessionId),
    image: RUNNER_IMAGE,
    ports: [TERM_PORT],
    timeout: SANDBOX_TIMEOUT_MS,
    vcpus: 1,
    persistent: true,
    env: {
      SESSION_ID: sessionId,
      OWNER_ID: ownerId,
      ATTACH_TOKEN_SECRET: attachTokenSecret(),
      ALLOWED_ORIGINS: allowedOriginEnv(),
      IDLE_TTL_MS: "900000",
      TERM_PORT: String(TERM_PORT),
    },
    tags: { app: "suparex" },
  });
  await startTerminalServer(session);
}

/**
 * Resume the session's sandbox, ensure the terminal server is up, and return
 * the wss:// URL the browser should connect to (signed attach token included).
 */
export async function attachTarget(
  sessionId: string,
  userId: string,
  canDrive: boolean,
): Promise<string> {
  const session = await getSandbox(sandboxName(sessionId), true);
  const base = domain(session.routes, TERM_PORT);
  if (!(await healthy(base))) {
    await startTerminalServer(session);
    const deadline = Date.now() + HEALTH_WINDOW_MS;
    while (Date.now() < deadline && !(await healthy(base))) {
      await sleep(500);
    }
    if (!(await healthy(base))) {
      throw new Error("terminal server failed to start");
    }
  }
  const token = await mintAttachToken(
    { sid: sessionId, uid: userId, drv: canDrive },
    attachTokenSecret(),
  );
  return `${wsBase(base)}/ws?token=${token}`;
}

/** End: delete the sandbox and its snapshots outright. */
export async function deleteSandbox(sessionId: string): Promise<void> {
  try {
    await apiDeleteSandbox(sandboxName(sessionId));
  } catch (err) {
    console.error(`delete sandbox ${sessionId}:`, err);
  }
}

/** Revoke: tell the in-sandbox server to drop non-owner attachments now. */
export async function revokeSpectators(sessionId: string): Promise<void> {
  try {
    const session = await getSandbox(sandboxName(sessionId));
    const token = await mintAttachToken(
      { sid: sessionId, uid: "control", drv: false, ctl: true },
      attachTokenSecret(),
    );
    await fetch(`${domain(session.routes, TERM_PORT)}/control/visibility`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ visibility: "private" }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (err) {
    console.error(`revoke spectators ${sessionId}:`, err);
  }
}
