import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface BuildInfo {
  /** Semver from package.json, the one place the version is set. */
  version: string;
  /** Short git commit, or "unknown" outside a git checkout. */
  commit: string;
  /** True when the checkout has uncommitted changes, so the commit alone does not say what is running. */
  modified: boolean;
  startedAt: string;
}

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** What build is running: read once at startup. APP_COMMIT (or Render's RENDER_GIT_COMMIT) overrides git, for copies made without .git. */
export function readBuildInfo(root: string, env: NodeJS.ProcessEnv = process.env): BuildInfo {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version?: string };
  // Render deploys without .git but says which commit it built.
  const fromEnv = env.APP_COMMIT?.trim() || env.RENDER_GIT_COMMIT?.trim().slice(0, 7);
  const commit = fromEnv || git(root, ["rev-parse", "--short", "HEAD"]) || "unknown";
  const modified = !fromEnv && commit !== "unknown" && (git(root, ["status", "--porcelain", "--untracked-files=no"]) ?? "") !== "";
  return { version: pkg.version ?? "0.0.0", commit, modified, startedAt: new Date().toISOString() };
}

/** One line for logs and screens, e.g. "v0.1.0 (a1b2c3d)" or "v0.1.0 (a1b2c3d, modified)". */
export function versionLabel(info: BuildInfo): string {
  return `v${info.version} (${info.commit}${info.modified ? ", modified" : ""})`;
}
