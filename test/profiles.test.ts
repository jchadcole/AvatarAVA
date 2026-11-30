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

describe("profile change log and rollback", () => {
  it("numbers the demo versions: human avatar 1, robot scene 2", () => {
    const shows = path.join(import.meta.dirname, "..", "shows");
    const read = (name: string) => JSON.parse(fs.readFileSync(path.join(shows, name, "show.json"), "utf8"));
    expect(read("demo")).toMatchObject({ version: 1, versionName: "Human avatar" });
    expect(read("demo-scene")).toMatchObject({ version: 2, versionName: "Robot scene" });
  });

  it("starts the log from the files on disk, then records each save with what changed", () => {
    const store = tempStore();
    const show = store.read("demo").show as Record<string, unknown>;
    store.ensureHistory("demo");
    store.write("demo", { show: { ...show, eventName: "Big Show" }, persona: "New persona." });
    store.record("demo", "save", "Rename the event");
    const log = store.history("demo");
    expect(log.map((e) => [e.rev, e.action])).toEqual([
      [2, "save"],
      [1, "start"],
    ]);
    expect(log[0].note).toBe("Rename the event");
    expect(log[0].changes).toEqual(["show.json: eventName", "Persona"]);
    expect(log[0]).not.toHaveProperty("files");
  });

  it("rolls back show.json, persona and knowledge, as a new revision", () => {
    const store = tempStore();
    const before = store.read("demo");
    store.ensureHistory("demo");
    store.write("demo", {
      show: { ...(before.show as object), eventName: "Big Show" },
      persona: "New persona.",
      knowledge: [{ name: "knowledge/extra.md", text: "Extra facts." }],
    });
    store.record("demo", "save");

    const edit = store.rollbackEdit("demo", 1);
    store.preview("demo", edit);
    store.write("demo", edit);
    const entry = store.record("demo", "rollback", "Rolled back to revision 1");

    const after = store.read("demo");
    expect(after.show).toEqual(before.show);
    expect(after.persona).toBe(before.persona);
    expect(after.knowledge.map((k) => k.name)).toEqual(before.knowledge.map((k) => k.name));
    expect(entry.rev).toBe(3);
    expect(entry.changes).toContain("Knowledge: removed knowledge/extra.md");
    expect(() => store.rollbackEdit("demo", 99)).toThrow(ProfileError);
  });

  it("gives a copied profile the next version number and its own fresh log", () => {
    const store = tempStore();
    store.ensureHistory("demo");
    store.create("copy", "demo");
    expect(store.read("copy").show).toMatchObject({ id: "copy", version: 2 });
    expect(store.history("copy").map((e) => e.action)).toEqual(["created"]);
  });
});
