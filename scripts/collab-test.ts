// Pilot verification: owner drives, member spectates when shared,
// spectator input is ignored, revoke disconnects, non-member is denied.
const API = "http://127.0.0.1:3001";
const WS = "ws://127.0.0.1:3001";
const SUPA = "http://127.0.0.1:54321";
const KEY = "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH";

async function token(email: string): Promise<string> {
  const res = await fetch(`${SUPA}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error(`no token for ${email}`);
  return data.access_token;
}

function attach(id: string, tok: string) {
  const events: string[] = [];
  const out: string[] = [];
  const ws = new WebSocket(`${WS}/ws/sessions/${id}?token=${tok}`);
  ws.binaryType = "arraybuffer";
  const ready = new Promise<{ role: string | null }>((resolve) => {
    ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        const msg = JSON.parse(ev.data);
        events.push(msg.type);
        if (msg.type === "hello") resolve({ role: msg.role });
        if (msg.type === "status") resolve({ role: `status:${msg.status}` });
      } else {
        out.push(new TextDecoder().decode(ev.data));
      }
    };
    ws.onclose = () => resolve({ role: "closed" });
  });
  return { ws, ready, events, out };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ada = await token("ada@suparex.dev");
const grace = await token("grace@suparex.dev");
const eve = await token("eve@suparex.dev");

// ada's workspace
const workspaces = await fetch(
  `${SUPA}/rest/v1/workspaces?select=id`,
  { headers: { apikey: KEY, Authorization: `Bearer ${ada}` } },
).then((r) => r.json());
const workspaceId = workspaces[0].id;
console.log("workspace", workspaceId.slice(0, 8));

// 1. unauthenticated create denied
const anon = await fetch(`${API}/api/sessions`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ workspaceId }),
});
console.log("anon create denied:", anon.status === 401);

// 2. eve (non-member) create denied
const eveCreate = await fetch(`${API}/api/sessions`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${eve}` },
  body: JSON.stringify({ workspaceId }),
});
console.log("non-member create denied:", eveCreate.status === 403);

// 3. ada creates a session
const session = await fetch(`${API}/api/sessions`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${ada}` },
  body: JSON.stringify({ workspaceId, title: "ada's shell" }),
}).then((r) => r.json());
console.log("ada session:", session.id.slice(0, 8), session.visibility);

// 4. grace cannot attach while private
const graceEarly = attach(session.id, grace);
console.log("grace attach while private:", (await graceEarly.ready).role === "status:forbidden");
graceEarly.ws.close();

// 5. ada attaches as driver
const driver = attach(session.id, ada);
const { role } = await driver.ready;
console.log("ada role:", role);
await sleep(2500);
const marker = `mk-${Math.random().toString(36).slice(2, 8)}`;
driver.ws.send(JSON.stringify({ type: "input", data: `echo ${marker}\n` }));
await sleep(1200);

// 6. ada shares to workspace
const shared = await fetch(`${API}/api/sessions/${session.id}/share`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${ada}` },
  body: JSON.stringify({ visibility: "workspace" }),
}).then((r) => r.json());
console.log("shared:", shared.visibility);

// 7. grace attaches as spectator, sees replay incl. marker
const spec = attach(session.id, grace);
const specReady = await spec.ready;
await sleep(800);
console.log("grace role:", specReady.role, "| replay has marker:", spec.out.join("").includes(marker));

// 8. grace input is ignored
const before = driver.out.join("").length;
spec.ws.send(JSON.stringify({ type: "input", data: "echo INJECTED\n" }));
await sleep(800);
const after = driver.out.join("") + spec.out.join("");
console.log("spectator input ignored:", !after.includes("INJECTED"), "| driver saw output grow:", after.length >= before);

// 9. eve attach denied even when shared (non-member)
const eveWs = attach(session.id, eve);
const eveRole = (await eveWs.ready).role;
console.log("eve role:", eveRole, "| denied:", eveRole === "closed" || eveRole === "status:forbidden" || eveRole === "status:unauthorized");
eveWs.ws.close();

// 10. ada revokes -> grace disconnected
await fetch(`${API}/api/sessions/${session.id}/share`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${ada}` },
  body: JSON.stringify({ visibility: "private" }),
});
await sleep(600);
console.log("grace kicked on revoke:", spec.ws.readyState === WebSocket.CLOSED);

// 11. ada ends; DB row should reflect ended status
await fetch(`${API}/api/sessions/${session.id}`, {
  method: "DELETE",
  headers: { Authorization: `Bearer ${ada}` },
});
await sleep(800);
const rows = await fetch(
  `${SUPA}/rest/v1/terminal_sessions?id=eq.${session.id}&select=status,visibility`,
  { headers: { apikey: KEY, Authorization: `Bearer ${ada}` } },
).then((r) => r.json());
console.log("db row:", JSON.stringify(rows));
