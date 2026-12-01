import fs from "node:fs";
import path from "node:path";
import { buildShow, readKnowledgeFiles, ShowFile, type KnowledgeFile, type ShowConfig } from "./config.ts";

/**
 * Ava profiles: each folder in shows/ with a show.json is one profile (its
 * persona, knowledge, face, voice, brain and screen text). One is active at a
 * time; the admin page's choice is kept in shows/.active so it survives a
 * restart, and SHOW in .env is used until someone picks one.
 */
export class ProfileStore {
  readonly stateFile: string;

  constructor(readonly showsDir: string) {
    this.stateFile = path.join(showsDir, ".active");
  }

  /** Profile names, in name order. */
  list(): string[] {
    return fs
      .readdirSync(this.showsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isProfileName(entry.name))
      .filter((entry) => fs.existsSync(path.join(this.showsDir, entry.name, "show.json")))
      .map((entry) => entry.name)
      .sort();
  }

  exists(name: string): boolean {
    return isProfileName(name) && fs.existsSync(path.join(this.dir(name), "show.json"));
  }

  /** The active profile: the admin page's last pick if it still exists, else `fallback` (SHOW). */
  active(fallback: string): string {
    try {
      const picked = fs.readFileSync(this.stateFile, "utf8").trim();
      if (this.exists(picked)) return picked;
    } catch {
      // never picked in the admin page
    }
    return fallback;
  }

  setActive(name: string): void {
    this.mustExist(name);
    writeAtomic(this.stateFile, `${name}\n`);
  }

  dir(name: string): string {
    if (!isProfileName(name)) throw new ProfileError(`"${name}" is not a valid profile name.`);
    return path.join(this.showsDir, name);
  }

  /** What the admin page edits: show.json as written, the persona prompt and the knowledge files. */
  read(name: string): ProfileFiles {
    this.mustExist(name);
    const dir = this.dir(name);
    return {
      show: JSON.parse(fs.readFileSync(path.join(dir, "show.json"), "utf8")),
      persona: readOr(path.join(dir, "persona.md"), ""),
      knowledge: safeKnowledge(dir),
    };
  }

  /**
   * The profile with `edit` applied, checked but not saved: throws a
   * ProfileError naming the problem when show.json would be invalid.
   */
  preview(name: string, edit: ProfileEdit): { files: ProfileFiles; show: ShowConfig } {
    const current = this.read(name);
    const knowledge = edit.replaceKnowledge
      ? mergeKnowledge([], edit.knowledge ?? [])
      : mergeKnowledge(current.knowledge, edit.knowledge ?? []);
    const files: ProfileFiles = {
      show: edit.show ?? current.show,
      persona: edit.persona ?? current.persona,
      knowledge,
    };
    return { files, show: checkShow(files) };
  }

  /** Writes the edited files. Call preview first: this writes whatever it is given. */
  write(name: string, edit: ProfileEdit): void {
    const dir = this.dir(name);
    if (edit.show !== undefined) writeAtomic(path.join(dir, "show.json"), `${JSON.stringify(edit.show, null, 2)}\n`);
    if (edit.persona !== undefined) writeAtomic(path.join(dir, "persona.md"), edit.persona);
    if (edit.replaceKnowledge) {
      const keep = new Set((edit.knowledge ?? []).map((file) => knowledgePath(file.name)));
      for (const file of safeKnowledge(dir)) {
        if (!keep.has(knowledgePath(file.name))) fs.rmSync(path.join(dir, knowledgePath(file.name)), { force: true });
      }
    }
    for (const file of edit.knowledge ?? []) {
      const target = path.join(dir, knowledgePath(file.name));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeAtomic(target, file.text.endsWith("\n") ? file.text : `${file.text}\n`);
    }
  }

  /** A new profile copied from `from` (persona, knowledge, assets and all), with its id set to its name. */
  create(name: string, from: string): void {
    if (!isProfileName(name)) {
      throw new ProfileError("Profile names use letters, numbers, - and _ (up to 40), starting with a letter or number.");
    }
    if (fs.existsSync(this.dir(name))) throw new ProfileError(`A profile named "${name}" already exists.`);
    this.mustExist(from);
    // The new profile starts its own change log, so the copy leaves .history behind.
    const source = this.dir(from);
    fs.cpSync(source, this.dir(name), {
      recursive: true,
      filter: (file) => path.relative(source, file).split(path.sep)[0] !== HISTORY_DIR,
    });
    const file = path.join(this.dir(name), "show.json");
    const show = JSON.parse(fs.readFileSync(file, "utf8"));
    const version = Math.max(0, ...this.list().map((other) => versionOf(this, other))) + 1;
    writeAtomic(file, `${JSON.stringify({ ...show, id: name, version }, null, 2)}\n`);
    this.record(name, "created", `Copied from "${from}"`);
  }

  // ---- Change log -------------------------------------------------------
  //
  // Every save, rollback and copy keeps a full snapshot of the profile's
  // editable files in shows/<name>/.history/, numbered 1, 2, 3... A rollback
  // restores an old snapshot and records that as a new revision, so it can be
  // undone the same way. Only the last HISTORY_LIMIT revisions are kept.

  /** The change log, newest first, without the snapshots. Starts the log from the files on disk if it is empty. */
  history(name: string): RevisionSummary[] {
    this.ensureHistory(name);
    return this.revisions(name)
      .map((rev) => this.revision(name, rev))
      .filter((entry): entry is Revision => entry !== null)
      .map(({ files: _files, ...summary }) => summary)
      .reverse();
  }

  /** One saved revision, snapshot and all. */
  revision(name: string, rev: number): Revision | null {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.historyDir(name), revisionFile(rev)), "utf8")) as Revision;
    } catch {
      return null;
    }
  }

  /** Makes sure the files as they are now are in the log, so the first save can be rolled back. */
  ensureHistory(name: string): void {
    this.mustExist(name);
    if (!this.revisions(name).length) this.record(name, "start", "As it was before the change log started");
  }

  /** Snapshots the profile as it is on disk now as the next revision. */
  record(name: string, action: RevisionAction, note = ""): Revision {
    const files = this.read(name);
    const revs = this.revisions(name);
    const last = revs.length ? this.revision(name, revs[revs.length - 1]) : null;
    const rev = (revs[revs.length - 1] ?? 0) + 1;
    const entry: Revision = {
      rev,
      savedAt: new Date().toISOString(),
      action,
      note: note.trim().slice(0, 500),
      changes: last ? describeChanges(last.files, files) : [],
      files,
    };
    fs.mkdirSync(this.historyDir(name), { recursive: true });
    writeAtomic(path.join(this.historyDir(name), revisionFile(rev)), `${JSON.stringify(entry, null, 2)}\n`);
    for (const old of [...revs, rev].slice(0, -HISTORY_LIMIT)) {
      fs.rmSync(path.join(this.historyDir(name), revisionFile(old)), { force: true });
    }
    return entry;
  }

  /** The edit that puts the profile back the way it was at `rev`. */
  rollbackEdit(name: string, rev: number): ProfileEdit {
    const entry = this.revision(name, rev);
    if (!entry) throw new ProfileError(`"${name}" has no revision ${rev} in its change log.`);
    return { show: entry.files.show, persona: entry.files.persona, knowledge: entry.files.knowledge, replaceKnowledge: true };
  }

  private historyDir(name: string): string {
    return path.join(this.dir(name), HISTORY_DIR);
  }

  private revisions(name: string): number[] {
    try {
      return fs
        .readdirSync(this.historyDir(name))
        .map((file) => /^(\d+)\.json$/.exec(file)?.[1])
        .filter((rev): rev is string => rev !== undefined)
        .map(Number)
        .sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  private mustExist(name: string): void {
    if (!this.exists(name)) throw new ProfileError(`There is no profile named "${name}".`);
  }
}

export interface ProfileFiles {
  /** show.json exactly as written (settings left out use their defaults). */
  show: unknown;
  persona: string;
  knowledge: KnowledgeFile[];
}

/** An admin edit: anything left out stays as it is; knowledge files listed are replaced or added. */
export interface ProfileEdit {
  show?: unknown;
  persona?: string;
  knowledge?: KnowledgeFile[];
  /** The knowledge listed is the whole set: other knowledge files are removed (used by rollback). */
  replaceKnowledge?: boolean;
}

export type RevisionAction = "start" | "save" | "rollback" | "created";

export interface RevisionSummary {
  rev: number;
  savedAt: string;
  action: RevisionAction;
  /** What the admin typed when saving, or what a rollback restored. */
  note: string;
  /** What changed since the revision before, e.g. "Screen headline", "Persona", "Knowledge: knowledge.md". */
  changes: string[];
}

export interface Revision extends RevisionSummary {
  files: ProfileFiles;
}

const HISTORY_DIR = ".history";
export const HISTORY_LIMIT = 100;

function revisionFile(rev: number): string {
  return `${String(rev).padStart(4, "0")}.json`;
}

function versionOf(store: ProfileStore, name: string): number {
  try {
    const version = (store.read(name).show as { version?: unknown }).version;
    return typeof version === "number" ? version : 0;
  } catch {
    return 0;
  }
}

/** A short list of what differs between two snapshots, for the change log. */
export function describeChanges(before: ProfileFiles, after: ProfileFiles): string[] {
  const changes = [...new Set(changedPaths(before.show, after.show, "").map(describePath))];
  if (before.persona.trim() !== after.persona.trim()) changes.push("Persona");
  const old = new Map(before.knowledge.map((file) => [file.name, file.text.trim()]));
  const now = new Map(after.knowledge.map((file) => [file.name, file.text.trim()]));
  for (const [file, text] of now) {
    if (!old.has(file)) changes.push(`Knowledge: added ${file}`);
    else if (old.get(file) !== text) changes.push(`Knowledge: ${file}`);
  }
  for (const file of old.keys()) if (!now.has(file)) changes.push(`Knowledge: removed ${file}`);
  return changes;
}

const LAYER_NAMES: Record<string, string> = { tv: "TV screen", headsetLogo: "agent's headset logo", bot: "bot" };

/** A changed show.json setting as the change log names it; scene layers in plain words. */
function describePath(p: string): string {
  const layer = /^screen\.scene\.layers\.(\w+)(?:\.(\w+))?/.exec(p);
  if (layer && LAYER_NAMES[layer[1]]) {
    const what = layer[2] === "image" ? "picture" : layer[2] === "box" ? "place" : layer[2] === "mouth" ? "mouth" : "look";
    return `Scene layers: ${LAYER_NAMES[layer[1]]} ${what}`;
  }
  return `show.json: ${p}`;
}

function changedPaths(a: unknown, b: unknown, prefix: string): string[] {
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  // A whole section added or removed is listed setting by setting.
  if (isObject(a) && b === undefined) b = {};
  if (isObject(b) && a === undefined) a = {};
  if (isObject(a) && isObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    return keys.flatMap((key) => changedPaths(a[key], b[key], prefix ? `${prefix}.${key}` : key));
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [prefix || "show.json"];
}

/** A problem with what the admin asked for, worded for the admin page. */
export class ProfileError extends Error {}

const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

export function isProfileName(name: string): boolean {
  return PROFILE_NAME.test(name);
}

/** knowledge.md, or a .md or .txt file directly in knowledge/. Anything else (../, subfolders) is refused. */
export function knowledgePath(name: string): string {
  if (name === "knowledge.md") return name;
  const match = /^knowledge\/([A-Za-z0-9][A-Za-z0-9 _.-]{0,80}\.(?:md|txt))$/i.exec(name);
  if (!match || match[1].includes("..")) {
    throw new ProfileError(`"${name}" is not a knowledge file name: use knowledge.md or knowledge/<name>.md.`);
  }
  return path.join("knowledge", match[1]);
}

/** Checks a profile's files the way the kiosk loads them; throws a ProfileError listing the problems. */
export function checkShow(files: ProfileFiles): ShowConfig {
  const parsed = ShowFile.safeParse(files.show);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "show.json"}: ${issue.message}`);
    throw new ProfileError(`show.json has ${problems.length === 1 ? "a problem" : "problems"}: ${problems.join("; ")}`);
  }
  if (!files.knowledge.some((file) => file.text.trim())) {
    throw new ProfileError("The profile needs some booth knowledge: knowledge.md or a file in knowledge/.");
  }
  if (!files.persona.trim()) throw new ProfileError("The persona prompt is empty.");
  return buildShow(files.show, files.persona, files.knowledge);
}

function mergeKnowledge(current: KnowledgeFile[], edits: KnowledgeFile[]): KnowledgeFile[] {
  const byName = new Map(current.map((file) => [file.name, file]));
  for (const file of edits) {
    knowledgePath(file.name);
    byName.set(file.name, { name: file.name, text: file.text.trim() });
  }
  // The same order readKnowledgeFiles uses: knowledge.md first, then knowledge/ by name.
  return [...byName.values()].sort((a, b) =>
    a.name === "knowledge.md" ? -1 : b.name === "knowledge.md" ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

function safeKnowledge(dir: string): KnowledgeFile[] {
  try {
    return readKnowledgeFiles(dir);
  } catch {
    return [];
  }
}

function readOr(file: string, fallback: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return fallback;
  }
}

/** Writes through a temporary file, so a kiosk never reads half a file. */
function writeAtomic(file: string, text: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
}
