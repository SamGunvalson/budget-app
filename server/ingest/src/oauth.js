// Google OAuth for a "Desktop app" client, using PKCE and a loopback redirect.
//
// The service usually runs headless, so `authorize` uses copy and paste: you
// open the printed URL, approve, and your browser is sent to
// http://127.0.0.1:<port>/?code=... — which will not load, and does not need
// to. You paste that address back into the terminal.

import { createHash, randomBytes } from "node:crypto";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

export class ReauthorizeError extends Error {
  constructor(message) {
    super(message);
    this.name = "ReauthorizeError";
  }
}

export function createPkce() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge, state: randomBytes(16).toString("base64url") };
}

export function buildAuthUrl({ clientId, redirectUri, challenge, state }) {
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    access_type: "offline",
    prompt: "consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  }).toString();
  return url.toString();
}

/** Accept the pasted redirect address (or a bare code) and return the code. */
export function parseRedirectInput(input, expectedState) {
  const text = String(input ?? "").trim();
  if (!text) throw new Error("Nothing was pasted.");
  if (!/^https?:\/\//i.test(text)) return text;
  const url = new URL(text);
  const error = url.searchParams.get("error");
  if (error) throw new Error(`Google returned an error: ${error}`);
  if (url.searchParams.get("state") !== expectedState) {
    throw new Error("The pasted address is from a different sign-in attempt. Run authorize again.");
  }
  const code = url.searchParams.get("code");
  if (!code) throw new Error("The pasted address has no code in it.");
  return code;
}

async function postToken(fetchImpl, params) {
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

export async function exchangeCode({ clientId, clientSecret, redirectUri, code, verifier, fetchImpl = fetch }) {
  const { ok, body } = await postToken(fetchImpl, {
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
  });
  if (!ok) throw new Error(`Google rejected the code: ${body.error || "unknown error"}`);
  if (!body.refresh_token) {
    throw new Error("Google did not return a refresh token. Remove the app's access at myaccount.google.com/permissions and try again.");
  }
  if (!String(body.scope || "").split(" ").includes(GMAIL_SCOPE)) {
    throw new Error("Gmail read access was not granted. Tick the Gmail permission on the consent screen.");
  }
  return { refresh_token: body.refresh_token, scope: body.scope };
}

/**
 * Hands out short-lived access tokens from the stored refresh token, caching
 * each until shortly before it expires.
 */
export function createAccessTokenSource({ clientId, clientSecret, loadToken, fetchImpl = fetch, now = Date.now }) {
  let cached = null;
  return {
    invalidate() {
      cached = null;
    },
    async get() {
      if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
      const stored = loadToken();
      if (!stored) throw new ReauthorizeError("No Gmail authorization found. Run the authorize command.");
      const { ok, status, body } = await postToken(fetchImpl, {
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: stored.refresh_token,
        grant_type: "refresh_token",
      });
      if (!ok) {
        if (body.error === "invalid_grant" || status === 401) {
          throw new ReauthorizeError("Gmail authorization expired or was revoked. Run the authorize command again.");
        }
        throw new Error(`Token refresh failed (${status} ${body.error || ""})`.trim());
      }
      cached = { token: body.access_token, expiresAt: now() + (Number(body.expires_in) || 3600) * 1000 };
      return cached.token;
    },
  };
}
