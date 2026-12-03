import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AdminAuth } from "./adminAuth.ts";
import { ShowFile } from "./config.ts";
import { ProfileError, type ProfileEdit, type ProfileStore, type RevisionAction } from "./profiles.ts";
import { defaultTvImage, saveUpload, sceneForKiosk, UPLOAD_LIMIT_BYTES, UploadError } from "./sceneAssets.ts";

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
  /** Speaks `text` with an ElevenLabs voice, as a WAV file, so the admin page can play a sample. Throws without ELEVENLABS_API_KEY. */
  voiceSample(voiceId: string, text: string): Promise<Buffer>;
}

/**
 * The admin API under /api/admin. Signing in with ADMIN_PASSWORD starts a
 * session (see AdminAuth); every other call needs it. With no strong
 * ADMIN_PASSWORD set, the admin page is turned off.
 */
export function adminRouter(host: AdminHost, auth: AdminAuth): express.Router {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  router.use(express.json({ limit: "5mb" }));
  router.post("/login", auth.login);
  router.post("/logout", auth.logout);
  router.get("/session", auth.session);
  router.use(auth.require);

  router.get("/state", (_req, res) => {
    const active = host.active();
    res.json({
      active,
      profiles: host.store.list().map((name) => {
        const show = safeShow(host, name);
        return {
          name,
          avatarName: show?.avatarName ?? "",
          eventName: show?.eventName ?? "",
          company: show?.company ?? "",
          version: typeof show?.version === "number" ? show.version : null,
          versionName: typeof show?.versionName === "string" ? show.versionName : "",
        };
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
    const note = typeof req.body?.note === "string" ? req.body.note : "";
    res.json(apply(name, edit, "save", note));
  });

  // ---- Scene pictures ----------------------------------------------------
  //
  // The admin page uploads agency pictures (TV image, headset logo, mascot) into
  // the profile's assets/uploads/ folder, then saves their names in show.json like
  // any other setting, so the change log and rollback cover them too.

  router.post(
    "/profiles/:name/assets",
    express.raw({ type: () => true, limit: UPLOAD_LIMIT_BYTES }),
    (req, res) => {
      const name = String(req.params.name);
      host.store.read(name); // the profile must exist
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      res.status(201).json({ path: saveUpload(path.join(host.store.dir(name), "assets"), data) });
    },
  );

  // A profile's pictures for the admin page's preview, active or not.
  router.get("/profiles/:name/assets/*file", (req, res, next) => {
    const name = String(req.params.name);
    if (!host.store.exists(name)) return next();
    const file = ([] as string[]).concat(req.params.file as string | string[]).join("/");
    res.sendFile(file, { root: path.join(host.store.dir(name), "assets"), dotfiles: "deny" }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: "No such picture." });
    });
  });

  /** The scene as a kiosk would draw it with these (unsaved) settings, for the admin page's preview. */
  router.post("/profiles/:name/scene-preview", (req, res) => {
    const name = String(req.params.name);
    const files = host.store.preview(name, { show: req.body?.show });
    const scene = files.show.screen.scene;
    res.json({
      scene: sceneForKiosk(scene, `/api/admin/profiles/${encodeURIComponent(name)}/assets`, defaultTvImage(files.show.version)),
      avaName: files.show.screen.avaName,
      avatarName: files.show.avatarName,
    });
  });

  /** A short clip of an ElevenLabs voice, so a voice can be heard before it is saved to a profile. */
  router.post("/voice-sample", async (req, res) => {
    const voiceId = typeof req.body?.voiceId === "string" ? req.body.voiceId.trim() : "";
    const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 300) : "";
    if (!/^[A-Za-z0-9]{10,40}$/.test(voiceId)) throw new ProfileError("That is not an ElevenLabs voice ID.");
    if (!text) throw new ProfileError("There is nothing to say.");
    let audio: Buffer;
    try {
      audio = await host.voiceSample(voiceId, text);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    res.type("audio/wav").send(audio);
  });

  router.get("/profiles/:name/history", (req, res) => {
    res.json({ entries: host.store.history(String(req.params.name)) });
  });

  // One-click rollback: puts the profile back the way it was at that revision, as a new revision.
  router.post("/profiles/:name/history/:rev/rollback", (req, res) => {
    const name = String(req.params.name);
    const rev = Number(req.params.rev);
    if (!Number.isInteger(rev) || rev < 1) throw new ProfileError("That is not a revision number.");
    res.json(apply(name, host.store.rollbackEdit(name, rev), "rollback", `Rolled back to revision ${rev}`));
  });

  /** Checks, writes and records an edit, and puts it on the kiosks if the profile is live. */
  function apply(name: string, edit: ProfileEdit, action: RevisionAction, note: string) {
    host.store.preview(name, edit);
    const isActive = name === host.active();
    if (isActive) host.check(name, edit);
    host.store.ensureHistory(name);
    host.store.write(name, edit);
    const entry = host.store.record(name, action, note);
    if (isActive) host.reload();
    return { ok: true, live: isActive, rev: entry.rev };
  }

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
    if ((err as { type?: string })?.type === "entity.too.large") {
      res.status(413).json({ error: "That file is too big: pictures can be up to 15 MB." });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof ProfileError || err instanceof StartError || err instanceof UploadError) {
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

function safeShow(host: AdminHost, name: string): Record<string, unknown> | null {
  try {
    return host.store.read(name).show as Record<string, unknown>;
  } catch {
    return null;
  }
}
