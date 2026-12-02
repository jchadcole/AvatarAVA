import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";

/**
 * Pieces for running Ava on a public host such as Render, where anyone on the
 * internet can reach the kiosk page and every visit spends Claude, ElevenLabs
 * and Deepgram credits: profiles kept on a persistent disk, an access code for
 * the kiosk, and a daily usage cap. None of it is on for a local booth run
 * unless its environment variable is set.
 */

// ---- Profiles on a persistent disk -------------------------------------------

/**
 * Copies the profiles that ship with the code (repo shows/) into the data
 * folder (SHOWS_DIR, on the host's persistent disk) the first time each one is
 * seen. A profile already on the disk is never overwritten, so admin-page edits,
 * uploaded pictures and the change log survive every deploy.
 */
export function seedShows(fromDir: string, toDir: string): string[] {
  if (path.resolve(fromDir) === path.resolve(toDir)) return [];
  fs.mkdirSync(toDir, { recursive: true });
  const copied: string[] = [];
  for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (!fs.existsSync(path.join(fromDir, entry.name, "show.json"))) continue;
    const target = path.join(toDir, entry.name);
    if (fs.existsSync(target)) continue;
    fs.cpSync(path.join(fromDir, entry.name), target, { recursive: true });
    copied.push(entry.name);
  }
  return copied;
}

// ---- Kiosk access code ---------------------------------------------------------

const ACCESS_COOKIE = "ava_access";
export const MIN_ACCESS_CODE_LENGTH = 8;
/** Wrong codes an address gets in LOCK_MS before it must wait. */
const FREE_TRIES = 10;
const LOCK_MS = 15 * 60_000;

/** Paths anyone may reach: the sign-in page, health checks, and the admin page (it has its own password). */
function isOpenPath(p: string): boolean {
  return (
    p === "/access" ||
    p === "/api/health" ||
    p === "/api/version" ||
    p === "/admin" ||
    p.startsWith("/admin.") ||
    p.startsWith("/api/admin/") ||
    p === "/api/admin"
  );
}

/** Paths that need the code: the pages and the calls that start a visit. Scripts, styles and pictures stay open. */
function isGuardedPath(p: string): boolean {
  if (isOpenPath(p)) return false;
  return p === "/" || p.endsWith(".html") || p.startsWith("/api/") || p.startsWith("/show-assets/");
}

/**
 * KIOSK_ACCESS_CODE: one or more codes (comma separated). When set, the kiosk
 * and backstage pages ask for a code once, then remember the browser for
 * KIOSK_ACCESS_DAYS (default 14). Changing the codes signs every browser out.
 */
export class KioskGate {
  readonly enabled: boolean;
  /** Why the gate could not turn on, when a code was given but is too short. */
  readonly problem: string | null;
  private readonly codes: Buffer[];
  private readonly key: Buffer;
  private readonly maxAgeMs: number;
  private readonly failures = new Map<string, { count: number; since: number }>();

  constructor(
    codesText: string | undefined,
    days = 14,
    private readonly now: () => number = Date.now,
  ) {
    const codes = (codesText ?? "")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    const short = codes.find((c) => c.length < MIN_ACCESS_CODE_LENGTH);
    this.problem = short ? `KIOSK_ACCESS_CODE: each code must be at least ${MIN_ACCESS_CODE_LENGTH} characters.` : null;
    // A short code still turns the gate on (failing closed), it just can't be used to sign in.
    this.enabled = codes.length > 0;
    this.codes = codes.filter((c) => c.length >= MIN_ACCESS_CODE_LENGTH).map(digest);
    this.key = createHash("sha256").update(`ava-kiosk-access\0${[...codes].sort().join("\0")}`).digest();
    this.maxAgeMs = Math.max(1, days) * 24 * 60 * 60_000;
  }

  /** True when this request's browser has signed in (or no code is set). */
  allowed(req: http.IncomingMessage): boolean {
    if (!this.enabled) return true;
    const token = readCookie(req.headers.cookie, ACCESS_COOKIE);
    if (!token) return false;
    const [expires, mac] = token.split(".");
    if (!expires || !mac || !/^\d+$/.test(expires) || Number(expires) < this.now()) return false;
    return safeEqual(mac, this.sign(expires));
  }

  /** Express middleware: sends visitors without the code to the sign-in page. */
  guard = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.enabled || !isGuardedPath(req.path) || this.allowed(req)) {
      next();
      return;
    }
    if (req.path.startsWith("/api/")) {
      res.status(401).json({ error: "Enter the kiosk access code first." });
      return;
    }
    res.redirect(302, `/access?next=${encodeURIComponent(safeNext(req.originalUrl))}`);
  };

  /** GET /access: the sign-in form. */
  page = (req: Request, res: Response): void => {
    this.sendPage(res, 200, "", safeNext(String(req.query.next ?? "/")));
  };

  /** POST /access (form): checks the code, sets the cookie and goes back to the page. */
  login = (req: Request, res: Response): void => {
    const next = safeNext(String(req.body?.next ?? "/"));
    if (!this.enabled) {
      res.redirect(303, next);
      return;
    }
    const address = req.ip ?? "unknown";
    const now = this.now();
    const record = this.failures.get(address);
    if (record && now - record.since > LOCK_MS) this.failures.delete(address);
    const current = this.failures.get(address);
    if (current && current.count >= FREE_TRIES) {
      this.sendPage(res, 429, "Too many wrong codes. Try again in 15 minutes.", next);
      return;
    }
    const given = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    const match = given && this.codes.some((code) => timingSafeEqual(digest(given), code));
    if (!match) {
      this.failures.set(address, { count: (current?.count ?? 0) + 1, since: current?.since ?? now });
      if ((current?.count ?? 0) + 1 === FREE_TRIES) console.warn(`ACCESS: ${FREE_TRIES} wrong kiosk codes from ${address}; it waits 15 min.`);
      this.sendPage(res, 401, "That code didn't work.", next);
      return;
    }
    this.failures.delete(address);
    const expires = String(now + this.maxAgeMs);
    const secure = req.secure || req.get("x-forwarded-proto") === "https";
    res.setHeader(
      "Set-Cookie",
      [`${ACCESS_COOKIE}=${expires}.${this.sign(expires)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${Math.floor(this.maxAgeMs / 1000)}`, ...(secure ? ["Secure"] : [])].join(
        "; ",
      ),
    );
    res.redirect(303, next);
  };

  private sign(expires: string): string {
    return createHmac("sha256", this.key).update(expires).digest("base64url");
  }

  private sendPage(res: Response, status: number, error: string, next: string): void {
    res.status(status);
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(accessPage(error, next));
  }
}

/** Only same-site paths, so the sign-in page can't be used to send people elsewhere. */
function safeNext(value: string): string {
  return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") && !value.startsWith("/access") ? value : "/";
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function accessPage(error: string, next: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ava kiosk</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.4 system-ui, sans-serif; background: #0f172a; color: #e2e8f0; }
  form { width: min(360px, calc(100vw - 32px)); display: grid; gap: 12px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  input, button { font: inherit; padding: 12px; border-radius: 10px; border: 1px solid #334155; }
  input { background: #1e293b; color: inherit; }
  button { background: #2563eb; color: white; border: 0; cursor: pointer; }
  .error { color: #fca5a5; min-height: 1.4em; margin: 0; }
</style></head>
<body><form method="post" action="/access">
  <h1>Ava demo</h1>
  <label for="code">Enter the access code you were given.</label>
  <input id="code" name="code" type="password" autocomplete="current-password" required autofocus>
  <input type="hidden" name="next" value="${escapeHtml(next)}">
  <button type="submit">Continue</button>
  <p class="error">${escapeHtml(error)}</p>
</form></body></html>`;
}

function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

// ---- Daily usage cap -------------------------------------------------------------

export interface UsageLimits {
  /** MAX_VISITS_PER_DAY: kiosk visits plus phone calls. */
  visitsPerDay?: number;
  /** MAX_TURNS_PER_DAY: questions visitors ask (each one is a Claude or AVA answer and a voiced reply). */
  turnsPerDay?: number;
}

interface UsageDay {
  day: string;
  visits: number;
  turns: number;
  refused: number;
}

/**
 * Counts visits and questions per day and says no once a limit is reached, so a
 * shared link can't run up the Claude, ElevenLabs and Deepgram bills. The count
 * is kept in a small file (on the persistent disk on Render) so a restart does
 * not reset it. The day is the calendar day in USAGE_TIME_ZONE (default UTC).
 */
export class UsageCap {
  private state: UsageDay;

  constructor(
    private readonly file: string | null,
    readonly limits: UsageLimits,
    private readonly timeZone = "UTC",
    private readonly now: () => number = Date.now,
  ) {
    this.state = { day: this.today(), visits: 0, turns: 0, refused: 0 };
    if (file) {
      try {
        const saved = JSON.parse(fs.readFileSync(file, "utf8")) as UsageDay;
        if (saved.day === this.state.day) this.state = { ...this.state, ...saved };
      } catch {
        // first run, or an unreadable file: start counting from zero
      }
    }
  }

  get enabled(): boolean {
    return Boolean(this.limits.visitsPerDay || this.limits.turnsPerDay);
  }

  /** Today's counts, for the logs and the health check. */
  counts(): UsageDay {
    this.roll();
    return { ...this.state };
  }

  /** A new visit or call wants to start. False (and counted as refused) once today's visits are used up. */
  startVisit(): boolean {
    return this.take("visits", this.limits.visitsPerDay);
  }

  /** A visitor asked something. False once today's questions are used up. */
  turn(): boolean {
    return this.take("turns", this.limits.turnsPerDay);
  }

  private take(kind: "visits" | "turns", limit: number | undefined): boolean {
    this.roll();
    if (limit && this.state[kind] >= limit) {
      this.state.refused++;
      if (this.state.refused === 1) console.warn(`USAGE: today's limit of ${limit} ${kind} is reached; Ava turns visitors away until tomorrow (${this.timeZone}).`);
      this.save();
      return false;
    }
    this.state[kind]++;
    this.save();
    return true;
  }

  private roll(): void {
    const day = this.today();
    if (day !== this.state.day) this.state = { day, visits: 0, turns: 0, refused: 0 };
  }

  private today(): string {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", { timeZone: this.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(this.now());
  }

  private save(): void {
    if (!this.file) return;
    const temp = `${this.file}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(this.state));
      fs.renameSync(temp, this.file);
    } catch (err) {
      console.warn(`USAGE: could not save today's counts (${(err as Error).message}).`);
    }
  }
}

/** A positive whole number from an environment variable, or undefined when unset, 0 or not a number. */
export function positiveInt(value: string | undefined): number | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}
