/** Shared by the kiosk and the admin page's scene preview. All boxes are in percent of the scene picture. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where a picture of aspect `picAr` is drawn inside `box` when it fits inside it
 * standing on the box's bottom edge, centered (object-fit: contain, bottom).
 * `sceneAr` is the scene's width / height, since percents differ on each axis.
 */
export function fittedRect(box: Box, picAr: number, sceneAr: number): Box {
  const boxAr = (box.width * sceneAr) / box.height;
  const width = picAr > boxAr ? box.width : (box.height * picAr) / sceneAr;
  const height = picAr > boxAr ? (box.width * sceneAr) / picAr : box.height;
  return { left: box.left + (box.width - width) / 2, top: box.top + box.height - height, width, height };
}

/** `inner` (percent of `outer`) as percent of the scene. */
export function within(outer: Box, inner: Box): Box {
  return {
    left: outer.left + (inner.left / 100) * outer.width,
    top: outer.top + (inner.top / 100) * outer.height,
    width: (inner.width / 100) * outer.width,
    height: (inner.height / 100) * outer.height,
  };
}

/** Left and right edges (0..1 of the picture's width) of what can be seen in a part of it. */
export interface Span {
  from: number;
  to: number;
}

/**
 * Where a custom bot is drawn. Like the scene's robot, only its top part shows
 * (`show`, 0..1 of the picture's height, e.g. 0.6 = from the middle up), standing
 * on the box's bottom edge, which is the desk: the rest is behind it. The part
 * that shows is as tall as the box, so a mascot comes out the robot's size,
 * unless what can be seen of it (`span`, e.g. a bird without its tail) would be
 * wider than the box: then it is as wide as the box. It is centered on the box. `visible` is the part
 * shown, `picture` the whole picture (its bottom runs past the box, hidden).
 */
export function botRects(
  box: Box,
  picAr: number,
  sceneAr: number,
  show: number,
  span: Span = { from: 0, to: 1 },
): { visible: Box; picture: Box } {
  const shownAr = picAr / show;
  const seen = Math.max(0.05, span.to - span.from);
  let height = box.height;
  let width = (height * shownAr) / sceneAr;
  const widest = box.width;
  if (width * seen > widest) {
    width = widest / seen;
    height = (width * sceneAr) / shownAr;
  }
  const center = box.left + box.width / 2;
  const left = center - width * ((span.from + span.to) / 2);
  const visible = { left, top: box.top + box.height - height, width, height };
  return { visible, picture: { ...visible, height: height / show } };
}

const spans = new Map<string, Span>();

/**
 * What can be seen of a loaded picture across its top `show` part: the left and
 * right edges of its non-transparent pixels. The whole width when the picture
 * can't be read (another site's picture) or has no transparency.
 */
export function visibleSpan(img: HTMLImageElement, show: number): Span {
  const key = `${img.currentSrc || img.src}|${show}`;
  const known = spans.get(key);
  if (known) return known;
  let span: Span = { from: 0, to: 1 };
  try {
    const scale = Math.min(1, 200 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale * show));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight * show, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    let min = w, max = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (px[(y * w + x) * 4 + 3] < 40) continue;
        if (x < min) min = x;
        if (x > max) max = x;
      }
    }
    if (max >= min) span = { from: min / w, to: (max + 1) / w };
  } catch {
    // A picture from another site can't be read; use its whole width.
  }
  spans.set(key, span);
  return span;
}

/** The same span, mirrored when the picture is flipped. */
export function flipSpan(span: Span, flip: boolean): Span {
  return flip ? { from: 1 - span.to, to: 1 - span.from } : span;
}

/** The bot's mouth (in percent of its picture) in scene percent, mirrored with the picture when it is flipped. */
export function botMouth(picture: Box, mouth: Box, flip: boolean): Box {
  return within(picture, flip ? { ...mouth, left: 100 - mouth.left - mouth.width } : mouth);
}

/** The inverse of botMouth: a mouth box in scene percent, as percent of the bot's picture. */
export function mouthInPicture(picture: Box, mouth: Box, flip: boolean): Box {
  const m = {
    left: ((mouth.left - picture.left) / picture.width) * 100,
    top: ((mouth.top - picture.top) / picture.height) * 100,
    width: (mouth.width / picture.width) * 100,
    height: (mouth.height / picture.height) * 100,
  };
  return flip ? { ...m, left: 100 - m.left - m.width } : m;
}

/**
 * The CSS mask for the TV layer. A scene-wide matte is sized to the scene and
 * shifted by the box's place, so it stays lined up with the picture wherever the
 * box goes (the layer's container is the scene, so 1cqw is 1% of its width).
 * Otherwise the screen-sized mask is stretched over the box.
 */
export function tvMask(tv: { box: Box; mask: string; matte?: string }): Record<string, string> {
  if (tv.matte) {
    const image = `url("${tv.matte}")`;
    const size = "100cqw 100cqh";
    const position = `calc(${-tv.box.left} * 1cqw) calc(${-tv.box.top} * 1cqh)`;
    return {
      "mask-image": image,
      "-webkit-mask-image": image,
      "mask-size": size,
      "-webkit-mask-size": size,
      "mask-position": position,
      "-webkit-mask-position": position,
    };
  }
  const image = tv.mask ? `url("${tv.mask}")` : "none";
  return {
    "mask-image": image,
    "-webkit-mask-image": image,
    "mask-size": "100% 100%",
    "-webkit-mask-size": "100% 100%",
    "mask-position": "0 0",
    "-webkit-mask-position": "0 0",
  };
}

/** Where the TV layer goes: the smaller TV of its own ("own" style), or the scene's TV screen. */
export function tvBox(tv: { style?: string; box: Box; ownBox?: Box }): Box {
  return tv.style === "own" && tv.ownBox ? tv.ownBox : tv.box;
}
