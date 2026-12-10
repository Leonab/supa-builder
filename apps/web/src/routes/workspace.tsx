import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { TerminalPane } from "../components/TerminalPane";
import { getMyWorkspaces, getUser, signOut } from "../lib/auth";
import { getSupabaseBrowserClient } from "../lib/supabase";

const API = "http://127.0.0.1:3001";

interface SharedSession {
  id: string;
  title: string;
  ownerId: string;
  watchers: number;
}

export const Route = createFileRoute("/workspace")({
  beforeLoad: async () => {
    const user = await getUser();
    if (!user) throw redirect({ to: "/login" });
    const workspaces = await getMyWorkspaces();
    return { user, workspace: workspaces[0] ?? null };
  },
  component: WorkspacePage,
});

function WorkspacePage() {
  const { user, workspace } = Route.useRouteContext();
  const navigate = useNavigate();
  const [shared, setShared] = useState<SharedSession[]>([]);
  const [watching, setWatching] = useState<string[]>([]);

  const refreshShared = useCallback(async () => {
    const { data } = await getSupabaseBrowserClient().auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    const res = await fetch(`${API}/api/sessions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const sessions = (await res.json()) as (SharedSession & {
      status: string;
      visibility: string;
    })[];
    setShared(
      sessions.filter(
        (s) =>
          s.ownerId !== user.id &&
          s.status === "running" &&
          s.visibility === "workspace",
      ),
    );
  }, [user.id]);

  useEffect(() => {
    void refreshShared();
    const timer = setInterval(refreshShared, 5000);
    return () => clearInterval(timer);
  }, [refreshShared]);

  const onSignOut = async () => {
    await signOut();
    void navigate({ to: "/login" });
  };

  return (
    <main className="flex h-screen flex-col bg-stone-950 text-stone-200">
      <header className="flex items-center justify-between border-stone-800 border-b px-4 py-3">
        <h1 className="font-semibold text-sm tracking-wide">
          suparex{" "}
          <span className="text-stone-500">
            / {workspace?.name ?? "workspace"}
          </span>
        </h1>
        <div className="flex items-center gap-3 text-xs">
          <span className="text-stone-400">{user.email}</span>
          <button
            type="button"
            onClick={onSignOut}
            className="rounded border border-stone-700 px-2 py-0.5 text-stone-300 hover:bg-stone-800"
          >
            Sign out
          </button>
        </div>
      </header>

      {shared.length > 0 && (
        <div className="flex items-center gap-2 border-stone-800 border-b px-4 py-2 text-xs">
          <span className="text-stone-500">teammates live:</span>
          {shared
            .filter((s) => !watching.includes(s.id))
            .map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setWatching((w) => [...w, s.id])}
                className="rounded border border-teal-800 px-2 py-0.5 text-teal-300 hover:bg-teal-950"
              >
                watch {s.id.slice(0, 8)} ({s.watchers})
              </button>
            ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-3 p-3">
        {workspace && (
          <>
            <TerminalPane label="shell 1" workspaceId={workspace.id} />
            <TerminalPane label="shell 2" workspaceId={workspace.id} />
          </>
        )}
        {watching.map((id) => (
          <TerminalPane
            key={id}
            label={`watching ${id.slice(0, 8)}`}
            attachTo={id}
            onDetach={() => setWatching((w) => w.filter((x) => x !== id))}
          />
        ))}
      </div>
    </main>
  );
}
