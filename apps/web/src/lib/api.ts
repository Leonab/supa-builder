import { getSupabaseBrowserClient } from "./supabase";

export const API_URL =
  (import.meta.env.VITE_API_URL as string | undefined) ??
  "http://127.0.0.1:3001";

export async function accessToken(): Promise<string | null> {
  const { data } = await getSupabaseBrowserClient().auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * Ask the backend where to attach this session's terminal socket. In local dev
 * it returns the backend's own /ws URL; in sandbox mode it returns the
 * session's sandbox domain with a signed attach token.
 */
export async function attachSessionUrl(
  sessionId: string,
  token: string | null,
): Promise<string | null> {
  const res = await fetch(`${API_URL}/api/sessions/${sessionId}/attach`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) return null;
  const { url } = (await res.json()) as { url: string };
  return url;
}
