import { createHash, timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { ShowFile } from "./config.ts";
import { ProfileError, type ProfileEdit, type ProfileStore } from "./profiles.ts";

/** What the admin API needs from the running kiosk server. */
export interface AdminHost {
  store: ProfileStore;
  /** The profile the kiosks are using now. */
  active(): string;
  /** Makes `name` the active profile: builds it, swaps it in and tells every kiosk. Throws if it cannot start. */
  activate(name: string): void;
  /** Checks that the edited profile would start (its face, voice and brain), without swapping it in. */
  check(name: string, edit: ProfileEdit): void;
  /** The active profile's files changed on disk: reload it and tell every kiosk. */
  reload(): void;
  /** Kiosk pages connected now. */
  kioskCount(): number;
  /** .env settings that win over a profile's own, e.g. ["AVA_RENDERER=anam"]. */
  overrides(): string[];
  /** One line on what the active profile is running, e.g. its face, voice and brain. */
  summary(): Record<string, string>;
}

/**
 * The admin API under /api/admin. Every call needs the shared ADMIN_PASSWORD as
 * a bearer token; with no ADMIN_PASSWORD set, the admin page is turned off.
 */
export function adminRouter(host: AdminHost, password: string | undefined): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: "5mb" }));
  router.use(requirePassword(password));

  router.get("/state", (_req, res) => {
    const active = host.active();
    res.json({
      active,
      profiles: host.store.list().map((name) => {
        const show = safeShow(host, name);
        return { name, avatarName: show?.avatarName ?? "", eventName: show?.eventName ?? "", company: show?.company ?? "" };
      }),
      kiosks: host.kioskCount(),
      overrides: host.overrides(),
      running: host.summary(),
    });
  });

  router.get("/profiles/:name", (req, res) => {
    const name = String(req.params.name);
    const files = host.store.read(name);
    // Every setting with its default filled in, so the form can show what the kiosk uses.
    const effective = ShowFile.safeParse(files.show).data ?? null;
    res.json({ name, active: name === host.active(), ...files, effective });
  });

  router.put("/profiles/:name", (req, res) => {
    const name = String(req.params.name);
    const edit = toEdit(req.body);
    host.store.preview(name, edit);
    const isActive = name === host.active();
    if (isActive) host.check(name, edit);
    host.store.write(name, edit);
    if (isActive) host.reload();
    res.json({ ok: true, live: isActive });
  });

  router.post("/profiles", (req, res) => {
    const name = String(req.body?.name ?? "").trim();
    const from = String(req.body?.from ?? host.active());
    host.store.create(name, from);
    res.status(201).json({ ok: true, name });
  });

  router.post("/active", (req, res) => {
    const name = String(req.body?.name ?? "");
    host.activate(name);
    res.json({ ok: true, active: host.active() });
  });

  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof ProfileError || err instanceof StartError) {
      res.status(400).json({ error: message });
      return;
    }
    console.error(`ADMIN ERROR: ${message}`);
    res.status(500).json({ error: message });
  });

  return router;
}

/** A profile that is valid but could not start (e.g. its face needs a key that .env lacks). */
export class StartError extends Error {}

function toEdit(body: unknown): ProfileEdit {
  const b = (body ?? {}) as Record<string, unknown>;
  const edit: ProfileEdit = {};
  if (b.show !== undefined) {
    if (typeof b.show !== "object" || b.show === null || Array.isArray(b.show)) throw new ProfileError("show must be an object.");
    edit.show = b.show;
  }
  if (b.persona !== undefined) {
    if (typeof b.persona !== "string") throw new ProfileError("persona must be text.");
    edit.persona = b.persona;
  }
  if (b.knowledge !== undefined) {
    if (!Array.isArray(b.knowledge)) throw new ProfileError("knowledge must be a list of files.");
    edit.knowledge = b.knowledge.map((file) => {
      if (typeof file?.name !== "string" || typeof file?.text !== "string") {
        throw new ProfileError("Each knowledge file needs a name and text.");
      }
      return { name: file.name, text: file.text };
    });
  }
  return edit;
}

function safeShow(host: AdminHost, name: string): Record<string, string> | null {
  try {
    return host.store.read(name).show as Record<string, string>;
  } catch {
    return null;
  }
}

/** Failed tries per address in the current minute, to slow down password guessing. */
const failures = new Map<string, { count: number; since: number }>();
const MAX_FAILURES_PER_MINUTE = 10;

function requirePassword(password: string | undefined) {
  const expected = password ? digest(password) : null;
  return (req: Request, res: Response, next: NextFunction) => {
    if (!expected) {
      res.status(503).json({ error: "The admin page is off. Set ADMIN_PASSWORD in .env and restart the kiosk server." });
      return;
    }
    const address = req.ip ?? "unknown";
    const now = Date.now();
    const record = failures.get(address);
    if (record && now - record.since < 60_000 && record.count >= MAX_FAILURES_PER_MINUTE) {
      res.status(429).json({ error: "Too many wrong passwords. Wait a minute and try again." });
      return;
    }
    const given = /^Bearer (.+)$/.exec(req.get("authorization") ?? "")?.[1] ?? "";
    if (given && timingSafeEqual(digest(given), expected)) {
      failures.delete(address);
      next();
      return;
    }
    if (!record || now - record.since >= 60_000) failures.set(address, { count: 1, since: now });
    else record.count++;
    res.status(401).json({ error: "Wrong admin password." });
  };
}

function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}
