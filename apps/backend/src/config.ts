/** "sandbox" runs sessions in Vercel Sandbox microVMs; anything else spawns
 *  local `docker run` under a Bun PTY (development). */
export const SANDBOX_MODE = process.env.RUNNER_MODE === "sandbox";

const LOCAL_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost):3000$/;

/** Browser origins allowed to call the API and open terminal sockets. */
export function isAllowedOrigin(origin: string): boolean {
  if (LOCAL_ORIGIN.test(origin)) return true;
  if (process.env.WEB_ORIGIN && origin === process.env.WEB_ORIGIN) return true;
  const vercel = process.env.VERCEL_URL;
  if (vercel && origin === `https://${vercel}`) return true;
  return false;
}

/** Origins the in-sandbox terminal server should accept, comma-separated. */
export function allowedOriginEnv(): string {
  const origins = ["http://127.0.0.1:3000", "http://localhost:3000"];
  if (process.env.WEB_ORIGIN) origins.push(process.env.WEB_ORIGIN);
  if (process.env.VERCEL_URL) origins.push(`https://${process.env.VERCEL_URL}`);
  return origins.join(",");
}

/** Where the browser can reach this backend's own WS endpoint (local mode). */
export function publicWsUrl(): string {
  return process.env.PUBLIC_WS_URL ?? "ws://127.0.0.1:3001";
}

export function attachTokenSecret(): string {
  const secret = process.env.ATTACH_TOKEN_SECRET;
  if (!secret) {
    throw new Error("ATTACH_TOKEN_SECRET is required in sandbox mode");
  }
  return secret;
}
