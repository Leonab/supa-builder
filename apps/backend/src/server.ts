import { cors } from "@elysiajs/cors";
import { Elysia } from "elysia";
import { bearerToken, getAuthUser, getServiceClient } from "./auth";
import { isAllowedOrigin, SANDBOX_MODE } from "./config";
import {
  type Control,
  canAttach,
  localControl,
  sandboxControl,
} from "./control";
import { type Attachment, SessionManager } from "./sessions";

const payload = {
  project: "suparex",
  message: "Hello from Elysia",
  runtime: "Bun",
};

const sessions = new SessionManager();
const service = getServiceClient();

if (SANDBOX_MODE && !service) {
  throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY are required");
}

const control: Control = SANDBOX_MODE
  ? sandboxControl(service as NonNullable<typeof service>)
  : localControl(sessions, service);

// Persist runtime lifecycle changes to terminal_sessions (local runner only —
// sandbox mode writes through the control plane).
sessions.onFinish = (info) => {
  void (async () => {
    const { error } = (await service
      ?.from("terminal_sessions")
      .update({
        status: info.status,
        ended_at: info.endedAt ? new Date(info.endedAt).toISOString() : null,
      })
      .eq("id", info.id)) ?? { error: null };
    if (error) console.error("persist finish failed:", error.message);
  })();
};
sessions.onVisibility = (info) => {
  void (async () => {
    const { error } = (await service
      ?.from("terminal_sessions")
      .update({ visibility: info.visibility })
      .eq("id", info.id)) ?? { error: null };
    if (error) console.error("persist visibility failed:", error.message);
  })();
};

type WsData = {
  params: { id: string };
  query: { token?: string };
  headers: Record<string, string | undefined>;
  attachment?: Attachment;
};

function attachmentOf(data: unknown): Attachment | undefined {
  return (data as WsData).attachment;
}

async function userFrom(request: Request) {
  const token = bearerToken(request);
  return token ? getAuthUser(token) : null;
}

async function isWorkspaceMember(
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  if (!service) return false;
  const { data } = await service
    .from("workspace_members")
    .select("user_id")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .maybeSingle();
  return data !== null;
}

/** Memberships the user holds, for filtering the visible session list. */
async function memberWorkspaceIds(userId: string): Promise<Set<string>> {
  if (!service) return new Set();
  const { data } = await service
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", userId);
  return new Set((data ?? []).map((row) => row.workspace_id as string));
}

const app = new Elysia()
  .use(
    cors({
      origin: (request) => isAllowedOrigin(request.headers.get("origin") ?? ""),
    }),
  )
  .get("/api/hello", () => payload)
  .get("/api/sessions", async ({ request, status }) => {
    const user = await userFrom(request);
    if (!user) return status(401, { error: "unauthorized" });
    const memberships = await memberWorkspaceIds(user.id);
    return control.list(user.id, memberships);
  })
  .post("/api/sessions", async ({ request, body, status }) => {
    const user = await userFrom(request);
    if (!user) return status(401, { error: "unauthorized" });

    const { workspaceId, title } = (body ?? {}) as {
      workspaceId?: string;
      title?: string;
    };
    if (!workspaceId) return status(400, { error: "workspaceId required" });
    if (!(await isWorkspaceMember(workspaceId, user.id))) {
      return status(403, { error: "not a workspace member" });
    }

    try {
      return await control.create({
        ownerId: user.id,
        workspaceId,
        title,
      });
    } catch (err) {
      return status(500, {
        error: err instanceof Error ? err.message : "create failed",
      });
    }
  })
  .get("/api/sessions/:id", async ({ request, params, status }) => {
    const user = await userFrom(request);
    if (!user) return status(401, { error: "unauthorized" });
    const info = await control.get(params.id);
    if (!info) return status(404, { error: "session not found" });
    const member = await isWorkspaceMember(info.workspaceId, user.id);
    if (!canAttach(info, user.id, member)) {
      return status(403, { error: "forbidden" });
    }
    return info;
  })
  .delete("/api/sessions/:id", async ({ request, params, status }) => {
    const user = await userFrom(request);
    if (!user) return status(401, { error: "unauthorized" });
    if (!(await control.end(params.id, user.id))) {
      return status(404, { error: "session not found" });
    }
    return { ok: true };
  })
  .post(
    "/api/sessions/:id/share",
    async ({ request, params, body, status }) => {
      const user = await userFrom(request);
      if (!user) return status(401, { error: "unauthorized" });
      const { visibility } = (body ?? {}) as { visibility?: string };
      if (visibility !== "private" && visibility !== "workspace") {
        return status(400, {
          error: "visibility must be private or workspace",
        });
      }
      const info = await control.share(params.id, user.id, visibility);
      if (!info) {
        return status(404, { error: "session not found or not owner" });
      }
      return info;
    },
  )
  /**
   * Attach handshake: returns the WebSocket URL for this session's terminal.
   * Local mode → this backend's /ws endpoint; sandbox mode → the session
   * sandbox's domain with a signed attach token.
   */
  .post("/api/sessions/:id/attach", async ({ request, params, status }) => {
    const user = await userFrom(request);
    if (!user) return status(401, { error: "unauthorized" });
    const info = await control.get(params.id);
    if (!info) return status(404, { error: "session not found" });
    const member =
      info.ownerId === user.id
        ? true
        : await isWorkspaceMember(info.workspaceId, user.id);
    const bearer = bearerToken(request) ?? "";
    let url: string | null;
    try {
      url = await control.attachUrl(info, user.id, member, bearer);
    } catch (err) {
      console.error("attach failed:", err);
      return status(502, { error: "session runtime unavailable" });
    }
    if (!url) return status(403, { error: "forbidden" });
    return { url };
  })
  // Local-mode terminal socket. In sandbox mode browsers connect to the
  // session's sandbox domain instead; this stays for `bun dev`.
  .ws("/ws/sessions/:id", {
    async open(ws) {
      const data = ws.data as WsData;
      const origin = data.headers?.origin;
      if (origin && !isAllowedOrigin(origin)) {
        ws.close(1008, "origin not allowed");
        return;
      }

      const token = data.query?.token;
      const user = token ? await getAuthUser(token) : null;
      if (!user) {
        ws.send(JSON.stringify({ type: "status", status: "unauthorized" }));
        ws.close(1008, "unauthorized");
        return;
      }

      const session = sessions.session(data.params.id);
      if (!session) {
        ws.send(JSON.stringify({ type: "status", status: "ended" }));
        ws.close(1000, "session ended");
        return;
      }

      const member =
        session.ownerId === user.id
          ? true
          : await isWorkspaceMember(session.workspaceId, user.id);
      if (!canAttach(session, user.id, member)) {
        ws.send(JSON.stringify({ type: "status", status: "forbidden" }));
        ws.close(1008, "forbidden");
        return;
      }

      const attachment: Attachment = {
        userId: user.id,
        send: (chunk) => {
          if (typeof chunk === "string") ws.send(chunk);
          else ws.sendBinary(chunk);
        },
        close: (code, reason) => ws.close(code, reason),
      };
      data.attachment = attachment;
      sessions.attach(data.params.id, attachment);
    },
    message(ws, raw) {
      const attachment = attachmentOf(ws.data);
      if (!attachment) return;
      let msg: { type?: string; data?: string; cols?: number; rows?: number };
      if (typeof raw === "object" && raw !== null) {
        msg = raw as typeof msg;
      } else {
        try {
          msg = JSON.parse(
            typeof raw === "string" ? raw : Buffer.from(raw).toString(),
          );
        } catch {
          return;
        }
      }

      const id = ws.data.params.id;
      if (msg.type === "input" && typeof msg.data === "string") {
        sessions.input(id, attachment, msg.data);
      } else if (
        msg.type === "resize" &&
        typeof msg.cols === "number" &&
        typeof msg.rows === "number"
      ) {
        sessions.resize(id, attachment, msg.cols, msg.rows);
      }
    },
    close(ws) {
      const attachment = attachmentOf(ws.data);
      if (attachment) sessions.detach(ws.data.params.id, attachment);
    },
  })
  .listen({ hostname: "127.0.0.1", port: 3001 }, ({ hostname, port }) => {
    console.log(`API ready at http://${hostname}:${port}/api/hello`);
  });

export type App = typeof app;
