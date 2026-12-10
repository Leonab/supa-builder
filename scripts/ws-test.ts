// Quick smoke test: create a session, attach over WS, run a command,
// verify output, resize, detach/reattach, then end the session.
const API = "http://127.0.0.1:3001";
const WS = "ws://127.0.0.1:3001";

const session = await (await fetch(`${API}/api/sessions`, { method: "POST" })).json();
console.log("created", session.id);

function attach(id: string): Promise<{ ws: WebSocket; role: string | null }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${WS}/ws/sessions/${id}`);
    ws.binaryType = "arraybuffer";
    let role: string | null = null;
    const onMsg = (ev: MessageEvent) => {
      if (typeof ev.data === "string") {
        const msg = JSON.parse(ev.data);
        if (msg.type === "hello") {
          role = msg.role;
          ws.removeEventListener("message", onMsg);
          resolve({ ws, role });
        }
      }
    };
    ws.addEventListener("message", onMsg);
  });
}

function collect(ws: WebSocket, ms: number): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    const onMsg = (ev: MessageEvent) => {
      if (typeof ev.data !== "string") out += new TextDecoder().decode(ev.data);
    };
    ws.addEventListener("message", onMsg);
    setTimeout(() => {
      ws.removeEventListener("message", onMsg);
      resolve(out);
    }, ms);
  });
}

const { ws, role } = await attach(session.id);
console.log("attached as", role);
await new Promise((r) => setTimeout(r, 2500)); // let the container + shell start

const marker = `suparex-${Math.random().toString(36).slice(2, 8)}`;
const pending = collect(ws, 1500);
ws.send(JSON.stringify({ type: "input", data: `echo ${marker}\n` }));
const output = await pending;
console.log("marker echoed:", output.includes(marker));

ws.send(JSON.stringify({ type: "resize", cols: 100, rows: 40 }));
await new Promise((r) => setTimeout(r, 300));

ws.close();
await new Promise((r) => setTimeout(r, 500));

const info = await (await fetch(`${API}/api/sessions/${session.id}`)).json();
console.log("after disconnect:", info.status, "expiresAt set:", info.expiresAt !== null);

const { ws: ws2, role: role2 } = await attach(session.id);
console.log("reattached as", role2);
const replay = await collect(ws2, 800);
console.log("replay contains marker:", replay.includes(marker));

ws2.send(JSON.stringify({ type: "input", data: "exit\n" }));
await new Promise((r) => setTimeout(r, 1200));
const ended = await (await fetch(`${API}/api/sessions/${session.id}`)).json();
console.log("after exit:", ended.status);
ws2.close();
