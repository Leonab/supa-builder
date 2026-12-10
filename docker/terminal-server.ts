/**
 * suparex terminal server — runs INSIDE a session's Vercel Sandbox.
 *
 * One process per session: spawns the login-shell PTY, keeps a bounded replay
 * buffer, fans output out to attached browser sockets, elects the owner's
 * connection as driver, serves spectators read-only, and exits after the idle
 * TTL once the last browser disconnects.
 *
 * Attach token format (verified here, minted by apps/backend):
 *   base64url({sid, uid, drv, ctl?, exp}).base64url(hmac-sha256(payload))
 *
 * Env: SESSION_ID, OWNER_ID, ATTACH_TOKEN_SECRET, TERM_PORT, IDLE_TTL_MS,
 * ALLOWED_ORIGINS (comma-separated; empty allows any origin), TERM_CWD.
 */

const PORT = Number(process.env.TERM_PORT ?? 3100);
const SESSION_ID = process.env.SESSION_ID ?? "";
const OWNER_ID = process.env.OWNER_ID ?? "";
const SECRET = process.env.ATTACH_TOKEN_SECRET ?? "";
const IDLE_TTL_MS = Number(process.env.IDLE_TTL_MS ?? 900_000);
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS ?? "").split(",").filter(Boolean),
);
const TERM_CWD = process.env.TERM_CWD ?? "/workspace/app";
const REPLAY_LIMIT = 256 * 1024;

interface Claims {
  sid: string;
  uid: string;
  drv: boolean;
  ctl?: boolean;
  exp: number;
}

const encoder = new TextEncoder();
let hmacKey: Promise<CryptoKey> | null = null;

function key(): Promise<CryptoKey> {
  hmacKey ??= crypto.subtle.importKey(
    "raw",
    encoder.encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return hmacKey;
}

async function verifyToken(token: string): Promise<Claims | null> {
  if (!SECRET) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      await key(),
      Buffer.from(sig, "base64url"),
      encoder.encode(payload),
    );
    if (!ok) return null;
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString(),
    ) as Claims;
    if (claims.sid !== SESSION_ID || claims.exp < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

// --- session state ----------------------------------------------------------

interface Attachment {
  claims: Claims;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

const replay = new Uint8Array(REPLAY_LIMIT);
let replayLength = 0;
const attachments = new Set<Attachment>();
let driver: Attachment | null = null;
let idleTimer: Timer | null = null;
let sessionStatus: "running" | "ended" = "running";

function appendReplay(chunk: Uint8Array) {
  const needed = replayLength + chunk.length;
  if (needed <= REPLAY_LIMIT) {
    replay.set(chunk, replayLength);
    replayLength = needed;
    return;
  }
  const keep = Math.max(0, REPLAY_LIMIT - chunk.length);
  replay.copyWithin(0, replayLength - keep, replayLength);
  replay.set(chunk.subarray(Math.max(0, chunk.length - REPLAY_LIMIT)), keep);
  replayLength = keep + Math.min(chunk.length, REPLAY_LIMIT);
}

function broadcast(message: unknown) {
  const data = JSON.stringify(message);
  for (const a of attachments) {
    try {
      a.send(data);
    } catch {}
  }
}

function electDriver() {
  if (driver && attachments.has(driver) && driver.claims.drv) return;
  driver = [...attachments].find((a) => a.claims.drv) ?? null;
}

function broadcastWatchers() {
  broadcast({ type: "watchers", count: attachments.size });
}

function attach(claims: Claims, ws: Attachment) {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  attachments.add(ws);
  electDriver();
  ws.send(
    JSON.stringify({
      type: "hello",
      sessionId: SESSION_ID,
      role: ws === driver ? "driver" : "spectator",
      watchers: attachments.size,
      ownerId: OWNER_ID,
    }),
  );
  if (replayLength > 0) ws.send(replay.subarray(0, replayLength));
  broadcastWatchers();
}

function detach(ws: Attachment) {
  attachments.delete(ws);
  if (driver === ws) {
    electDriver();
    driver?.send(JSON.stringify({ type: "role", role: "driver" }));
  }
  if (attachments.size === 0 && sessionStatus === "running") {
    idleTimer = setTimeout(() => process.exit(0), IDLE_TTL_MS);
  }
  broadcastWatchers();
}

function finish(exitCode: number | null = null) {
  if (sessionStatus !== "running") return;
  sessionStatus = "ended";
  broadcast({ type: "status", status: "ended", exitCode });
  for (const a of attachments) {
    try {
      a.close(1000, "ended");
    } catch {}
  }
  attachments.clear();
  setTimeout(() => process.exit(exitCode ?? 0), 100).unref();
}

/** Revocation: disconnect every non-driver-capable (spectator) attachment. */
function revokeSpectators() {
  for (const a of attachments) {
    if (a.claims.drv) continue;
    try {
      a.send(JSON.stringify({ type: "status", status: "ended", reason: "unshared" }));
      a.close(1000, "share revoked");
    } catch {}
    attachments.delete(a);
  }
  electDriver();
  broadcastWatchers();
}

// --- PTY --------------------------------------------------------------------

const proc = Bun.spawn(["bash", "-l"], {
  cwd: TERM_CWD,
  env: { ...process.env, TERM: process.env.TERM ?? "xterm-256color" },
  terminal: {
    cols: 80,
    rows: 24,
    data(_t, data) {
      const chunk =
        typeof data === "string"
          ? encoder.encode(data)
          : new Uint8Array(data);
      appendReplay(chunk);
      for (const a of attachments) {
        try {
          a.send(chunk);
        } catch {}
      }
    },
    exit(_t, code) {
      finish(code);
    },
  },
});

// --- HTTP + WS --------------------------------------------------------------

type WsData = { claims?: Claims; attachment?: Attachment };

Bun.serve<WsData>({
  port: PORT,
  async fetch(req, server) {
    const url = new URL(req.url);

    if (url.pathname === "/health") {
      return Response.json({
        sessionId: SESSION_ID,
        status: sessionStatus,
        watchers: attachments.size,
      });
    }

    const token =
      url.searchParams.get("token") ??
      req.headers.get("authorization")?.replace(/^bearer /i, "") ??
      "";
    const claims = token ? await verifyToken(token) : null;
    if (!claims) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }

    if (url.pathname === "/control/visibility" && req.method === "POST") {
      if (!claims.ctl) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      const body = (await req.json().catch(() => ({}))) as {
        visibility?: string;
      };
      if (body.visibility === "private") revokeSpectators();
      return Response.json({ ok: true });
    }

    if (url.pathname === "/ws") {
      const origin = req.headers.get("origin");
      if (
        origin &&
        ALLOWED_ORIGINS.size > 0 &&
        !ALLOWED_ORIGINS.has(origin)
      ) {
        return Response.json({ error: "origin not allowed" }, { status: 403 });
      }
      if (claims.ctl || sessionStatus !== "running") {
        return Response.json({ error: "session ended" }, { status: 410 });
      }
      if (server.upgrade(req, { data: { claims } satisfies WsData })) {
        return;
      }
      return Response.json({ error: "upgrade failed" }, { status: 400 });
    }

    return Response.json({ error: "not found" }, { status: 404 });
  },
  websocket: {
    open(ws) {
      const data = ws.data as WsData;
      if (!data.claims) {
        ws.close(1008, "unauthorized");
        return;
      }
      const attachment: Attachment = {
        claims: data.claims,
        send: (chunk) => {
          if (typeof chunk === "string") ws.send(chunk);
          else ws.sendBinary(chunk);
        },
        close: (code, reason) => ws.close(code, reason),
      };
      data.attachment = attachment;
      attach(data.claims, attachment);
    },
    message(ws, raw) {
      const { attachment } = ws.data as WsData;
      if (!attachment) return;
      if (attachment !== driver) return;
      let msg: { type?: string; data?: string; cols?: number; rows?: number };
      try {
        msg = JSON.parse(
          typeof raw === "string" ? raw : Buffer.from(raw).toString(),
        );
      } catch {
        return;
      }
      if (msg.type === "input" && typeof msg.data === "string") {
        proc.terminal?.write(msg.data);
      } else if (
        msg.type === "resize" &&
        typeof msg.cols === "number" &&
        typeof msg.rows === "number"
      ) {
        proc.terminal?.resize(msg.cols, msg.rows);
      }
    },
    close(ws) {
      const { attachment } = ws.data as WsData;
      if (attachment) detach(attachment);
    },
  },
});

console.log(
  `terminal server for session ${SESSION_ID} listening on :${PORT}`,
);
