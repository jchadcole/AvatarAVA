import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { KioskScreenConfig } from "./config.ts";

type Scene = KioskScreenConfig["scene"];

/**
 * A picture setting as a URL the browser can load: "" stays "" (or `fallback`),
 * "/..." is a file under public/, an https link is used as is, and anything else
 * is a file in the profile's assets folder, served under `assetsBase`.
 */
export function assetUrl(value: string, assetsBase: string, fallback = ""): string {
  if (!value) return fallback;
  if (/^(https?:\/\/|\/)/.test(value)) return value;
  return `${assetsBase}/${value.split("/").map(encodeURIComponent).join("/")}`;
}

/** The built-in pictures' bubble covers (made by scripts/scene-layers/bubble_cover.py). */
const BUILT_IN_BUBBLE_COVERS: Record<string, string> = {
  "/ava-scene.jpg": "/scene-layers/robot-bubble-cover.webp",
  "/ava-scene-irs.jpg": "/scene-layers/irs-bubble-cover.webp",
};

/** The TV picture Version 3 shows when its profile has none of its own: the Genesys logo. */
export const DEFAULT_TV_IMAGE = "/scene-layers/genesys-tv.jpg";

/** Version 3 and later always hang the smaller framed TV, with the Genesys logo unless a picture is set. */
export function defaultTvImage(version: unknown): string {
  return typeof version === "number" && version >= 3 ? DEFAULT_TV_IMAGE : "";
}

/**
 * The scene with every picture in it (the scene itself and its layers) as a URL.
 * `defaultTv` is the TV picture used when the profile sets none ("" leaves the scene's own TV).
 */
export function sceneForKiosk(scene: Scene, assetsBase: string, defaultTv = ""): Scene {
  const url = (value: string, fallback = "") => assetUrl(value, assetsBase, fallback);
  const { tv, headsetLogo, bot } = scene.layers;
  const image = url(scene.image, "/ava-scene.jpg");
  return {
    ...scene,
    image,
    bubbleCover: scene.bubbleCover ? url(scene.bubbleCover) : (BUILT_IN_BUBBLE_COVERS[image] ?? ""),
    layers: {
      tv: { ...tv, image: url(tv.image, defaultTv), mask: url(tv.mask), matte: url(tv.matte), wall: url(tv.wall) },
      headsetLogo: { ...headsetLogo, image: url(headsetLogo.image) },
      bot: { ...bot, image: url(bot.image), plate: url(bot.plate), foreground: url(bot.foreground) },
    },
  };
}

/** The picture types the admin page may upload, by their first bytes. SVG is left out: it can carry script. */
const IMAGE_TYPES: { ext: string; test: (b: Buffer) => boolean }[] = [
  { ext: "png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: "webp", test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
  { ext: "gif", test: (b) => b.subarray(0, 4).toString("latin1") === "GIF8" },
];

export const UPLOAD_LIMIT_BYTES = 15 * 1024 * 1024;

export class UploadError extends Error {}

/**
 * Saves an uploaded picture in the profile's assets/uploads/ folder, named by its
 * content, and returns the name to put in show.json (e.g. "uploads/3f2a….png").
 * Files are never overwritten or removed, so rolling back to an older revision
 * always finds its pictures.
 */
export function saveUpload(assetsDir: string, data: Buffer): string {
  if (!data.length) throw new UploadError("The file is empty.");
  if (data.length > UPLOAD_LIMIT_BYTES) throw new UploadError("Pictures can be up to 15 MB.");
  const type = IMAGE_TYPES.find((t) => t.test(data));
  if (!type) throw new UploadError("Upload a PNG, JPEG, WebP or GIF picture (PNG or WebP for a transparent background).");
  const name = `${createHash("sha256").update(data).digest("hex").slice(0, 20)}.${type.ext}`;
  const folder = path.join(assetsDir, "uploads");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  if (!fs.existsSync(file)) {
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
  }
  return `uploads/${name}`;
}
