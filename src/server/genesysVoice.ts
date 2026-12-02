import { randomBytes } from "node:crypto";

/**
 * Sign-in for the Genesys voice call (Version 3). The kiosk's browser places the
 * call with the Genesys Cloud WebRTC SDK, which only works for a signed-in
 * Genesys user with a WebRTC phone. Staff sign that user in once (Code
 * Authorization grant); the server keeps the tokens in memory only and
 * refreshes them, so the kiosk can call all day. A restart means signing in
 * again. Nothing is written to disk.
 */
export interface VoiceClient {
  region: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

interface Tokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  user?: string;
}

/** Refresh this long before the token runs out, so a call never starts on a dying token. */
const REFRESH_EARLY_MS = 10 * 60_000;
const STATE_TTL_MS = 10 * 60_000;

export class GenesysVoiceAuth {
  private tokens = new Map<string, Tokens>();
  private states = new Map<string, { key: string; client: VoiceClient; at: number }>();
  private refreshing = new Map<string, Promise<Tokens>>();

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private key(client: VoiceClient): string {
    return `${client.region}|${client.clientId}`;
  }

  /** The Genesys login page to send staff to. */
  loginUrl(client: VoiceClient): string {
    for (const [state, entry] of this.states) if (this.now() - entry.at > STATE_TTL_MS) this.states.delete(state);
    const state = randomBytes(24).toString("base64url");
    this.states.set(state, { key: this.key(client), client, at: this.now() });
    const url = new URL(`https://login.${client.region}/oauth/authorize`);
    url.searchParams.set("client_id", client.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", client.redirectUri);
    url.searchParams.set("state", state);
    return url.toString();
  }

  /** Genesys sent the browser back with a code: swap it for tokens. Returns who signed in. */
  async callback(code: string, state: string): Promise<string> {
    const entry = this.states.get(state);
    this.states.delete(state);
    if (!entry || this.now() - entry.at > STATE_TTL_MS) throw new Error("This sign-in link expired or was already used. Start the sign-in again.");
    const tokens = await this.tokenRequest(entry.client, {
      grant_type: "authorization_code",
      code,
      redirect_uri: entry.client.redirectUri,
    });
    tokens.user = await this.whoAmI(entry.client.region, tokens.accessToken).catch(() => undefined);
    this.tokens.set(entry.key, tokens);
    return tokens.user ?? "the Genesys user";
  }

  /** Who is signed in for this client, if anyone. */
  signedInAs(client: VoiceClient): string | null {
    const tokens = this.tokens.get(this.key(client));
    if (!tokens) return null;
    if (!tokens.refreshToken && tokens.expiresAt <= this.now()) return null;
    return tokens.user ?? "a Genesys user";
  }

  /** A fresh access token for the kiosk, or null when staff need to sign in. */
  async accessToken(client: VoiceClient): Promise<{ token: string; expiresAt: number } | null> {
    const key = this.key(client);
    let tokens = this.tokens.get(key);
    if (!tokens) return null;
    if (tokens.expiresAt - this.now() < REFRESH_EARLY_MS) {
      if (!tokens.refreshToken) {
        if (tokens.expiresAt <= this.now()) {
          this.tokens.delete(key);
          return null;
        }
      } else {
        let pending = this.refreshing.get(key);
        if (!pending) {
          const user = tokens.user;
          pending = this.tokenRequest(client, { grant_type: "refresh_token", refresh_token: tokens.refreshToken }).then((fresh) => ({
            ...fresh,
            refreshToken: fresh.refreshToken ?? tokens!.refreshToken,
            user,
          }));
          this.refreshing.set(key, pending);
          pending.finally(() => this.refreshing.delete(key)).catch(() => {});
        }
        try {
          tokens = await pending;
          this.tokens.set(key, tokens);
        } catch (err) {
          // A refused refresh means the sign-in is over; anything else, keep the old token while it lasts.
          if (/\b(400|401)\b/.test(String(err)) || tokens.expiresAt <= this.now()) this.tokens.delete(key);
          console.warn(`GENESYS VOICE: could not refresh the sign-in. ${(err as Error).message}`);
          if (!this.tokens.has(key)) return null;
        }
      }
    }
    return { token: tokens.accessToken, expiresAt: tokens.expiresAt };
  }

  signOut(client: VoiceClient): void {
    this.tokens.delete(this.key(client));
  }

  private async tokenRequest(client: VoiceClient, form: Record<string, string>): Promise<Tokens> {
    const res = await this.fetchFn(`https://login.${client.region}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString("base64")}`,
      },
      body: new URLSearchParams(form).toString(),
    });
    if (!res.ok) throw new Error(`Genesys sign-in answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("Genesys sign-in sent no access token.");
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: this.now() + (body.expires_in ?? 3600) * 1000,
    };
  }

  private async whoAmI(region: string, token: string): Promise<string> {
    const res = await this.fetchFn(`https://api.${region}/api/v2/users/me`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(String(res.status));
    const me = (await res.json()) as { name?: string; email?: string };
    return me.name || me.email || "the Genesys user";
  }
}

/** True for a request from this computer itself (the booth PC's own browser). */
export function isLoopback(address: string | undefined): boolean {
  return !!address && (address === "::1" || address.startsWith("127.") || address === "::ffff:127.0.0.1");
}
