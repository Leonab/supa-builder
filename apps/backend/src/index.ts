import { cors } from "@elysiajs/cors";
import { Elysia } from "elysia";
import { bearerToken, getAuthUser, getServiceClient } from "./auth";
import { type Attachment, SessionManager } from "./sessions";

const payload = {
  project: "suparex",
  message: "Hello from Elysia",
  runtime: "Bun",
};

const WEB_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost):3000$/;
const sessions = new SessionManager();
const service = getServiceClient();

// Persist runtime lifecycle changes to terminal_sessions.
sessions.onFinish = (info) => {
  if (!service) return;
  const client = service;
  void (async () => {
    const { error } = await client
      .from("terminal_sessions")
      .update({
        status: info.status,
        ended_at: info.endedAt ? new Date(info.endedAt).toISOString() : null,
      })
      .eq("id", info.id);
    if (error) console.error("persist finish failed:", error.message);
  })();
};
sessions.onVisibility = (info) => {
  if (!service) return;
  const client = service;
  void (async () => {
    const { error } = await client
      .from("terminal_sessions")
      .update({ visibility: info.visibility })
      .eq("id", info.id);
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
      origin: (request) => WEB_ORIGIN.test(request.headers.get("origin") ?? ""),
    }),
  )
  .get("/api/hello", () => payload)
  .get("/api/sessions", async ({ request, status }) => {
    const user = await userFrom(request);
    if (!user) return status(401, { error: "unauthorized" });
    const memberships = await memberWorkspaceIds(user.id);
    return sessions
      .list()
      .filter(
        (s) =>
          s.ownerId === user.id ||
          (s.visibility === "workspace" && memberships.has(s.workspaceId)),
      );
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

    if (!service) return status(503, { error: "supabase not configured" });
    const session = sessions.create({ ownerId: user.id, workspaceId });
    const { error } = await service.from("terminal_sessions").insert({
      id: session.id,
      workspace_id: workspaceId,
      owner_id: user.id,
      title: title ?? "",
      visibility: "private",
      status: "running",
    });
    if (error) {
      sessions.end(session.id);
      return status(500, {
        error: `failed to persist session: ${error.message}`,
      });
    }
    return sessions.info(session);
  })
  .get("/api/sessions/:id", async ({ request, params, status }) => {
    const user = await userFrom(request);
    if (!user) return status(401, { error: "unauthorized" });
    const session = sessions.session(params.id);
    if (!session) return status(404, { error: "session not found" });
    const member = await isWorkspaceMember(session.workspaceId, user.id);
    if (!sessions.canAttach(session, user.id, member)) {
      return status(403, { error: "forbidden" });
    }
    return sessions.get(params.id);
  })
  .delete("/api/sessions/:id", async ({ request, params, status }) => {
    const user = await userFrom(request);
    if (!user) return status(401, { error: "unauthorized" });
    const session = sessions.session(params.id);
    if (!session || session.ownerId !== user.id) {
      return status(404, { error: "session not found" });
    }
    sessions.end(params.id);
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
      if (!sessions.setVisibility(params.id, user.id, visibility)) {
        return status(404, { error: "session not found or not owner" });
      }
      return sessions.get(params.id);
    },
  )
  .ws("/ws/sessions/:id", {
    async open(ws) {
      const data = ws.data as WsData;
      const origin = data.headers?.origin;
      if (origin && !WEB_ORIGIN.test(origin)) {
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
      if (!sessions.canAttach(session, user.id, member)) {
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
      if (!attachment || typeof raw !== "object" || raw === null) return;
      const msg = raw as {
        type?: string;
        data?: string;
        cols?: number;
        rows?: number;
      };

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
