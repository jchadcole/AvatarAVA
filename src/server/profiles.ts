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
    const knowledge = mergeKnowledge(current.knowledge, edit.knowledge ?? []);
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
    fs.cpSync(this.dir(from), this.dir(name), { recursive: true });
    const file = path.join(this.dir(name), "show.json");
    const show = JSON.parse(fs.readFileSync(file, "utf8"));
    writeAtomic(file, `${JSON.stringify({ ...show, id: name }, null, 2)}\n`);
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
