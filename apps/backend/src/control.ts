/**
 * Unified session control plane. "local" drives the in-process SessionManager
 * (docker run + Bun PTY, development). "sandbox" stores metadata in Postgres
 * and delegates the terminal to a per-session Vercel Sandbox.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { attachTokenSecret, publicWsUrl } from "./config";
import {
  attachTarget,
  createSandbox,
  deleteSandbox,
  revokeSpectators,
} from "./sandbox";
import type { SessionManager } from "./sessions";

export type SessionVisibility = "private" | "workspace";

export interface SessionInfo {
  id: string;
  workspaceId: string;
  ownerId: string;
  visibility: SessionVisibility;
  status: "running" | "ended" | "expired";
  createdAt: number;
  endedAt: number | null;
  expiresAt: number | null;
  watchers: number;
}

export function canAttach(
  s: Pick<SessionInfo, "ownerId" | "visibility" | "status">,
  userId: string,
  isMember: boolean,
): boolean {
  if (s.status !== "running") return false;
  if (s.ownerId === userId) return true;
  return s.visibility === "workspace" && isMember;
}

interface SessionRow {
  id: string;
  workspace_id: string;
  owner_id: string;
  visibility: SessionVisibility;
  status: SessionInfo["status"];
  created_at: string;
  ended_at: string | null;
}

function rowInfo(r: SessionRow): SessionInfo {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    ownerId: r.owner_id,
    visibility: r.visibility,
    status: r.status,
    createdAt: Date.parse(r.created_at),
    endedAt: r.ended_at ? Date.parse(r.ended_at) : null,
    // Disconnect state lives inside the sandbox; unknown to the control plane.
    expiresAt: null,
    watchers: 0,
  };
}

export interface Control {
  list(userId: string, memberships: Set<string>): Promise<SessionInfo[]>;
  create(opts: {
    ownerId: string;
    workspaceId: string;
    title?: string;
  }): Promise<SessionInfo>;
  get(sessionId: string): Promise<SessionInfo | null>;
  end(sessionId: string, userId: string): Promise<boolean>;
  share(
    sessionId: string,
    userId: string,
    visibility: SessionVisibility,
  ): Promise<SessionInfo | null>;
  /** WS URL the browser should connect to; null when attach is not allowed. */
  attachUrl(
    info: SessionInfo,
    userId: string,
    isMember: boolean,
    bearer: string,
  ): Promise<string | null>;
}

export function localControl(
  sessions: SessionManager,
  service: SupabaseClient | null,
): Control {
  return {
    async list(userId, memberships) {
      return sessions
        .list()
        .filter(
          (s) =>
            s.ownerId === userId ||
            (s.visibility === "workspace" && memberships.has(s.workspaceId)),
        );
    },
    async create({ ownerId, workspaceId, title }) {
      const session = sessions.create({ ownerId, workspaceId });
      const { error } = (await service?.from("terminal_sessions").insert({
        id: session.id,
        workspace_id: workspaceId,
        owner_id: ownerId,
        title: title ?? "",
        visibility: "private",
        status: "running",
      })) ?? { error: null };
      if (error) {
        sessions.end(session.id);
        throw new Error(`failed to persist session: ${error.message}`);
      }
      return sessions.info(session);
    },
    async get(sessionId) {
      return sessions.get(sessionId);
    },
    async end(sessionId, userId) {
      const session = sessions.session(sessionId);
      if (!session || session.ownerId !== userId) return false;
      return sessions.end(sessionId);
    },
    async share(sessionId, userId, visibility) {
      if (!sessions.setVisibility(sessionId, userId, visibility)) return null;
      return sessions.get(sessionId);
    },
    async attachUrl(info, userId, isMember, bearer) {
      if (!canAttach(info, userId, isMember)) return null;
      return `${publicWsUrl()}/ws/sessions/${info.id}?token=${encodeURIComponent(bearer)}`;
    },
  };
}

export function sandboxControl(service: SupabaseClient): Control {
  const table = () => service.from("terminal_sessions");

  return {
    async list(userId, memberships) {
      const { data } = await table().select("*");
      return ((data ?? []) as SessionRow[])
        .filter(
          (r) =>
            r.owner_id === userId ||
            (r.visibility === "workspace" && memberships.has(r.workspace_id)),
        )
        .map(rowInfo);
    },
    async create({ ownerId, workspaceId, title }) {
      const id = crypto.randomUUID();
      const { error } = await table().insert({
        id,
        workspace_id: workspaceId,
        owner_id: ownerId,
        title: title ?? "",
        visibility: "private",
        status: "running",
      });
      if (error) throw new Error(`failed to persist session: ${error.message}`);
      try {
        await createSandbox(id, ownerId);
      } catch (err) {
        await table()
          .update({ status: "ended", ended_at: new Date().toISOString() })
          .eq("id", id);
        throw err;
      }
      const info = await this.get(id);
      if (!info) throw new Error("session row missing after create");
      return info;
    },
    async get(sessionId) {
      const { data } = await table()
        .select("*")
        .eq("id", sessionId)
        .maybeSingle();
      return data ? rowInfo(data as SessionRow) : null;
    },
    async end(sessionId, userId) {
      const info = await this.get(sessionId);
      if (!info || info.ownerId !== userId) return false;
      await table()
        .update({ status: "ended", ended_at: new Date().toISOString() })
        .eq("id", sessionId);
      await deleteSandbox(sessionId);
      return true;
    },
    async share(sessionId, userId, visibility) {
      const info = await this.get(sessionId);
      if (!info || info.ownerId !== userId) return null;
      const { error } = await table()
        .update({ visibility })
        .eq("id", sessionId);
      if (error) return null;
      // Revoking must disconnect live spectators immediately.
      if (visibility === "private") await revokeSpectators(sessionId);
      return { ...info, visibility };
    },
    async attachUrl(info, userId, isMember) {
      if (!canAttach(info, userId, isMember)) return null;
      // Keep the secret referenced so misconfiguration fails on attach, not boot.
      attachTokenSecret();
      return attachTarget(info.id, userId, userId === info.ownerId);
    },
  };
}
