import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadScreen } from "../src/server/config.ts";
import { describeChanges } from "../src/server/profiles.ts";
import { assetUrl, DEFAULT_TV_IMAGE, defaultTvImage, saveUpload, sceneForKiosk, UploadError } from "../src/server/sceneAssets.ts";
import { botMouth, botRects, mouthInPicture, tvBox, tvMask } from "../src/client/sceneMath.ts";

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

  it("hangs the Genesys TV in Version 3 when no TV picture is set, and keeps a set one", () => {
    const tv = (scene: object, version?: number) =>
      sceneForKiosk(loadScreen(tempShow(scene), "t").scene, "/show-assets", defaultTvImage(version)).layers.tv.image;
    expect(tv({ preset: "irs-example" }, 3)).toBe(DEFAULT_TV_IMAGE);
    expect(tv({ preset: "irs-example" }, 2)).toBe("");
    expect(tv({ preset: "irs-example" })).toBe("");
    expect(tv({ layers: { tv: { image: "uploads/dor.png" } } }, 3)).toBe("/show-assets/uploads/dor.png");
    expect(fs.existsSync(path.join(publicDir, DEFAULT_TV_IMAGE))).toBe(true);
  });

  it("covers the built-in pictures' bubbles, and no one else's unless set", () => {
    const cover = (scene: object) => sceneForKiosk(loadScreen(tempShow(scene), "t").scene, "/show-assets").bubbleCover;
    expect(cover({})).toBe("/scene-layers/robot-bubble-cover.webp");
    expect(cover({ preset: "irs-example" })).toBe("/scene-layers/irs-bubble-cover.webp");
    expect(cover({ image: "uploads/mine.jpg" })).toBe("");
    expect(cover({ image: "uploads/mine.jpg", bubbleCover: "uploads/mine-cover.webp" })).toBe("/show-assets/uploads/mine-cover.webp");
    for (const file of ["robot-bubble-cover.webp", "irs-bubble-cover.webp"]) {
      expect(fs.existsSync(path.join(publicDir, "scene-layers", file))).toBe(true);
    }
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

describe("custom bot placement", () => {
  const box = { left: 2.24, top: 25.37, width: 22.9, height: 58.4 };
  const ar = 16 / 9;

  it("defaults to showing the top 60%, unflipped", () => {
    const { layers } = loadScreen(tempShow(), "t").scene;
    expect(layers.bot.show).toBe(0.6);
    expect(layers.bot.flip).toBe(false);
  });

  it("makes a tall bot as tall as the robot's box, standing on the desk", () => {
    const { visible, picture } = botRects(box, 0.4, ar, 0.6);
    expect(visible.height).toBeCloseTo(box.height);
    expect(visible.top + visible.height).toBeCloseTo(box.top + box.height);
    expect(picture.height).toBeCloseTo(box.height / 0.6);
    expect(visible.left + visible.width / 2).toBeCloseTo(box.left + box.width / 2);
  });

  it("keeps a wide bot to the box's width, counting only what can be seen", () => {
    const span = { from: 0.1, to: 0.6 };
    const { visible } = botRects(box, 1, ar, 0.6, span);
    expect(visible.width * 0.5).toBeCloseTo(box.width);
    expect(visible.height).toBeLessThan(box.height);
    // What can be seen is centered on the box.
    expect(visible.left + visible.width * 0.35).toBeCloseTo(box.left + box.width / 2);
  });

  it("mirrors the mouth with the picture and back", () => {
    const picture = { left: 10, top: 20, width: 20, height: 40 };
    const mouth = { left: 60, top: 30, width: 20, height: 10 };
    const flipped = botMouth(picture, mouth, true);
    expect(flipped.left).toBeCloseTo(10 + 0.2 * 20);
    const back = mouthInPicture(picture, flipped, true);
    expect(back.left).toBeCloseTo(60);
    expect(back.top).toBeCloseTo(30);
  });
});

describe("TV picture fit", () => {
  it("defaults to the picture centered at full size", () => {
    const { tv } = loadScreen(tempShow(), "t").scene.layers;
    expect([tv.fit, tv.zoom, tv.x, tv.y]).toEqual(["cover", 1, 50, 50]);
  });

  it("ships the Mass. DOR sample and the TV template", () => {
    expect(fs.existsSync(path.join(publicDir, "scene-layers", "examples", "tv-mass-dor.jpg"))).toBe(true);
    expect(fs.existsSync(path.join(publicDir, "scene-layers", "tv-template.png"))).toBe(true);
  });
});

describe("TV matte", () => {
  it("uses the scene-wide matte of each built-in scene, lined up with the box wherever it goes", () => {
    expect(loadScreen(tempShow(), "t").scene.layers.tv.matte).toBe("/scene-layers/robot-tv-matte.png");
    expect(loadScreen(tempShow({ preset: "irs-example" }), "t").scene.layers.tv.matte).toBe("/scene-layers/irs-tv-matte.png");
    for (const name of ["robot-tv-matte.png", "irs-tv-matte.png"]) {
      expect(fs.existsSync(path.join(publicDir, "scene-layers", name))).toBe(true);
    }
    const style = tvMask({ box: { left: 40, top: 8, width: 30, height: 25 }, mask: "/m.png", matte: "/matte.png" });
    expect(style["mask-size"]).toBe("100cqw 100cqh");
    expect(style["mask-position"]).toBe("calc(-40 * 1cqw) calc(-8 * 1cqh)");
  });

  it("falls back to the screen mask stretched over the box without a matte", () => {
    const style = tvMask({ box: { left: 40, top: 8, width: 30, height: 25 }, mask: "/m.png", matte: "" });
    expect(style["mask-image"]).toBe('url("/m.png")');
    expect(style["mask-size"]).toBe("100% 100%");
  });
});

describe("smaller TV of its own", () => {
  it("is the default, with a wall patch for each built-in scene", () => {
    const robot = loadScreen(tempShow(), "t").scene.layers.tv;
    expect(robot.style).toBe("own");
    expect(robot.ownBox).toEqual({ left: 50.55, top: 10, width: 14.5, height: 14.5 });
    expect(robot.wall).toBe("/scene-layers/robot-tv-wall.webp");
    expect(loadScreen(tempShow({ preset: "irs-example" }), "t").scene.layers.tv.wall).toBe("/scene-layers/irs-tv-wall.webp");
    for (const name of ["robot-tv-wall.webp", "irs-tv-wall.webp"]) {
      expect(fs.existsSync(path.join(publicDir, "scene-layers", name))).toBe(true);
    }
  });

  it("hangs at ownBox, or on the scene's TV with the scene style", () => {
    const box = { left: 47.4, top: 11.4, width: 20.3, height: 18.4 };
    const ownBox = { left: 50.55, top: 10, width: 14.5, height: 14.5 };
    expect(tvBox({ style: "own", box, ownBox })).toEqual(ownBox);
    expect(tvBox({ style: "scene", box, ownBox })).toEqual(box);
  });
});

describe("layer boxes past the scene's edge", () => {
  it("saves a bot slid or grown past the left edge (admin sliders allow it)", async () => {
    const { ShowFile } = await import("../src/server/config.ts");
    const base = JSON.parse(fs.readFileSync(path.join(showsDir, "demo", "show.json"), "utf8"));
    // Size 140% around the robot's spot: 2.24 + 22.9/2 - 22.9*1.4/2 = -2.34.
    base.screen = { scene: { layers: { bot: { image: "uploads/x.png", box: { left: -2.34, top: 1.99, width: 32.06, height: 81.76 } } } } };
    expect(ShowFile.safeParse(base).success).toBe(true);
    base.screen.scene.layers.bot.box.left = -150;
    expect(ShowFile.safeParse(base).success).toBe(false);
  });
});
