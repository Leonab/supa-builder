/**
 * Signed attach tokens for session terminal servers running inside sandboxes.
 * Format: base64url(json).base64url(hmac-sha256(json)).
 * The in-sandbox terminal server verifies the same format — keep in sync with
 * docker/terminal-server.ts.
 */

export interface AttachClaims {
  /** session id the token is valid for */
  sid: string;
  /** user id the token was minted for */
  uid: string;
  /** holder may drive the terminal (session owner only) */
  drv: boolean;
  /** control-channel token (backend → sandbox), never issued to browsers */
  ctl?: boolean;
  exp: number;
}

const encoder = new TextEncoder();

async function key(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

export async function mintAttachToken(
  claims: Omit<AttachClaims, "exp">,
  secret: string,
  ttlMs = 60_000,
): Promise<string> {
  const payload = Buffer.from(
    JSON.stringify({ ...claims, exp: Date.now() + ttlMs }),
  ).toString("base64url");
  const sig = await crypto.subtle.sign(
    "HMAC",
    await key(secret),
    encoder.encode(payload),
  );
  return `${payload}.${Buffer.from(sig).toString("base64url")}`;
}
