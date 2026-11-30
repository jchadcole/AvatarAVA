import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readBuildInfo, versionLabel } from "../src/server/version.ts";

const root = path.join(import.meta.dirname, "..");

describe("build version", () => {
  it("reads the version from package.json", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    expect(readBuildInfo(root).version).toBe(pkg.version);
  });

  it("uses APP_COMMIT when set", () => {
    const info = readBuildInfo(root, { APP_COMMIT: "abc1234" });
    expect(info.commit).toBe("abc1234");
    expect(info.modified).toBe(false);
    expect(versionLabel(info)).toBe(`v${info.version} (abc1234)`);
  });

  it("says unknown outside a git checkout", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "version-"));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "1.2.3" }));
    const info = readBuildInfo(dir, {});
    expect(info).toMatchObject({ version: "1.2.3", commit: "unknown", modified: false });
    expect(versionLabel({ ...info, commit: "a1b2c3d", modified: true })).toBe("v1.2.3 (a1b2c3d, modified)");
  });

  it("CHANGELOG has an entry for the package.json version", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const changelog = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain(`## [${pkg.version}]`);
  });
});
