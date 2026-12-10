import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { accessToken, attachSessionUrl } from "../lib/api";

interface ControlMessage {
  type: "hello" | "watchers" | "status";
  count?: number;
  status?: string;
}

interface Props {
  sessionId: string;
  label: string;
  /** Marks the tile as owned by the current user. */
  mine?: boolean;
  onZoomIn: () => void;
}

/** A live miniature of a running session for the bento overview. */
export function TerminalTile({ sessionId, label, mine, onZoomIn }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<string>("connecting");
  const [watchers, setWatchers] = useState(0);

  useEffect(() => {
    if (!hostRef.current) return;
    let disposed = false;
    let ws: WebSocket | null = null;

    const term = new Terminal({
      disableStdin: true,
      fontSize: 9,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      theme: {
        background: "#0c0a09",
        foreground: "#d6d3d1",
        cursor: "#2dd4bf",
        selectionBackground: "#134e4a",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);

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
      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          const msg = JSON.parse(event.data) as ControlMessage;
          if (msg.type === "hello") {
            setStatus("running");
            setWatchers(msg.count ?? 1);
            requestAnimationFrame(() => fit.fit());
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

    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(hostRef.current);

    return () => {
      disposed = true;
      observer.disconnect();
      ws?.close();
      term.dispose();
    };
  }, [sessionId]);

  return (
    <button
      type="button"
      onClick={onZoomIn}
      className="group flex h-full min-h-0 w-full flex-col overflow-hidden rounded-lg border border-stone-800 bg-stone-950 text-left transition-colors hover:border-teal-700"
    >
      <div className="flex items-center gap-2 border-stone-800 border-b px-3 py-1.5 text-[11px]">
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            status === "running" ? "bg-teal-400" : "bg-stone-600"
          }`}
        />
        <span className="truncate font-medium text-stone-300">{label}</span>
        {mine && (
          <span className="rounded bg-teal-950 px-1 py-px text-teal-300">
            you
          </span>
        )}
        <span className="ml-auto text-stone-600">{watchers} watching</span>
      </div>
      <div className="pointer-events-none relative min-h-0 flex-1 opacity-80 transition-opacity group-hover:opacity-100">
        <div ref={hostRef} className="absolute inset-0 p-1.5" />
        {status !== "running" && (
          <div className="absolute inset-0 flex items-center justify-center bg-stone-950/70 text-stone-500 text-xs">
            {status === "connecting" ? "attaching…" : status}
          </div>
        )}
      </div>
    </button>
  );
}
