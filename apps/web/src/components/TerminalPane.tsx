import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { API_URL as API, accessToken, attachSessionUrl } from "../lib/api";

type SessionStatus = "idle" | "connecting" | "running" | "ended" | "expired";
type Role = "driver" | "spectator";

interface SessionInfo {
  id: string;
  visibility: "private" | "workspace";
  ownerId: string;
  status: string;
  expiresAt: number | null;
}

interface ControlMessage {
  type: "hello" | "role" | "watchers" | "status";
  sessionId?: string;
  role?: Role;
  count?: number;
  status?: SessionStatus;
}

const statusColor: Record<SessionStatus, string> = {
  idle: "bg-stone-500",
  connecting: "bg-amber-400",
  running: "bg-teal-400",
  ended: "bg-stone-600",
  expired: "bg-rose-500",
};

interface Props {
  label: string;
  /** Create-own mode: workspace to spawn the session in. */
  workspaceId?: string;
  /** Spectate mode: attach to an existing shared session. */
  attachTo?: string;
  /** Resume mode: reattach to a session I own (keeps owner controls). */
  resumeId?: string;
  /** Reports the live session id up (for layout persistence / overview). */
  onSessionId?: (id: string | null) => void;
  /** Called when the user wants to stop watching (spectate mode). */
  onDetach?: () => void;
}

export function TerminalPane({
  label,
  workspaceId,
  attachTo,
  resumeId,
  onSessionId,
  onDetach,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const roleRef = useRef<Role | null>(null);
  const autoStartedRef = useRef(false);

  const [sessionId, setSessionId] = useState<string | null>(
    attachTo ?? resumeId ?? null,
  );
  const [nonce, setNonce] = useState(0);
  const [role, setRole] = useState<Role | null>(null);
  const [status, setStatus] = useState<SessionStatus>("idle");
  const [watchers, setWatchers] = useState(0);
  const [visibility, setVisibility] = useState<"private" | "workspace">(
    "private",
  );

  const spectating = Boolean(attachTo);

  const createSession = useCallback(async () => {
    if (!workspaceId) return;
    setStatus("connecting");
    const token = await accessToken();
    const res = await fetch(`${API}/api/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ workspaceId }),
    });
    if (!res.ok) {
      setStatus("ended");
      return;
    }
    const info = (await res.json()) as SessionInfo;
    setVisibility(info.visibility);
    setSessionId(info.id);
  }, [workspaceId]);

  useEffect(() => {
    if (autoStartedRef.current) return;
    autoStartedRef.current = true;
    if (!attachTo && !resumeId) void createSession();
  }, [attachTo, resumeId, createSession]);

  useEffect(() => {
    onSessionId?.(sessionId);
  }, [sessionId, onSessionId]);

  useEffect(() => {
    void nonce; // bumping nonce forces a reattach to the same session
    if (!sessionId || !hostRef.current) return;

    let disposed = false;
    let ws: WebSocket | null = null;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      theme: {
        background: "#0c0a09",
        foreground: "#e7e5e4",
        cursor: "#2dd4bf",
        selectionBackground: "#134e4a",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    termRef.current = term;

    const sendResize = () => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }),
        );
      }
    };

    void (async () => {
      const token = await accessToken();
      const url = token ? await attachSessionUrl(sessionId, token) : null;
      if (disposed) return;
      if (!url) {
        setStatus("ended");
        return;
      }
      ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;
      roleRef.current = null;
      setRole(null);

      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          const msg = JSON.parse(event.data) as ControlMessage;
          if (msg.type === "hello") {
            roleRef.current = msg.role ?? null;
            setRole(msg.role ?? null);
            setStatus("running");
            setWatchers(msg.count ?? 1);
            requestAnimationFrame(() => {
              fit.fit();
              sendResize();
            });
          } else if (msg.type === "role") {
            roleRef.current = msg.role ?? null;
            setRole(msg.role ?? null);
          } else if (msg.type === "watchers") {
            setWatchers(msg.count ?? 0);
          } else if (msg.type === "status") {
            setStatus(msg.status ?? "ended");
          }
          return;
        }
        term.write(new Uint8Array(event.data as ArrayBuffer));
      };
      ws.onclose = () => {
        setStatus((current) => (current === "running" ? "ended" : current));
      };
    })();

    term.onData((data) => {
      if (ws?.readyState === WebSocket.OPEN && roleRef.current === "driver") {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    const observer = new ResizeObserver(() => {
      fit.fit();
      sendResize();
    });
    observer.observe(hostRef.current);

    return () => {
      disposed = true;
      observer.disconnect();
      ws?.close();
      term.dispose();
      termRef.current = null;
      wsRef.current = null;
    };
  }, [sessionId, nonce]);

  const endSession = async () => {
    if (!sessionId) return;
    const token = await accessToken();
    await fetch(`${API}/api/sessions/${sessionId}`, {
      method: "DELETE",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  };

  const toggleShare = async () => {
    if (!sessionId) return;
    const token = await accessToken();
    const next = visibility === "private" ? "workspace" : "private";
    const res = await fetch(`${API}/api/sessions/${sessionId}/share`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ visibility: next }),
    });
    if (res.ok) setVisibility((await res.json()).visibility);
  };

  const reconnect = () => setNonce((n) => n + 1);

  const newSession = () => {
    wsRef.current?.close();
    void createSession();
  };

  const running = status === "running";

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-stone-800 bg-stone-950">
      <div className="flex items-center gap-3 border-stone-800 border-b px-3 py-2 text-xs">
        <span className="font-semibold text-stone-300">{label}</span>
        <span className={`h-2 w-2 rounded-full ${statusColor[status]}`} />
        <span className="text-stone-500">
          {sessionId ? sessionId.slice(0, 8) : "—"}
        </span>
        {role && (
          <span
            className={`rounded px-1.5 py-0.5 font-medium ${
              role === "driver"
                ? "bg-teal-950 text-teal-300"
                : "bg-stone-800 text-stone-400"
            }`}
          >
            {role}
          </span>
        )}
        <span className="ml-auto text-stone-500">{watchers} watching</span>
        <div className="flex gap-1.5">
          {spectating ? (
            <button
              type="button"
              onClick={onDetach}
              className="rounded border border-stone-700 px-2 py-0.5 text-stone-300 hover:bg-stone-800"
            >
              Stop watching
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={toggleShare}
                disabled={!running}
                className={`rounded border px-2 py-0.5 disabled:opacity-40 ${
                  visibility === "workspace"
                    ? "border-teal-700 text-teal-300 hover:bg-teal-950"
                    : "border-stone-700 text-stone-300 hover:bg-stone-800"
                }`}
              >
                {visibility === "workspace" ? "Shared" : "Share"}
              </button>
              <button
                type="button"
                onClick={reconnect}
                disabled={!running && status !== "connecting"}
                className="rounded border border-stone-700 px-2 py-0.5 text-stone-300 hover:bg-stone-800 disabled:opacity-40"
              >
                Reattach
              </button>
              <button
                type="button"
                onClick={newSession}
                className="rounded border border-stone-700 px-2 py-0.5 text-stone-300 hover:bg-stone-800"
              >
                New
              </button>
              <button
                type="button"
                onClick={endSession}
                disabled={!running}
                className="rounded border border-rose-900 px-2 py-0.5 text-rose-400 hover:bg-rose-950 disabled:opacity-40"
              >
                End
              </button>
            </>
          )}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={hostRef} className="absolute inset-0 p-2" />
        {!running && status !== "connecting" && (
          <div className="absolute inset-0 flex items-center justify-center bg-stone-950/80">
            <div className="text-center text-sm">
              <p className="font-medium text-stone-400">
                {status === "expired" ? "Session expired" : "Session ended"}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
