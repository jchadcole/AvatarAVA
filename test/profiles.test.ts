import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkShow, knowledgePath, ProfileError, ProfileStore } from "../src/server/profiles.ts";

const demo = path.join(import.meta.dirname, "..", "shows", "demo");

function tempStore(): ProfileStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "profiles-"));
  fs.cpSync(demo, path.join(dir, "demo"), { recursive: true });
  return new ProfileStore(dir);
}

describe("Ava profiles", () => {
  it("lists show folders and falls back to SHOW until one is picked", () => {
    const store = tempStore();
    expect(store.list()).toEqual(["demo"]);
    expect(store.active("demo")).toBe("demo");
    store.create("cdc", "demo");
    store.setActive("cdc");
    expect(store.active("demo")).toBe("cdc");
    expect((store.read("cdc").show as { id: string }).id).toBe("cdc");
  });

  it("ignores a picked profile that was deleted", () => {
    const store = tempStore();
    fs.writeFileSync(store.stateFile, "gone\n");
    expect(store.active("demo")).toBe("demo");
  });

  it("checks an edit without writing it, and names what is wrong", () => {
    const store = tempStore();
    const show = store.read("demo").show as Record<string, unknown>;
    const bad = { ...show, renderer: "hologram" };
    expect(() => store.preview("demo", { show: bad })).toThrow(/renderer/);
    expect((store.read("demo").show as { renderer: string }).renderer).toBe(show.renderer);
  });

  it("saves screen text, persona and knowledge, and the kiosk loads them", () => {
    const store = tempStore();
    const show = store.read("demo").show as { screen: Record<string, unknown> };
    show.screen.headline = "Meet Nova";
    const edit = {
      show,
      persona: "You are {{avatarName}} at {{eventName}}.",
      knowledge: [{ name: "knowledge/99-new.md", text: "Booth 42 is by the door." }],
    };
    const { show: built } = store.preview("demo", edit);
    store.write("demo", edit);
    expect(built.screen.headline).toBe("Meet Nova");
    const reread = store.read("demo");
    expect(reread.persona).toBe(edit.persona);
    expect(reread.knowledge.map((f) => f.name)).toContain(path.join("knowledge", "99-new.md"));
    expect(checkShow(reread).knowledge).toContain("Booth 42");
  });

  it("refuses names that would leave the shows folder", () => {
    const store = tempStore();
    expect(() => store.create("../evil", "demo")).toThrow(ProfileError);
    expect(() => store.read("..")).toThrow(ProfileError);
    expect(() => knowledgePath("knowledge/../../show.json")).toThrow(ProfileError);
    expect(() => knowledgePath("persona.md")).toThrow(ProfileError);
    expect(knowledgePath("knowledge/faq.md")).toBe(path.join("knowledge", "faq.md"));
  });

  it("refuses a profile with no persona or knowledge", () => {
    const files = { show: tempStore().read("demo").show, persona: "", knowledge: [{ name: "knowledge.md", text: "x" }] };
    expect(() => checkShow(files)).toThrow(/persona/);
    expect(() => checkShow({ ...files, persona: "p", knowledge: [] })).toThrow(/knowledge/);
  });
});
