import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkSettings, nameInLine } from "../src/client/adminChecks.ts";
import { ALL_FIELDS, TABS, type Read } from "../src/client/adminFields.ts";
import { ShowFile } from "../src/server/config.ts";

const showsDir = path.join(import.meta.dirname, "..", "shows");

function get(obj: unknown, p: string): unknown {
  return p.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), obj);
}

function readerFor(show: object, edits: Record<string, unknown> = {}): Read {
  const parsed = ShowFile.parse(show);
  return (p) => (p in edits ? edits[p] : get(parsed, p));
}

const demo = JSON.parse(fs.readFileSync(path.join(showsDir, "demo", "show.json"), "utf8"));

/** Settings show.json may leave out entirely (no default). */
const OPTIONAL = new Set(["version", "versionName", "avatarId", "anamAvatarId", "about", "phone.greeting", "phone.idleResetSeconds"]);

describe("admin form fields", () => {
  it("each setting appears once, so no two inputs fight over it", () => {
    const paths = ALL_FIELDS.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("every setting has a plain-language description", () => {
    for (const field of ALL_FIELDS) expect(field.tip.length, field.path).toBeGreaterThan(30);
  });

  it("every setting is a real show.json setting", () => {
    const parsed = ShowFile.parse(demo);
    for (const field of ALL_FIELDS) {
      if (OPTIONAL.has(field.path)) continue;
      expect(get(parsed, field.path), field.path).not.toBeUndefined();
    }
  });

  it("select options match what show.json accepts", () => {
    for (const field of ALL_FIELDS.filter((f) => f.kind === "select")) {
      for (const [value] of field.options ?? []) {
        const edited = structuredClone(demo);
        const keys = field.path.split(".");
        let target = edited;
        for (const key of keys.slice(0, -1)) target = target[key] ??= {};
        target[keys.at(-1)!] = value;
        expect(ShowFile.safeParse(edited).success, `${field.path}=${value}`).toBe(true);
      }
    }
  });

  it("keeps the change log and show.json tabs", () => {
    expect(TABS.map((t) => t.id)).toEqual(expect.arrayContaining(["history", "json", "layers", "persona", "knowledge"]));
  });

  it("dims the portrait header on the robot scene and the scene on a human avatar", () => {
    const headline = ALL_FIELDS.find((f) => f.path === "screen.headline")!;
    const preset = ALL_FIELDS.find((f) => f.path === "screen.scene.preset")!;
    const scene = readerFor({ ...demo, renderer: "image" });
    const avatar = readerFor({ ...demo, renderer: "liveavatar" });
    expect(headline.unused!(scene)).toMatch(/robot scene/);
    expect(headline.unused!(avatar)).toBeNull();
    expect(preset.unused!(avatar)).toMatch(/robot scene/);
    expect(preset.unused!(scene)).toBeNull();
  });
});

describe("settings check", () => {
  it("every saved profile in the repo loads and is checked without throwing", () => {
    for (const name of fs.readdirSync(showsDir)) {
      const file = path.join(showsDir, name, "show.json");
      if (!fs.existsSync(file)) continue;
      expect(() => checkSettings(readerFor(JSON.parse(fs.readFileSync(file, "utf8"))), name)).not.toThrow();
    }
  });

  it("phone calls without the robot scene won't start", () => {
    const read = readerFor({ ...demo, renderer: "liveavatar", phone: { enabled: true } });
    expect(checkSettings(read, "x").some((f) => f.level === "error" && /Phone calls are on/.test(f.text))).toBe(true);
  });

  it("flags a phone number typed into the start line instead of {{phoneNumber}}", () => {
    const read = readerFor({
      ...demo,
      renderer: "image",
      phone: { enabled: true, phoneNumber: "" },
      screen: { startPrompt: "Call ( 610) 860-6080 from your phone to talk to Max." },
    });
    expect(checkSettings(read, "x").map((f) => f.text).join(" ")).toMatch(/phone number typed into it/);
  });

  it("flags a backup voice of the other gender", () => {
    const read = readerFor({ ...demo, elevenLabsVoiceId: "Qm3vYqvY6yNUsbo2dIyn", voice: "aura-2-orpheus-en" });
    expect(checkSettings(read, "x").map((f) => f.text).join(" ")).toMatch(/main voice is female/);
    const ok = readerFor({ ...demo, elevenLabsVoiceId: "Qm3vYqvY6yNUsbo2dIyn", voice: "aura-2-thalia-en" });
    expect(checkSettings(ok, "x").map((f) => f.text).join(" ")).not.toMatch(/main voice/);
  });

  it("flags two profiles with the same version number", () => {
    const read = readerFor({ ...demo, version: 3 });
    const found = checkSettings(read, "a", [{ name: "a", version: 3 }, { name: "b", version: 3 }]);
    expect(found.map((f) => f.text).join(" ")).toMatch(/b is also Version 3/);
  });

  it("reads the name a spoken line gives her", () => {
    expect(nameInLine("Hi, I'm Ava, the Genesys digital host.")).toBe("Ava");
    expect(nameInLine("Hi, you've reached Max, your host.")).toBe("Max");
    expect(nameInLine("Welcome!")).toBeNull();
  });
});
