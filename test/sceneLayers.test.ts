import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadScreen } from "../src/server/config.ts";
import { describeChanges } from "../src/server/profiles.ts";
import { assetUrl, saveUpload, sceneForKiosk, UploadError } from "../src/server/sceneAssets.ts";

const showsDir = path.join(import.meta.dirname, "..", "shows");
const publicDir = path.join(import.meta.dirname, "..", "public");

function tempShow(scene?: object): string {
  const base = JSON.parse(fs.readFileSync(path.join(showsDir, "demo", "show.json"), "utf8"));
  base.screen = scene ? { scene } : {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "show-"));
  fs.mkdirSync(path.join(dir, "t"));
  fs.writeFileSync(path.join(dir, "t", "show.json"), JSON.stringify(base));
  return dir;
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("scene layers", () => {
  it("leaves the scene as it is until a layer gets a picture", () => {
    const { layers } = loadScreen(tempShow(), "t").scene;
    expect([layers.tv.image, layers.headsetLogo.image, layers.bot.image]).toEqual(["", "", ""]);
    expect(layers.bot).toMatchObject({ plate: "/scene-layers/robot-plate.jpg", foreground: "/scene-layers/robot-foreground.webp" });
    expect(layers.bot.mouth.enabled).toBe(false);
  });

  it("uses the IRS scene's own cut-outs with that preset, in the same places", () => {
    const robot = loadScreen(tempShow(), "t").scene.layers;
    const irs = loadScreen(tempShow({ preset: "irs-example", layers: { bot: { image: "uploads/bird.png" } } }), "t").scene.layers;
    expect(irs.bot).toMatchObject({ image: "uploads/bird.png", plate: "/scene-layers/irs-plate.jpg", foreground: "/scene-layers/irs-foreground.webp" });
    expect(irs.tv.mask).toBe("/scene-layers/irs-tv-mask.png");
    expect(irs.bot.box).toEqual(robot.bot.box);
    expect(irs.tv.box).toEqual(robot.tv.box);
  });

  it("ships every built-in cut-out it points to", () => {
    for (const preset of ["robot", "irs-example"]) {
      const { tv, bot } = loadScreen(tempShow({ preset }), "t").scene.layers;
      for (const file of [tv.mask, bot.plate, bot.foreground]) expect(fs.existsSync(path.join(publicDir, file))).toBe(true);
    }
    for (const file of ["tv-agency.jpg", "headset-logo.png", "mascot-bird.png"]) {
      expect(fs.existsSync(path.join(publicDir, "scene-layers", "examples", file))).toBe(true);
    }
  });

  it("refuses a layer box off the picture", () => {
    expect(() => loadScreen(tempShow({ layers: { tv: { box: { left: 120, top: 0, width: 10, height: 10 } } } }), "t")).toThrow();
  });

  it("gives the kiosk a URL for every picture", () => {
    const scene = loadScreen(tempShow({ layers: { tv: { image: "uploads/a b.jpg" }, bot: { image: "https://example.com/m.png" } } }), "t").scene;
    const out = sceneForKiosk(scene, "/show-assets");
    expect(out.image).toBe("/ava-scene.jpg");
    expect(out.layers.tv.image).toBe("/show-assets/uploads/a%20b.jpg");
    expect(out.layers.tv.mask).toBe("/scene-layers/robot-tv-mask.png");
    expect(out.layers.bot.image).toBe("https://example.com/m.png");
    expect(out.layers.headsetLogo.image).toBe("");
    expect(assetUrl("logo.png", "/x")).toBe("/x/logo.png");
  });
});

describe("scene picture uploads", () => {
  it("saves a picture under its content's name and never overwrites one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assets-"));
    const name = saveUpload(dir, PNG);
    expect(name).toMatch(/^uploads\/[0-9a-f]{20}\.png$/);
    expect(saveUpload(dir, PNG)).toBe(name);
    expect(fs.readFileSync(path.join(dir, name)).equals(PNG)).toBe(true);
  });

  it("refuses anything that is not a PNG, JPEG, WebP or GIF, including SVG", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assets-"));
    expect(() => saveUpload(dir, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toThrow(UploadError);
    expect(() => saveUpload(dir, Buffer.alloc(0))).toThrow(UploadError);
    expect(fs.existsSync(path.join(dir, "uploads"))).toBe(false);
  });
});

describe("scene layers in the change log", () => {
  it("names each layer change in plain words", () => {
    const files = (show: object) => ({ show, persona: "p", knowledge: [] });
    const before = files({ screen: { avaName: "AVA" } });
    const after = files({
      screen: {
        avaName: "Buckeye",
        scene: { layers: { tv: { image: "uploads/a.jpg", box: { left: 1, top: 2, width: 3, height: 4 } }, bot: { image: "uploads/b.png" } } },
      },
    });
    expect(describeChanges(before, after)).toEqual([
      "show.json: screen.avaName",
      "Scene layers: TV screen picture",
      "Scene layers: TV screen place",
      "Scene layers: bot picture",
    ]);
  });
});
