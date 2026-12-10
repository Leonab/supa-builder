import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { TerminalPane } from "../components/TerminalPane";
import { TerminalTile } from "../components/TerminalTile";
import { getMyWorkspaces, getUser, signOut } from "../lib/auth";
import { getSupabaseBrowserClient } from "../lib/supabase";

const API = "http://127.0.0.1:3001";

interface LiveSession {
  id: string;
  title: string;
  ownerId: string;
  watchers: number;
  status: string;
  visibility: string;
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
  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [watching, setWatching] = useState<string[]>([]);
  const [overview, setOverview] = useState(false);
  // Session ids per own pane slot — survives zooming out and back.
  const [ownIds, setOwnIds] = useState<(string | null)[]>([null, null]);

  const refreshSessions = useCallback(async () => {
    const { data } = await getSupabaseBrowserClient().auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    const res = await fetch(`${API}/api/sessions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    setSessions((await res.json()) as LiveSession[]);
  }, []);

  useEffect(() => {
    void refreshSessions();
    const timer = setInterval(refreshSessions, 5000);
    return () => clearInterval(timer);
  }, [refreshSessions]);

  const shared = sessions.filter(
    (s) => s.ownerId !== user.id && s.status === "running",
  );
  const live = sessions.filter((s) => s.status === "running");

  const toggleOverview = useCallback(() => {
    const apply = () => setOverview((o) => !o);
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => void;
    };
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (!reduced && doc.startViewTransition) {
      doc.startViewTransition(() => flushSync(apply));
    } else {
      apply();
    }
  }, []);

  useEffect(() => {
    if (!overview) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") toggleOverview();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overview, toggleOverview]);

  const onSignOut = async () => {
    await signOut();
    void navigate({ to: "/login" });
  };

  const paneLabel = (index: number) => `shell ${index + 1}`;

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
          <button
            type="button"
            onClick={toggleOverview}
            className="rounded border border-stone-700 px-2 py-0.5 text-stone-300 hover:bg-stone-800"
          >
            {overview ? "Back to panes" : "Overview"}
          </button>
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

      {overview ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mb-3 flex items-baseline gap-3 text-xs text-stone-500">
            <span>{live.length} live shells</span>
            <span>click a shell to focus · esc to return</span>
          </div>
          <div className="grid auto-rows-[170px] grid-cols-4 gap-3 [grid-auto-flow:dense]">
            {live.map((session, index) => {
              const mine = session.ownerId === user.id;
              const span =
                index === 0
                  ? "col-span-2 row-span-2"
                  : mine
                    ? "col-span-2"
                    : "col-span-1";
              return (
                <div
                  key={session.id}
                  className={span}
                  style={{ viewTransitionName: `pane-${session.id}` }}
                >
                  <TerminalTile
                    sessionId={session.id}
                    label={
                      session.title ||
                      (mine
                        ? `shell · ${session.id.slice(0, 8)}`
                        : `shared · ${session.id.slice(0, 8)}`)
                    }
                    mine={mine}
                    onZoomIn={toggleOverview}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <>
          {shared.filter((s) => !watching.includes(s.id)).length > 0 && (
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
            {workspace &&
              ownIds.map((sessionId, index) => (
                <div
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed pane slots
                  key={index}
                  className="flex min-w-0 flex-1"
                  style={
                    sessionId
                      ? { viewTransitionName: `pane-${sessionId}` }
                      : undefined
                  }
                >
                  <TerminalPane
                    label={paneLabel(index)}
                    workspaceId={workspace.id}
                    resumeId={sessionId ?? undefined}
                    onSessionId={(id) =>
                      setOwnIds((ids) =>
                        ids[index] === id
                          ? ids
                          : ids.map((x, i) => (i === index ? id : x)),
                      )
                    }
                  />
                </div>
              ))}
            {watching.map((id) => (
              <div
                key={id}
                className="flex min-w-0 flex-1"
                style={{ viewTransitionName: `pane-${id}` }}
              >
                <TerminalPane
                  label={`watching ${id.slice(0, 8)}`}
                  attachTo={id}
                  onDetach={() => setWatching((w) => w.filter((x) => x !== id))}
                />
              </div>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
