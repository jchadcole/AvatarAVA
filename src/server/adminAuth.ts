import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/**
 * Sign-in for the admin page. The admin types ADMIN_PASSWORD once; the server
 * answers with a session cookie (HttpOnly, SameSite=Strict, Secure over HTTPS)
 * and a CSRF token the page sends back on every change. Sessions end after
 * 30 minutes idle or 8 hours in all. Wrong passwords lock the address out for
 * longer and longer, and a burst of failures from anywhere pauses all sign-ins.
 */

export const MIN_PASSWORD_LENGTH = 16;
const COOKIE = "ava_admin";
const IDLE_MS = 30 * 60_000;
const MAX_AGE_MS = 8 * 60 * 60_000;
/** Wrong tries an address gets before it is locked out; each later one doubles the lockout. */
const FREE_TRIES = 5;
const FIRST_LOCK_MS = 60_000;
const MAX_LOCK_MS = 60 * 60_000;
/** Failures from all addresses within an hour that pause every sign-in for 15 minutes. */
const GLOBAL_FAILURES = 50;
const GLOBAL_PAUSE_MS = 15 * 60_000;

const WEAK = ["password", "changeme", "admin", "genesys", "avatar", "123456", "qwerty", "letmein", "welcome"];

/** Why a password is too weak for the admin page, or null when it is strong enough. */
export function passwordProblem(password: string): string | null {
  if (password.startsWith("op://")) {
    return "ADMIN_PASSWORD is a 1Password reference that was not filled in. Start the server with: op run --env-file=.env -- npm start";
  }
  if (password.length < MIN_PASSWORD_LENGTH) return `ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (password.length < 24 && classes < 3) {
    return "ADMIN_PASSWORD needs three of: lowercase, uppercase, digits, symbols (or use 24+ characters, e.g. a 1Password passphrase).";
  }
  if (new Set(password).size < 8) return "ADMIN_PASSWORD repeats too few different characters.";
  const lower = password.toLowerCase();
  const rest = WEAK.reduce((text, word) => text.replaceAll(word, ""), lower).replace(/(0123456789|123456789|12345678|1234)/g, "");
  if (rest.length < 12) {
    return "ADMIN_PASSWORD is built on a common word. Use a generated password.";
  }
  return null;
}

interface Session {
  csrf: string;
  created: number;
  lastSeen: number;
}

export class AdminAuth {
  /** Null when the admin page is on; otherwise why it is off. */
  readonly offReason: string | null;
  private readonly expected: Buffer | null;
  private readonly sessions = new Map<string, Session>();
  private readonly failures = new Map<string, { count: number; lockedUntil: number }>();
  private recentFailures: number[] = [];
  private pausedUntil = 0;

  constructor(password: string | undefined, private readonly now: () => number = Date.now) {
    if (!password) this.offReason = "The admin page is off. Set ADMIN_PASSWORD (see the README) and restart the kiosk server.";
    else this.offReason = passwordProblem(password);
    this.expected = this.offReason ? null : digest(password!);
  }

  /** POST /login with { password }. */
  login = (req: Request, res: Response): void => {
    if (this.refuseIfOff(res)) return;
    const address = req.ip ?? "unknown";
    const now = this.now();
    const record = this.failures.get(address);
    if (now < this.pausedUntil) {
      res.status(429).json({ error: "Too many wrong passwords. Sign-in is paused for a few minutes." });
      return;
    }
    if (record && now < record.lockedUntil) {
      res.status(429).json({ error: `Too many wrong passwords. Try again in ${Math.ceil((record.lockedUntil - now) / 60_000)} min.` });
      return;
    }
    const given = typeof req.body?.password === "string" ? req.body.password : "";
    if (given && timingSafeEqual(digest(given), this.expected!)) {
      this.failures.delete(address);
      this.startSession(req, res);
      return;
    }
    this.fail(address, now);
    res.status(401).json({ error: "Wrong admin password." });
  };

  /** POST /logout. */
  logout = (req: Request, res: Response): void => {
    const id = sessionId(req);
    if (id) this.sessions.delete(id);
    res.setHeader("Set-Cookie", cookie(req, "", 0));
    res.json({ ok: true });
  };

  /** GET /session: the CSRF token for a page that is still signed in (after a reload). */
  session = (req: Request, res: Response): void => {
    if (this.refuseIfOff(res)) return;
    const session = this.valid(req);
    if (!session) {
      res.status(401).json({ error: "Not signed in." });
      return;
    }
    res.json({ csrfToken: session.csrf });
  };

  /** True when this request comes from a signed-in admin page (for links such as the Genesys sign-in). */
  signedIn(req: Request): boolean {
    return !this.offReason && this.valid(req) !== null;
  }

  /** Guards every other admin call: a live session, and for changes the CSRF token and a same-site origin. */
  require = (req: Request, res: Response, next: NextFunction): void => {
    if (this.refuseIfOff(res)) return;
    const session = this.valid(req);
    if (!session) {
      res.status(401).json({ error: "Your admin session ended. Sign in again." });
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      const token = req.get("x-csrf-token") ?? "";
      if (!token || !safeEqual(token, session.csrf) || !sameOrigin(req)) {
        res.status(403).json({ error: "This change did not come from the admin page. Reload it and try again." });
        return;
      }
    }
    next();
  };

  private startSession(req: Request, res: Response): void {
    // Drop expired sessions so the map cannot grow without bound.
    for (const [id, s] of this.sessions) if (this.expired(s)) this.sessions.delete(id);
    const id = randomBytes(32).toString("base64url");
    const session = { csrf: randomBytes(32).toString("base64url"), created: this.now(), lastSeen: this.now() };
    this.sessions.set(id, session);
    res.setHeader("Set-Cookie", cookie(req, id, MAX_AGE_MS / 1000));
    res.json({ csrfToken: session.csrf });
  }

  private valid(req: Request): Session | null {
    const id = sessionId(req);
    const session = id ? this.sessions.get(id) : undefined;
    if (!id || !session) return null;
    if (this.expired(session)) {
      this.sessions.delete(id);
      return null;
    }
    session.lastSeen = this.now();
    return session;
  }

  private expired(session: Session): boolean {
    const now = this.now();
    return now - session.lastSeen > IDLE_MS || now - session.created > MAX_AGE_MS;
  }

  private fail(address: string, now: number): void {
    const record = this.failures.get(address) ?? { count: 0, lockedUntil: 0 };
    record.count++;
    if (record.count >= FREE_TRIES) {
      const lock = Math.min(FIRST_LOCK_MS * 2 ** (record.count - FREE_TRIES), MAX_LOCK_MS);
      record.lockedUntil = now + lock;
      console.warn(`ADMIN: ${record.count} wrong passwords from ${address}; sign-in locked for ${Math.round(lock / 60_000)} min.`);
    }
    this.failures.set(address, record);
    this.recentFailures = [...this.recentFailures.filter((t) => now - t < 60 * 60_000), now];
    if (this.recentFailures.length >= GLOBAL_FAILURES) {
      this.pausedUntil = now + GLOBAL_PAUSE_MS;
      this.recentFailures = [];
      console.warn("ADMIN: many wrong passwords from several places; all admin sign-ins paused for 15 min.");
    }
  }

  private refuseIfOff(res: Response): boolean {
    if (!this.offReason) return false;
    res.status(503).json({ error: this.offReason });
    return true;
  }
}

function sessionId(req: Request): string | null {
  const header = req.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=") || null;
  }
  return null;
}

/** HTTPS directly or behind a proxy that says so. */
function isHttps(req: Request): boolean {
  return req.secure || req.get("x-forwarded-proto") === "https";
}

function cookie(req: Request, value: string, maxAgeSeconds: number): string {
  return [
    `${COOKIE}=${value}`,
    "Path=/api/admin",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
    ...(isHttps(req) ? ["Secure"] : []),
  ].join("; ");
}

/** A browser sends Origin on changes; it must be this server. */
function sameOrigin(req: Request): boolean {
  const origin = req.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === req.get("host");
  } catch {
    return false;
  }
}

function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}
