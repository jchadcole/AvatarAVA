import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadScreen, loadShow } from "../src/server/config.ts";

const showsDir = path.join(import.meta.dirname, "..", "shows");

function tempShow(screen?: object): string {
  const base = JSON.parse(fs.readFileSync(path.join(showsDir, "demo", "show.json"), "utf8"));
  delete base.screen;
  if (screen) base.screen = screen;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "show-"));
  fs.mkdirSync(path.join(dir, "t"));
  fs.writeFileSync(path.join(dir, "t", "show.json"), JSON.stringify(base));
  fs.writeFileSync(path.join(dir, "t", "persona.md"), "You are {{avatarName}}.");
  fs.writeFileSync(path.join(dir, "t", "knowledge.md"), "Facts.");
  return dir;
}

describe("kiosk screen settings", () => {
  it("defaults to 'Meet <avatar>' with the name in the accent color", () => {
    const show = loadShow(tempShow(), "t");
    expect(show.screen.headline).toBe("Meet Ava");
    expect(show.screen.accentText).toBe("Ava");
    expect(show.screen.logo).toBe("");
  });

  it("fills placeholders and keeps the show's own text", () => {
    const show = loadShow(tempShow({ headline: "Talk to {{avatarName}} at {{eventName}}", subtitle: "{{company}} booth" }), "t");
    expect(show.screen.headline).toBe("Talk to Ava at Demo Show");
    expect(show.screen.subtitle).toBe("Genesys booth");
    expect(show.screen.accentColor).toBe("#ff4f1f");
  });

  it("re-reads just the screen settings after an edit", () => {
    const dir = tempShow({ headline: "Meet AVA", accentText: "AVA", avaName: "AVA" });
    const file = path.join(dir, "t", "show.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    raw.screen = { headline: "Meet Nova", accentText: "Nova", avaName: "Nova" };
    fs.writeFileSync(file, JSON.stringify(raw));
    expect(loadScreen(dir, "t")).toMatchObject({ headline: "Meet Nova", accentText: "Nova", avaName: "Nova", visitorName: "You" });
  });

  it("reads the demo show's header", () => {
    const show = loadShow(showsDir, "demo");
    expect(show.screen).toMatchObject({ headline: "Meet AVA", accentText: "AVA", logoText: "GENESYS" });
  });

  it("places the image scene's bubbles on the built-in picture unless the show moves them", () => {
    const show = loadShow(tempShow(), "t");
    expect(show.screen.scene).toMatchObject({ image: "", avaBox: { left: 18.4, top: 15 } });
    const moved = loadShow(tempShow({ scene: { image: "booth.png", callerBox: { left: 60, top: 10, width: 30, height: 12 } } }), "t");
    expect(moved.screen.scene.image).toBe("booth.png");
    expect(moved.screen.scene.callerBox).toEqual({ left: 60, top: 10, width: 30, height: 12 });
    expect(moved.screen.scene.avaBox.width).toBe(24.4);
  });

  it("keeps the robot scene by default and switches to the example IRS scene by preset", () => {
    const robot = loadShow(tempShow(), "t").screen.scene;
    expect(robot).toMatchObject({ preset: "robot", image: "", wave: { style: "bars", left: 52.45 } });
    const irs = loadShow(tempShow({ scene: { preset: "irs-example" } }), "t").screen.scene;
    expect(irs).toMatchObject({ preset: "irs-example", image: "/ava-scene-irs.jpg", avaBox: { left: 19.3 }, wave: { style: "speakers", left: 49.05 } });
    expect(irs.wave.bars).toEqual(robot.wave.bars);
    expect(irs.mouth).toEqual(robot.mouth);
  });

  it("lets show.json override a preset's settings, including inside the wave", () => {
    const scene = loadScreen(tempShow({ scene: { preset: "irs-example", wave: { style: "line" }, callerTitle: "Taxpayer" } }), "t").scene;
    expect(scene).toMatchObject({ image: "/ava-scene-irs.jpg", callerTitle: "Taxpayer", wave: { style: "line", lineBox: { left: 37.9 } } });
  });
});
