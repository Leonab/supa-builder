// Dev-only fixture provisioning against the local Supabase stack.
// Creates two workspace members and a third account outside the workspace.
// Run from the repo root: bun scripts/provision-fixtures.ts
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const secret = process.env.SUPABASE_SECRET_KEY;
if (!secret) {
  console.error("SUPABASE_SECRET_KEY is not set (see .env.local)");
  process.exit(1);
}

const admin = createClient(url, secret, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const fixtures = [
  { email: "ada@suparex.dev", password: "password123", display_name: "Ada" },
  { email: "grace@suparex.dev", password: "password123", display_name: "Grace" },
  // eve is authenticated but NOT a workspace member — used to verify denial.
  { email: "eve@suparex.dev", password: "password123", display_name: "Eve" },
];

const { data: list, error: listError } = await admin.auth.admin.listUsers();
if (listError) throw listError;

const ids = new Map<string, string>();
for (const fixture of fixtures) {
  const existing = list.users.find((u) => u.email === fixture.email);
  if (existing) {
    ids.set(fixture.email, existing.id);
    console.log(`exists  ${fixture.email}`);
    continue;
  }
  const { data, error } = await admin.auth.admin.createUser({
    email: fixture.email,
    password: fixture.password,
    email_confirm: true,
    user_metadata: { display_name: fixture.display_name },
  });
  if (error) throw error;
  ids.set(fixture.email, data.user.id);
  console.log(`created ${fixture.email}`);
}

const ada = ids.get("ada@suparex.dev")!;
const grace = ids.get("grace@suparex.dev")!;

// Workspace: single "pilot" workspace owned by ada, grace as member.
let { data: workspace } = await admin
  .from("workspaces")
  .select("id")
  .eq("name", "pilot")
  .maybeSingle();

if (!workspace) {
  const { data, error } = await admin
    .from("workspaces")
    .insert({ name: "pilot" })
    .select("id")
    .single();
  if (error) throw error;
  workspace = data;
  console.log("created workspace pilot");
}

const { error: memberError } = await admin.from("workspace_members").upsert(
  [
    { workspace_id: workspace.id, user_id: ada, role: "owner" },
    { workspace_id: workspace.id, user_id: grace, role: "member" },
  ],
  { onConflict: "workspace_id,user_id" },
);
if (memberError) throw memberError;

console.log("workspace members: ada (owner), grace (member); eve is outside");
