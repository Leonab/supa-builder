import {
  createClient,
  type SupabaseClient,
  type User,
} from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const publishable = process.env.SUPABASE_PUBLISHABLE_KEY;
const secret = process.env.SUPABASE_SECRET_KEY;

// Verify a bearer token against the (local or hosted) Supabase project.
export async function getAuthUser(accessToken: string): Promise<User | null> {
  if (!url || !publishable) return null;
  const client = createClient(url, publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser(accessToken);
  return error ? null : data.user;
}

// Service-role client for membership checks and lifecycle writes. It never
// reaches session containers; RLS still guards direct client access.
export function getServiceClient(): SupabaseClient | null {
  if (!url || !secret) return null;
  return createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header?.toLowerCase().startsWith("bearer ")) return null;
  return header.slice(7).trim() || null;
}
