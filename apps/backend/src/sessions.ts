const REPLAY_LIMIT_BYTES = 256 * 1024;
const IDLE_TTL_MS = 15 * 60 * 1000;
const RUNNER_IMAGE = "suparex-runner";

export type SessionStatus = "running" | "ended" | "expired";
export type SessionVisibility = "private" | "workspace";
export type Role = "driver" | "spectator";

export interface Attachment {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  userId: string;
}

export interface CreateOptions {
  ownerId: string;
  workspaceId: string;
}

interface Session {
  id: string;
  ownerId: string;
  workspaceId: string;
  visibility: SessionVisibility;
  status: SessionStatus;
  createdAt: number;
  endedAt: number | null;
  lastDisconnectAt: number | null;
  exitCode: number | null;
  replay: Uint8Array;
  replayLength: number;
  attachments: Set<Attachment>;
  driver: Attachment | null;
  proc: Bun.Subprocess | null;
  idleTimer: Timer | null;
}

function appendReplay(session: Session, chunk: Uint8Array) {
  const needed = session.replayLength + chunk.length;
  if (needed <= REPLAY_LIMIT_BYTES) {
    session.replay.set(chunk, session.replayLength);
    session.replayLength = needed;
    return;
  }
  const keep = Math.max(0, REPLAY_LIMIT_BYTES - chunk.length);
  session.replay.copyWithin(
    0,
    session.replayLength - keep,
    session.replayLength,
  );
  session.replay.set(
    chunk.subarray(Math.max(0, chunk.length - REPLAY_LIMIT_BYTES)),
    keep,
  );
  session.replayLength = keep + Math.min(chunk.length, REPLAY_LIMIT_BYTES);
}

export class SessionManager {
  private sessions = new Map<string, Session>();

  /** Fired when a session transitions to ended/expired — persist to DB. */
  onFinish?: (info: ReturnType<SessionManager["info"]>) => void;
  /** Fired when visibility changes — persist to DB. */
  onVisibility?: (info: ReturnType<SessionManager["info"]>) => void;

  list() {
    return [...this.sessions.values()].map((s) => this.info(s));
  }

  info(session: Session) {
    return {
      id: session.id,
      workspaceId: session.workspaceId,
      ownerId: session.ownerId,
      visibility: session.visibility,
      status: session.status,
      createdAt: session.createdAt,
      endedAt: session.endedAt,
      lastDisconnectAt: session.lastDisconnectAt,
      expiresAt: session.lastDisconnectAt
        ? session.lastDisconnectAt + IDLE_TTL_MS
        : null,
      watchers: session.attachments.size,
    };
  }

  session(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  get(id: string) {
    const session = this.sessions.get(id);
    return session ? this.info(session) : null;
  }

  /** Can this user attach at all? Owner always; members only when shared. */
  canAttach(session: Session, userId: string, isMember: boolean): boolean {
    if (session.status !== "running") return false;
    if (session.ownerId === userId) return true;
    return session.visibility === "workspace" && isMember;
  }

  create(opts: CreateOptions, { cols = 80, rows = 24 } = {}): Session {
    const id = crypto.randomUUID();
    const session: Session = {
      id,
      ownerId: opts.ownerId,
      workspaceId: opts.workspaceId,
      visibility: "private",
      status: "running",
      createdAt: Date.now(),
      endedAt: null,
      lastDisconnectAt: null,
      exitCode: null,
      replay: new Uint8Array(REPLAY_LIMIT_BYTES),
      replayLength: 0,
      attachments: new Set(),
      driver: null,
      proc: null,
      idleTimer: null,
    };

    const proc = Bun.spawn(
      [
        "docker",
        "run",
        "-it",
        "--rm",
        "--name",
        `suparex-${id.slice(0, 12)}`,
        "--label",
        "suparex=session",
        "--memory",
        "512m",
        "--cpus",
        "1",
        "--pids-limit",
        "256",
        "--security-opt",
        "no-new-privileges",
        RUNNER_IMAGE,
      ],
      {
        terminal: {
          cols,
          rows,
          data: (_terminal, data) => {
            const chunk =
              typeof data === "string"
                ? new TextEncoder().encode(data)
                : new Uint8Array(data);
            appendReplay(session, chunk);
            for (const attachment of session.attachments) {
              try {
                attachment.send(chunk);
              } catch {}
            }
          },
          exit: (_terminal, exitCode) => this.onExit(session, exitCode),
        },
      },
    );

    session.proc = proc;
    this.sessions.set(id, session);
    return session;
  }

  attach(id: string, attachment: Attachment): { role: Role } | null {
    const session = this.sessions.get(id);
    if (!session || session.status !== "running") return null;

    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    session.lastDisconnectAt = null;

    session.attachments.add(attachment);
    this.electDriver(session);
    const role: Role = attachment === session.driver ? "driver" : "spectator";

    attachment.send(
      JSON.stringify({
        type: "hello",
        sessionId: id,
        role,
        watchers: session.attachments.size,
        ownerId: session.ownerId,
      }),
    );
    if (session.replayLength > 0) {
      attachment.send(session.replay.subarray(0, session.replayLength));
    }
    this.broadcastWatchers(session);
    return { role };
  }

  detach(id: string, attachment: Attachment) {
    const session = this.sessions.get(id);
    if (!session) return;
    session.attachments.delete(attachment);

    if (session.driver === attachment) {
      this.electDriver(session);
      if (session.driver) {
        session.driver.send(JSON.stringify({ type: "role", role: "driver" }));
      }
    }

    if (session.attachments.size === 0 && session.status === "running") {
      session.lastDisconnectAt = Date.now();
      session.idleTimer = setTimeout(() => this.expire(id), IDLE_TTL_MS);
    }
    this.broadcastWatchers(session);
  }

  input(id: string, attachment: Attachment, data: string) {
    const session = this.sessions.get(id);
    if (!session || session.status !== "running") return;
    if (attachment !== session.driver) return;
    session.proc?.terminal?.write(data);
  }

  resize(id: string, attachment: Attachment, cols: number, rows: number) {
    const session = this.sessions.get(id);
    if (!session || session.status !== "running") return;
    if (attachment !== session.driver) return;
    session.proc?.terminal?.resize(cols, rows);
  }

  /** Share or revoke. Revoking disconnects live spectators immediately. */
  setVisibility(
    id: string,
    userId: string,
    visibility: SessionVisibility,
  ): boolean {
    const session = this.sessions.get(id);
    if (!session || session.ownerId !== userId) return false;
    session.visibility = visibility;

    if (visibility === "private") {
      for (const attachment of session.attachments) {
        if (attachment.userId === session.ownerId) continue;
        try {
          attachment.send(
            JSON.stringify({
              type: "status",
              status: "ended",
              reason: "unshared",
            }),
          );
          attachment.close(1000, "share revoked");
        } catch {}
      }
      for (const attachment of session.attachments) {
        if (attachment.userId !== session.ownerId) {
          session.attachments.delete(attachment);
        }
      }
      this.electDriver(session);
    }
    this.broadcastWatchers(session);
    this.onVisibility?.(this.info(session));
    return true;
  }

  end(id: string) {
    const session = this.sessions.get(id);
    if (!session || session.status !== "running") return false;
    this.finish(session, "ended");
    return true;
  }

  private expire(id: string) {
    const session = this.sessions.get(id);
    if (!session || session.status !== "running") return;
    this.finish(session, "expired");
  }

  /** Only attachments from the session owner may drive. */
  private electDriver(session: Session) {
    if (session.driver && session.attachments.has(session.driver)) {
      if (session.driver.userId === session.ownerId) return;
    }
    session.driver =
      [...session.attachments].find((a) => a.userId === session.ownerId) ??
      null;
  }

  private finish(
    session: Session,
    status: "ended" | "expired",
    exitCode: number | null = null,
  ) {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    session.status = status;
    session.endedAt = Date.now();
    session.exitCode = exitCode;

    this.killContainer(session);

    const notice = JSON.stringify({ type: "status", ...this.info(session) });
    for (const attachment of session.attachments) {
      try {
        attachment.send(notice);
        attachment.close(1000, status);
      } catch {}
    }
    session.attachments.clear();
    session.driver = null;
    this.onFinish?.(this.info(session));
  }

  private onExit(session: Session, exitCode: number) {
    if (session.status !== "running") return;
    this.finish(session, "ended", exitCode);
  }

  private killContainer(session: Session) {
    try {
      session.proc?.kill();
    } catch {}
    try {
      Bun.spawnSync([
        "docker",
        "rm",
        "-f",
        `suparex-${session.id.slice(0, 12)}`,
      ]);
    } catch {}
  }

  private broadcastWatchers(session: Session) {
    const msg = JSON.stringify({
      type: "watchers",
      count: session.attachments.size,
    });
    for (const attachment of session.attachments) {
      try {
        attachment.send(msg);
      } catch {}
    }
  }
}
