/**
 * Minimal Vercel Sandbox REST client.
 *
 * `@vercel/sandbox` cannot run on Bun — it imports `Dispatcher1Wrapper` from
 * `undici`, which Bun resolves to its vendored copy (missing that export) both
 * locally and on Vercel's Bun runtime. These are the handful of endpoints the
 * session control plane needs; request shapes mirror the SDK's API client.
 *
 * Auth: VERCEL_OIDC_TOKEN on Vercel (JWT → teamId/projectId claims), or
 * VERCEL_TOKEN + VERCEL_TEAM_ID + VERCEL_PROJECT_ID elsewhere.
 */

const API_BASE = "https://api.vercel.com";

interface Creds {
  token: string;
  teamId?: string;
  projectId?: string;
}

function creds(): Creds {
  const oidc = process.env.VERCEL_OIDC_TOKEN;
  if (oidc) {
    try {
      const claims = JSON.parse(
        Buffer.from(oidc.split(".")[1], "base64url").toString(),
      ) as { owner_id?: string; project_id?: string };
      return {
        token: oidc,
        teamId: claims.owner_id,
        projectId: claims.project_id,
      };
    } catch {}
  }
  const {
    VERCEL_TOKEN: token,
    VERCEL_TEAM_ID: teamId,
    VERCEL_PROJECT_ID: projectId,
  } = process.env;
  if (token && teamId && projectId) return { token, teamId, projectId };
  throw new Error(
    "sandbox credentials: set VERCEL_OIDC_TOKEN (on Vercel) or VERCEL_TOKEN + VERCEL_TEAM_ID + VERCEL_PROJECT_ID",
  );
}

async function api(
  path: string,
  opts: {
    method?: string;
    body?: unknown;
    query?: Record<string, string | undefined>;
    signal?: AbortSignal;
  } = {},
  // biome-ignore lint/suspicious/noExplicitAny: API responses are parsed loosely
): Promise<any> {
  const { token, teamId } = creds();
  const url = new URL(`${API_BASE}${path}`);
  if (teamId) url.searchParams.set("teamId", teamId);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, v);
  }
  const res = await fetch(url, {
    method: opts.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: opts.signal,
  });
  const json = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(
      `sandbox api ${res.status} ${opts.method ?? "GET"} ${path}: ${json.error?.message ?? res.statusText}`,
    );
  }
  return json;
}

export interface SandboxRoute {
  port: number;
  subdomain: string;
}

export interface SandboxSession {
  sessionId: string;
  routes: SandboxRoute[];
}

export async function createSandbox(params: {
  name: string;
  image: string;
  ports: number[];
  timeout: number;
  vcpus?: number;
  persistent?: boolean;
  env?: Record<string, string>;
  tags?: Record<string, string>;
}): Promise<SandboxSession> {
  const { projectId } = creds();
  const data = await api("/v3/sandboxes", {
    method: "POST",
    body: {
      projectId,
      name: params.name,
      image: params.image,
      ports: params.ports,
      timeout: params.timeout,
      resources: params.vcpus ? { vcpus: params.vcpus } : undefined,
      persistent: params.persistent,
      env: params.env,
      tags: params.tags,
    },
    signal: AbortSignal.timeout(120_000),
  });
  return { sessionId: data.session.id, routes: data.routes ?? [] };
}

export async function getSandbox(
  name: string,
  resume = false,
): Promise<SandboxSession> {
  const { projectId } = creds();
  const data = await api(`/v2/sandboxes/${encodeURIComponent(name)}`, {
    query: { projectId, resume: resume ? "true" : undefined },
    signal: AbortSignal.timeout(120_000),
  });
  return { sessionId: data.session.id, routes: data.routes ?? [] };
}

/** Fire-and-forget command start (no `wait` → detached, returns immediately). */
export async function runCommand(
  sessionId: string,
  params: {
    command: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
  },
): Promise<void> {
  await api(`/v2/sandboxes/sessions/${sessionId}/cmd`, {
    method: "POST",
    body: {
      command: params.command,
      args: params.args,
      cwd: params.cwd,
      env: params.env,
    },
    signal: AbortSignal.timeout(30_000),
  });
}

export async function deleteSandbox(name: string): Promise<void> {
  const { projectId } = creds();
  await api(`/v2/sandboxes/${encodeURIComponent(name)}`, {
    method: "DELETE",
    query: { projectId, deleteOrphanSnapshots: "true" },
    signal: AbortSignal.timeout(30_000),
  });
}

/** Resolve the public URL for an exposed port: https://<subdomain>.vercel.run */
export function domain(routes: SandboxRoute[], port: number): string {
  const route = routes.find((r) => r.port === port);
  if (!route) throw new Error(`no route for port ${port}`);
  return `https://${route.subdomain}.vercel.run`;
}
