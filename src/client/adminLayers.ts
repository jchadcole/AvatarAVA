/**
 * The admin page's "Scene layers" tab: tailor the image scene to an agency by
 * uploading the TV picture, the live agent's headset logo and the bot (e.g. a
 * mascot), naming the bot, and dragging each into place on a preview. It edits
 * the draft show.json like every other tab, so Save puts it live on the kiosks
 * and the change log can roll it back.
 */
import { edgeColor, guessFacing, hasTransparency, removeBackground } from "./cutout.ts";
import { infoTip } from "./tip.ts";
import { botMouth, botRects, flipSpan, mouthInPicture, tvBox, tvMask, visibleSpan, type Box } from "./sceneMath.ts";

type Json = Record<string, unknown>;

interface PreviewScene {
  image: string;
  aspectRatio: number;
  avaTitle: string;
  avaTitleBox: Box;
  avaTitleColor: string;
  titleSize: number;
  mouth: Box & { enabled: boolean };
  layers: {
    tv: { image: string; box: Box; mask: string; matte: string; style: string; ownBox: Box; wall: string; wallBox: Box; fit: string; color: string; softness: number; zoom: number; x: number; y: number };
    headsetLogo: { image: string; box: Box; backing: string; size: number };
    bot: { image: string; box: Box; plate: string; foreground: string; flip: boolean; show: number; mouth: Box & { enabled: boolean } };
  };
}

interface Preview {
  scene: PreviewScene;
  avaName: string;
  avatarName: string;
}

export interface LayersHost {
  profile(): string;
  /** The working copy of show.json. */
  show(): Json;
  /** What the kiosk uses for a setting the draft leaves out. */
  effective(path: string): unknown;
  set(path: string, value: unknown): void;
  changed(): void;
  api<T>(method: string, url: string, body?: unknown): Promise<T>;
  upload(file: Blob): Promise<string>;
}

type LayerId = "tv" | "headsetLogo" | "bot";
type Handle = LayerId | "mouth";

interface LayerInfo {
  id: LayerId;
  title: string;
  what: string;
  /** What makes a good picture for this layer, shown on its card. */
  tips: string[];
  example: string;
  exampleName: string;
  /** A picture to download and draw on, for the right size and shape. */
  template?: { label: string; href: string };
  /** More ready-made pictures to try, with their own button. */
  samples?: { name: string; image: string }[];
  /** Layers that need a see-through background, and how to clean one up. */
  cutout?: { maxSize: number; everywhere: boolean };
}

const LAYERS: LayerInfo[] = [
  {
    id: "tv",
    title: "TV screen",
    what: "The picture on the TV behind the agents, e.g. the agency's own screen or seal. People in front of the TV stay in front.",
    tips: [
      "Any picture works: it is fitted onto the TV for you. A picture with plain edges (a logo on a solid color) is shown whole, and the rest of the screen is filled with that color; a photo fills the screen.",
      "Best shape: 16:9, 1600 × 900 px, like a real TV. Download the template below to make one.",
      "Keep logos and words inside the template's dashed line, and fill the whole picture with your background color.",
      "The TV is in the background and slightly blurred, so use big, bold shapes and few words. Small print won't be readable.",
      "JPG, PNG or WebP, under 2 MB. No transparency needed.",
    ],
    example: "/scene-layers/examples/tv-agency.jpg",
    exampleName: "example agency screen",
    samples: [{ name: "Mass. DOR banner", image: "/scene-layers/examples/tv-mass-dor.jpg" }],
    template: { label: "Download the TV template (1600 × 900 PNG)", href: "/scene-layers/tv-template.png" },
  },
  {
    id: "headsetLogo",
    title: "Agent's headset logo",
    what: "The logo on the live agent's headset, e.g. the agency's call-center technology.",
    tips: [
      "Square, 512 × 512 px, PNG or WebP with a transparent background.",
      "It shows about 40 px wide on the kiosk, so use the symbol alone (no words) in one or two strong colors.",
      "A JPG, or a picture with a white or checkerboard background, has no real transparency: with the box below ticked, the background is removed for you.",
    ],
    example: "/scene-layers/examples/headset-logo.png",
    exampleName: "example logo",
    cutout: { maxSize: 512, everywhere: true },
  },
  {
    id: "bot",
    title: "The bot",
    what: "Replaces the orange robot, e.g. with the agency's mascot. It stands behind the laptop, and the light mouth follows it.",
    tips: [
      "Almost any picture works: JPG or PNG, any size. A plain background (white, gray or a fake checkerboard) is removed for you, the empty edges are trimmed, and the mascot is fitted into the robot's spot, standing on the desk. Then use the sliders.",
      "Like the robot, it shows from about the middle up, the rest behind the desk, at the robot's size. A mascot facing left is turned around to face the agent. Change either below.",
      "Best results: the whole mascot on a plain background that's a different color from the mascot. At least 800 px tall.",
      "Avoid photos with a room or scenery behind the mascot, a floor or a shadow under it, or other things in the picture: the background can't be removed from those.",
      "A PNG that already has a transparent background is used as is.",
    ],
    example: "/scene-layers/examples/mascot-bird.png",
    exampleName: "example mascot",
    cutout: { maxSize: 1400, everywhere: false },
  },
];

/** Whether each picture already shown has a see-through background, by its URL. */
const seeThrough = new Map<string, Promise<boolean>>();
function checkSeeThrough(url: string): Promise<boolean> {
  if (!seeThrough.has(url)) seeThrough.set(url, hasTransparency(url).catch(() => true));
  return seeThrough.get(url)!;
}

const BASE = "screen.scene.layers";
/** Where the scene's own robot stands (screen.scene.layers.bot.box's default); the bot's sliders start from it. */
const DEFAULT_BOT_BOX: Box = { left: 2.24, top: 25.37, width: 22.9, height: 58.4 };
/** Where the scene's own TV screen is (screen.scene.layers.tv.box's default); the screen's sliders start from it. */
const DEFAULT_TV_BOX: Box = { left: 47.4, top: 11.4, width: 20.3, height: 18.4 };
/** Where the smaller TV of its own hangs by default (screen.scene.layers.tv.ownBox's default). */
const DEFAULT_OWN_TV_BOX: Box = { left: 50.55, top: 10, width: 14.5, height: 14.5 };
/** The part of the wall a smaller TV can use without any head, the plant or a bubble in front of it. */
const CLEAR_WALL = { left: 47.2, top: 1, right: 68, bottom: 27 };

/** Keeps a smaller TV, frame included, inside the clear part of the wall. */
function clampToWall(box: Box): Box {
  const width = Math.min(box.width, CLEAR_WALL.right - CLEAR_WALL.left);
  const height = Math.min(box.height, CLEAR_WALL.bottom - CLEAR_WALL.top);
  const left = Math.min(Math.max(box.left, CLEAR_WALL.left), CLEAR_WALL.right - width);
  const top = Math.min(Math.max(box.top, CLEAR_WALL.top), CLEAR_WALL.bottom - height);
  return { left, top, width, height };
}

export function layersPane(host: LayersHost): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "layers";

  const intro = document.createElement("p");
  intro.className = "muted intro";
  intro.textContent =
    "Tailor the image scene to an agency. Upload a picture for any layer, then drag it into place on the preview (drag the corner to resize). Save puts it on the kiosks; the change log can roll it back. A layer with no picture leaves the scene as it is.";
  wrap.append(intro);

  // The bot's name on screen: the heading of AVA's speech bubble.
  wrap.append(nameField(host, () => void refresh()));

  const stage = document.createElement("div");
  stage.className = "layers-stage";
  const frame = document.createElement("div");
  frame.className = "layers-frame";
  stage.append(frame);
  const statusRow = document.createElement("div");
  statusRow.className = "layers-status-row";
  const status = document.createElement("p");
  status.className = "muted layers-status";
  statusRow.append(status, pinToggle(stage));
  stage.append(statusRow);
  wrap.append(stage);

  const cards = document.createElement("div");
  cards.className = "layer-cards";
  wrap.append(cards);

  let preview: Preview | null = null;
  let selected: Handle = "bot";
  /** Per layer: clean up a plain background on upload (on unless unticked). */
  const autoClean: Partial<Record<LayerId, boolean>> = {};
  /** Each card's last message (upload done, a warning), kept when the cards are redrawn. */
  const notes: Partial<Record<LayerId, { text: string; tone: string }>> = {};
  let seq = 0;

  async function refresh(): Promise<void> {
    const mine = ++seq;
    try {
      const next = await host.api<Preview>("POST", `/profiles/${encodeURIComponent(host.profile())}/scene-preview`, {
        show: host.show(),
      });
      if (mine !== seq) return;
      preview = next;
      status.textContent = "Preview of the scene with your changes. Faces and the sound wave are left out.";
      status.dataset.tone = "";
      draw();
      drawCards();
    } catch (err) {
      if (mine !== seq) return;
      status.textContent = (err as Error).message;
      status.dataset.tone = "error";
    }
  }

  /** Puts the scene and its layers on the preview, with a handle for each layer that can move. */
  function draw(): void {
    if (!preview) return;
    const scene = preview.scene;
    const { tv, headsetLogo: logo, bot } = scene.layers;
    frame.style.aspectRatio = String(scene.aspectRatio);
    const parts: HTMLElement[] = [];
    parts.push(img(bot.image && bot.plate ? bot.plate : scene.image, "layers-base", null));
    if (tv.image) {
      const own = tv.style === "own";
      if (own && tv.wall) parts.push(img(tv.wall, "lp-wall", tv.wallBox));
      const box = el("div", own ? "lp-tv framed" : "lp-tv", tvBox(tv));
      box.style.background = tv.color;
      if (!own) for (const [key, value] of Object.entries(tvMask(tv))) box.style.setProperty(key, value);
      const pic = img(tv.image, "", null);
      styleTv(pic, tv);
      box.append(pic);
      parts.push(box);
    }
    if (bot.image) {
      // Placed once the picture loads (see placeBot): its shape sets its size.
      const holder = el("div", "lp-bot", bot.box);
      holder.style.visibility = "hidden";
      holder.append(img(bot.image, "", null));
      parts.push(holder);
      if (bot.foreground) parts.push(img(bot.foreground, "lp-front", null));
    }
    if (logo.image) {
      const box = el("div", "lp-logo", logo.box);
      box.style.background = logo.backing || "transparent";
      const pic = img(logo.image, "", null);
      pic.style.width = pic.style.height = `${logo.size * 100}%`;
      box.append(pic);
      parts.push(box);
    }
    // AVA's bubble heading, so the bot's name shows here as on the kiosk.
    const title = el("div", "lp-title", scene.avaTitleBox);
    title.textContent = scene.avaTitle.replaceAll("{{avaName}}", preview.avaName).replaceAll("{{avatarName}}", preview.avatarName);
    title.style.color = scene.avaTitleColor;
    title.style.fontSize = `${scene.titleSize}cqw`;
    parts.push(title);

    // Handles: one per layer with a picture, plus the custom bot's mouth.
    for (const layer of LAYERS) {
      const data = scene.layers[layer.id];
      if (!data.image) continue;
      parts.push(handle(layer.id, layer.id === "tv" ? tvBox(scene.layers.tv) : data.box, layer.title));
    }
    if (bot.image) {
      const pic = parts.find((p) => p.classList.contains("lp-bot"))?.querySelector("img");
      const place = () => placeBot(pic!);
      if (pic?.complete) queueMicrotask(place);
      else pic?.addEventListener("load", place, { once: true });
    } else if (!bot.image && scene.mouth.enabled) {
      // The built-in robot's mouth, shown for reference only.
      const mouth = el("div", "lp-mouth-ref", scene.mouth);
      mouth.title = "The robot's light mouth";
      parts.push(mouth);
    }
    frame.replaceChildren(...parts);
    // Long names shrink to fit the heading, as on the kiosk.
    let size = scene.titleSize;
    while (title.scrollWidth > title.clientWidth + 1 && size > scene.titleSize * 0.5) {
      size *= 0.96;
      title.style.fontSize = `${size}cqw`;
    }
  }

  /** Sizes the custom bot from its picture's shape, as on the kiosk, and puts the mouth's handle on it. */
  function placeBot(pic: HTMLImageElement): void {
    if (!preview || !pic.naturalWidth || !pic.isConnected) return;
    const bot = preview.scene.layers.bot;
    const span = flipSpan(visibleSpan(pic, bot.show), bot.flip);
    const { visible, picture } = botRects(bot.box, pic.naturalWidth / pic.naturalHeight, preview.scene.aspectRatio, bot.show, span);
    const holder = pic.parentElement!;
    Object.assign(holder.style, pct(visible), { visibility: "" });
    Object.assign(pic.style, { height: `${100 / bot.show}%`, transform: bot.flip ? "scaleX(-1)" : "" });
    frame.querySelector('[data-handle="mouth"]')?.remove();
    if (bot.mouth.enabled) frame.append(handle("mouth", botMouth(picture, bot.mouth, bot.flip), "Mouth", picture));
  }

  /** A box you can drag to move, and resize from its bottom-right corner. */
  function handle(id: Handle, box: Box, label: string, parent?: Box): HTMLElement {
    const h = el("div", "lp-handle", box);
    h.dataset.handle = id;
    h.classList.toggle("selected", id === selected);
    h.tabIndex = 0;
    h.setAttribute("role", "button");
    h.setAttribute("aria-label", `${label}: drag to move, arrow keys nudge`);
    const tag = document.createElement("span");
    tag.className = "lp-tag";
    tag.textContent = label;
    const grip = document.createElement("span");
    grip.className = "lp-grip";
    h.append(tag, grip);

    h.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      selected = id;
      frame.querySelectorAll(".lp-handle").forEach((n) => n.classList.toggle("selected", n === h));
      const resizing = e.target === grip;
      const rect = frame.getBoundingClientRect();
      // The mouth's handle is in scene percent; it is saved in percent of the bot as drawn.
      const start = { x: e.clientX, y: e.clientY, box: id === "mouth" ? { ...box } : { ...currentBox(id) } };
      h.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const dx = ((ev.clientX - start.x) / rect.width) * 100;
        const dy = ((ev.clientY - start.y) / rect.height) * 100;
        const next = resizing
          ? { ...start.box, width: Math.max(0.5, start.box.width + dx), height: Math.max(0.5, start.box.height + dy) }
          : { ...start.box, left: start.box.left + dx, top: start.box.top + dy };
        if (id === "mouth" && parent) setBox(id, mouthInPicture(parent, next, preview!.scene.layers.bot.flip));
        else setBox(id, next);
        Object.assign(h.style, pct(next));
        if (id !== "mouth") reflow(id, next);
      };
      const up = () => {
        h.removeEventListener("pointermove", move);
        h.removeEventListener("pointerup", up);
        h.removeEventListener("pointercancel", up);
        draw();
        drawCards();
      };
      h.addEventListener("pointermove", move);
      h.addEventListener("pointerup", up);
      h.addEventListener("pointercancel", up);
    });

    h.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 1 : 0.1;
      const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!delta) return;
      e.preventDefault();
      const b = id === "mouth" ? preview!.scene.layers.bot.mouth : currentBox(id);
      // The mouth is kept in the unflipped picture's terms, so left is right when the bot is mirrored.
      const dx = id === "mouth" && preview!.scene.layers.bot.flip ? -delta[0] : delta[0];
      setBox(id, { ...b, left: round(b.left + dx), top: round(b.top + delta[1]) });
      draw();
      drawCards();
      (frame.querySelector(`[data-handle="${id}"]`) as HTMLElement | null)?.focus();
    });
    return h;
  }

  /** Moves the layer's picture with its handle while dragging, without a round trip. */
  function reflow(id: LayerId, box: Box): void {
    const cls = { tv: "lp-tv", headsetLogo: "lp-logo", bot: "lp-bot" }[id];
    const node = frame.querySelector<HTMLElement>(`.${cls}`);
    if (id === "bot") {
      const pic = node?.querySelector("img");
      if (pic) placeBot(pic);
    } else if (node) {
      Object.assign(node.style, pct(box));
      // The scene-wide matte stays lined up with the scene as the TV moves.
      const tv = preview!.scene.layers.tv;
      if (id === "tv" && tv.style !== "own") for (const [key, value] of Object.entries(tvMask({ ...tv, box }))) node.style.setProperty(key, value);
    }
  }

  function currentBox(id: Handle): Box {
    const layers = preview!.scene.layers;
    if (id === "tv") return tvBox(layers.tv);
    return id === "mouth" ? layers.bot.mouth : layers[id].box;
  }

  /** Writes a box to the draft (rounded) and to the preview. */
  function setBox(id: Handle, box: Box): void {
    const r: Box = { left: round(box.left), top: round(box.top), width: round(box.width), height: round(box.height) };
    if (id === "mouth") {
      const mouth = preview!.scene.layers.bot.mouth;
      Object.assign(mouth, r);
      host.set(`${BASE}.bot.mouth`, { ...(currentOwn("bot.mouth") as Json), enabled: mouth.enabled, ...r });
    } else if (id === "tv" && preview!.scene.layers.tv.style === "own") {
      // The smaller TV stays where nothing overlaps it.
      const c = clampToWall(r);
      const kept = { left: round(c.left), top: round(c.top), width: round(c.width), height: round(c.height) };
      preview!.scene.layers.tv.ownBox = kept;
      host.set(`${BASE}.tv.ownBox`, kept);
    } else {
      preview!.scene.layers[id].box = r;
      host.set(`${BASE}.${id}.box`, r);
    }
    host.changed();
  }

  /**
   * Mirrors a new bot picture when it faces left, so it faces the agent like the
   * robot does. Returns a sentence for the note when it did.
   */
  async function turnToFace(source: Blob | string): Promise<string> {
    const facing = await guessFacing(source).catch(() => "front" as const);
    host.set(`${BASE}.bot.flip`, facing === "left");
    return facing === "left" ? " It faced left, so it was turned around to face the agent like the robot. Untick “Mirror it” to undo." : "";
  }

  /** The TV screen's shape (width / height), from its box on the scene. */
  function tvAspect(): number {
    const box = tvBox(preview!.scene.layers.tv);
    return (box.width * preview!.scene.aspectRatio) / box.height;
  }

  /**
   * Fits a new TV picture onto the screen: a picture with plain edges (a logo on
   * a banner) is shown whole on its own background color, anything else fills
   * the screen. Returns what was done, for the card's note.
   */
  async function fitTv(source: Blob | string): Promise<string> {
    const { aspect, color } = await edgeColor(source).catch(() => ({ aspect: 0, color: null }));
    const screen = tvAspect();
    const sameShape = aspect > 0 && Math.abs(aspect / screen - 1) < 0.08;
    const fit = color && !sameShape ? "contain" : "cover";
    host.set(`${BASE}.tv`, {
      ...(currentOwn("tv") as Json),
      image: get(host.show(), `${BASE}.tv.image`) as Json,
      fit,
      zoom: fit === "contain" ? 0.92 : 1,
      x: 50,
      y: 50,
      ...(color ? { color } : {}),
    });
    const shape = (r: number) => (r >= 1 ? `${(Math.round(r * 10) / 10).toString()}:1` : `1:${(Math.round(10 / r) / 10).toString()}`);
    if (!aspect) return "Added. Check it on the preview, then Save.";
    if (sameShape) return `This picture is the TV's shape (${shape(screen)}), so it fills the screen. Save to put it on the kiosks.`;
    if (fit === "contain") {
      return `This picture is ${shape(aspect)} and the TV is about ${shape(screen)}, so it is shown whole, with the rest of the screen filled in its own background color. Use the sliders to resize or move it, or pick Fill the screen to crop instead.`;
    }
    return `This picture is ${shape(aspect)} and the TV is about ${shape(screen)}, so it fills the screen and its edges are cropped. Use Left/right and Up/down to choose which part shows, or Show all of it.`;
  }

  /** Sets the preview's TV picture as the kiosk draws it. */
  function styleTv(pic: HTMLImageElement, tv: PreviewScene["layers"]["tv"]): void {
    Object.assign(pic.style, {
      objectFit: tv.fit,
      objectPosition: `${tv.x}% ${tv.y}%`,
      transformOrigin: `${tv.x}% ${tv.y}%`,
      transform: `scale(${1.02 * tv.zoom})`,
      filter: `blur(calc(${tv.softness} * 0.1cqw))`,
    });
  }

  /**
   * Size, shape and place of the TV screen itself, without dragging. It grows
   * around its middle; heads, the plant and the speech bubbles stay in front of
   * it (the scene's matte), so it can be made bigger than the real TV.
   */
  function tvScreenSliders(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "layer-sliders";
    const own = preview!.scene.layers.tv.style === "own";
    const base = own ? DEFAULT_OWN_TV_BOX : DEFAULT_TV_BOX;
    const now = tvBox(preview!.scene.layers.tv);
    const baseAr = base.width / base.height;
    const values = {
      size: Math.round((now.height / base.height) * 100),
      shape: Math.round((now.width / now.height / baseAr) * 100),
      x: Math.round((now.left + now.width / 2 - (base.left + base.width / 2)) * 10) / 10,
      y: Math.round((now.top + now.height / 2 - (base.top + base.height / 2)) * 10) / 10,
    };
    const apply = () => {
      const height = base.height * (values.size / 100);
      const width = height * baseAr * (values.shape / 100);
      const cx = base.left + base.width / 2 + values.x;
      const cy = base.top + base.height / 2 + values.y;
      const box = { left: cx - width / 2, top: cy - height / 2, width, height };
      setBox("tv", box);
      const placed = tvBox(preview!.scene.layers.tv);
      const handleNode = frame.querySelector<HTMLElement>('[data-handle="tv"]');
      if (handleNode) Object.assign(handleNode.style, pct(placed));
      reflow("tv", placed);
    };
    const slider = (label: string, key: keyof typeof values, min: number, max: number, step: number, unit: string, tip: string) => {
      const row = document.createElement("label");
      row.className = "layer-slider";
      const name = document.createElement("span");
      name.textContent = label;
      const input = document.createElement("input");
      input.type = "range";
      Object.assign(input, { min: String(min), max: String(max), step: String(step), value: String(values[key]) });
      const out = document.createElement("output");
      out.textContent = `${values[key]}${unit}`;
      input.addEventListener("input", () => {
        values[key] = Number(input.value);
        out.textContent = `${values[key]}${unit}`;
        apply();
      });
      input.addEventListener("change", () => drawCards());
      name.append(" ", infoTip(tip, label));
      row.append(name, input, out);
      return row;
    };
    const title = document.createElement("p");
    title.className = "layer-subhead";
    title.textContent = "The screen";
    const help = document.createElement("p");
    help.className = "help";
    help.textContent = own
      ? "Size and place the TV on the wall. It always stays where no head, plant or speech bubble overlaps it, so all of it can be seen."
      : "Make the TV bigger or move it. The agents' heads, the plant and the speech bubbles stay in front of it, as they are in the room.";
    const style = document.createElement("label");
    style.className = "layer-check";
    const styleBox = document.createElement("input");
    styleBox.type = "checkbox";
    styleBox.checked = own;
    styleBox.addEventListener("change", () => {
      host.set(`${BASE}.tv.style`, styleBox.checked ? "own" : "scene");
      host.changed();
      void refresh();
    });
    style.append(
      styleBox,
      document.createTextNode(" Smaller TV that nothing overlaps (untick to use the scene's big TV)"),
      document.createTextNode(" "),
      infoTip(
        "Ticked: the scene's big TV is painted over and a smaller framed TV hangs where no head, plant or bubble covers it, so your whole picture can be seen. Unticked: your picture goes on the scene's own big TV, partly behind the agents' heads. The two TVs keep separate sizes and positions, so the sliders below jump when you switch.",
        "the smaller TV",
      ),
    );
    const reset = document.createElement("button");
    reset.className = "link";
    reset.textContent = own ? "Put it back in its spot" : "Put it back on the TV";
    reset.addEventListener("click", () => {
      setBox("tv", { ...base });
      draw();
      drawCards();
    });
    wrap.append(
      title,
      style,
      help,
      slider("Size", "size", own ? 50 : 60, own ? 170 : 200, 1, "%", "How big the TV is, compared with its standard size (100%). The smaller TV stays inside the clear part of the wall however big you make it."),
      slider("Wider", "shape", 60, 160, 1, "%", "Makes the TV wider or narrower without changing its height. 100% is a normal TV shape."),
      slider("Left / right", "x", -15, 15, 0.1, "", "Moves the whole TV left (negative) or right (positive) on the wall, in percent of the scene's width."),
      slider("Up / down", "y", own ? -9 : -12, own ? 9 : 12, 0.1, "", "Moves the whole TV up (negative) or down (positive) on the wall, in percent of the scene's height."),
      reset,
    );
    return wrap;
  }

  /** Fit choice, size and position for the TV picture, shown live on the preview while dragging. */
  function tvControls(): HTMLElement[] {
    const tv = preview!.scene.layers.tv;
    const fitRow = document.createElement("div");
    fitRow.className = "layer-choice";
    const choices: [string, string][] = [
      ["contain", "Show all of it"],
      ["cover", "Fill the screen"],
    ];
    for (const [value, label] of choices) {
      const b = document.createElement("button");
      b.textContent = label;
      b.className = tv.fit === value ? "chosen" : "";
      b.setAttribute("aria-pressed", String(tv.fit === value));
      b.addEventListener("click", () => {
        host.set(`${BASE}.tv.fit`, value);
        host.set(`${BASE}.tv.zoom`, value === "contain" ? 0.92 : 1);
        host.changed();
        void refresh();
      });
      fitRow.append(b);
    }
    const pictureTitle = document.createElement("p");
    pictureTitle.className = "layer-subhead";
    pictureTitle.textContent = "The picture on it";
    pictureTitle.append(
      " ",
      infoTip(
        "Show all of it: the whole picture fits on the screen, with the screen color around it (best for logos). Fill the screen: the picture covers the whole screen and the edges that don't fit are cropped (best for photos).",
        "how the picture fits",
      ),
    );
    const help = document.createElement("p");
    help.className = "help";
    help.textContent =
      "Show all of it puts the whole picture on the screen color (set below). Fill the screen covers the TV and crops what doesn't fit; slide Left/right or Up/down to pick the part that shows.";

    const wrap = document.createElement("div");
    wrap.className = "layer-sliders";
    const live = () => {
      const pic = frame.querySelector<HTMLImageElement>(".lp-tv img");
      if (pic) styleTv(pic, tv);
    };
    const slider = (label: string, key: "zoom" | "x" | "y", min: number, max: number, step: number, show: (v: number) => string, tip: string) => {
      const row = document.createElement("label");
      row.className = "layer-slider";
      const name = document.createElement("span");
      name.textContent = label;
      const input = document.createElement("input");
      input.type = "range";
      Object.assign(input, { min: String(min), max: String(max), step: String(step), value: String(tv[key]) });
      const out = document.createElement("output");
      out.textContent = show(tv[key]);
      input.addEventListener("input", () => {
        tv[key] = Number(input.value);
        out.textContent = show(tv[key]);
        live();
      });
      input.addEventListener("change", () => {
        host.set(`${BASE}.tv.${key}`, tv[key]);
        host.changed();
      });
      name.append(" ", infoTip(tip, label));
      row.append(name, input, out);
      return row;
    };
    const center = document.createElement("button");
    center.className = "link";
    center.textContent = "Center it at full size";
    center.addEventListener("click", () => {
      Object.assign(tv, { zoom: tv.fit === "contain" ? 0.92 : 1, x: 50, y: 50 });
      host.set(`${BASE}.tv.zoom`, tv.zoom);
      host.set(`${BASE}.tv.x`, 50);
      host.set(`${BASE}.tv.y`, 50);
      host.changed();
      void refresh();
    });
    wrap.append(
      slider("Picture size", "zoom", 0.4, 2, 0.02, (v) => `${Math.round(v * 100)}%`, "Size of your picture on the TV screen. 100% is fitted to the screen; less leaves a border of the screen color; more zooms in and crops the edges."),
      slider("Left / right", "x", 0, 100, 1, (v) => `${Math.round(v)}`, "Which part of the picture shows when it does not fill the screen or is cropped: 0 is its left edge, 50 the middle, 100 its right edge. Moves the picture, not the TV."),
      slider("Up / down", "y", 0, 100, 1, (v) => `${Math.round(v)}`, "Which part of the picture shows vertically: 0 is its top, 50 the middle, 100 its bottom. Moves the picture, not the TV."),
      center,
    );

    const match = document.createElement("button");
    match.className = "link";
    match.textContent = "Match the picture's background color";
    match.addEventListener("click", async () => {
      const { color } = await edgeColor(tv.image).catch(() => ({ color: null }));
      notes.tv = color
        ? { text: `Screen color set to the picture's background (${color}).`, tone: "ok" }
        : { text: "The picture's edges aren't one plain color, so pick the screen color yourself.", tone: "warn" };
      if (color) {
        host.set(`${BASE}.tv.color`, color);
        host.changed();
      }
      void refresh();
    });
    return [tvScreenSliders(), pictureTitle, fitRow, help, wrap, match];
  }

  function currentOwn(path: string): unknown {
    return get(host.show(), `${BASE}.${path}`) ?? {};
  }

  // ---- The cards: upload, example, reset, and the exact numbers ------------

  function drawCards(): void {
    if (!preview) return;
    cards.replaceChildren(...LAYERS.map((layer) => card(layer)));
  }

  function card(layer: LayerInfo): HTMLElement {
    const data = preview!.scene.layers[layer.id];
    const own = get(host.show(), `${BASE}.${layer.id}.image`);
    const card = document.createElement("section");
    card.className = "layer-card";
    card.classList.toggle("selected", selected === layer.id);
    const h = document.createElement("h3");
    h.textContent = layer.title;
    const what = document.createElement("p");
    what.className = "help";
    what.textContent = layer.what;
    const state = document.createElement("p");
    state.className = "layer-state";
    state.textContent = data.image
      ? `Using ${describe(String(own ?? ""), layer)}.`
      : layer.id === "bot"
        ? "Using the scene's own robot."
        : "Using the scene's own picture.";

    const actions = document.createElement("div");
    actions.className = "layer-actions";
    const file = document.createElement("input");
    file.type = "file";
    file.accept = "image/png,image/jpeg,image/webp,image/gif";
    file.hidden = true;
    const upload = document.createElement("button");
    upload.textContent = data.image ? "Replace picture…" : "Upload picture…";
    upload.addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      const picked = file.files?.[0];
      if (!picked) return;
      upload.disabled = true;
      note.textContent = "Uploading…";
      note.dataset.tone = "";
      delete notes[layer.id];
      try {
        let toSend: Blob = picked;
        let message = "Uploaded. Drag it into place on the preview, then Save to put it on the kiosks.";
        let tone = "ok";
        if (layer.cutout && !(await hasTransparency(picked).catch(() => true))) {
          if (autoClean[layer.id] !== false) {
            note.textContent = "No transparent background in this picture: removing it…";
            try {
              const cleaned = await removeBackground(picked, layer.cutout);
              toSend = cleaned.blob;
              message = `This picture had no transparent background (${describeType(picked)}), so its plain background was removed. Check the edges on the preview; untick the box and upload again to keep the original.`;
            } catch (err) {
              message = `Uploaded, but it has no transparent background and will show as a rectangle. ${(err as Error).message}`;
              tone = "warn";
            }
          } else {
            message = `Uploaded as is. It has no transparent background (${describeType(picked)}), so it will show as a rectangle.`;
            tone = "warn";
          }
        }
        const saved = await host.upload(toSend);
        host.set(`${BASE}.${layer.id}.image`, saved);
        if (layer.id === "bot") message += await turnToFace(toSend);
        if (layer.id === "tv") message = await fitTv(toSend);
        selected = layer.id;
        host.changed();
        notes[layer.id] = { text: message, tone };
        await refresh();
      } catch (err) {
        notes[layer.id] = { text: (err as Error).message, tone: "error" };
        note.textContent = notes[layer.id]!.text;
        note.dataset.tone = "error";
        upload.disabled = false;
      }
    });
    const example = document.createElement("button");
    example.textContent = `Try the ${layer.exampleName}`;
    example.className = "link";
    example.addEventListener("click", async () => {
      host.set(`${BASE}.${layer.id}.image`, layer.example);
      selected = layer.id;
      delete notes[layer.id];
      if (layer.id === "tv") await fitTv(layer.example);
      if (layer.id === "bot") {
        const turned = await turnToFace(layer.example);
        if (turned) notes[layer.id] = { text: turned.trim(), tone: "ok" };
      }
      host.changed();
      void refresh();
    });
    const reset = document.createElement("button");
    reset.textContent = layer.id === "bot" ? "Back to the robot" : "Back to the scene's own";
    reset.className = "link";
    reset.disabled = !data.image;
    reset.addEventListener("click", () => {
      // "" turns the layer off; its place is kept in case it is used again.
      host.set(`${BASE}.${layer.id}.image`, "");
      host.changed();
      void refresh();
    });
    actions.append(upload, file, example);
    for (const sample of layer.samples ?? []) {
      const button = document.createElement("button");
      button.className = "link";
      button.textContent = `Try the ${sample.name}`;
      button.addEventListener("click", async () => {
        host.set(`${BASE}.${layer.id}.image`, sample.image);
        selected = layer.id;
        notes[layer.id] = { text: layer.id === "tv" ? await fitTv(sample.image) : "", tone: "ok" };
        host.changed();
        void refresh();
      });
      actions.append(button);
    }
    actions.append(reset);
    const note = document.createElement("p");
    note.className = "layer-note";
    note.setAttribute("role", "status");
    note.textContent = notes[layer.id]?.text ?? "";
    note.dataset.tone = notes[layer.id]?.tone ?? "";

    const tips = document.createElement("details");
    tips.className = "layer-tips";
    const summary = document.createElement("summary");
    summary.textContent = "Best picture for this";
    const list = document.createElement("ul");
    for (const tip of layer.tips) {
      const li = document.createElement("li");
      li.textContent = tip;
      list.append(li);
    }
    tips.append(summary, list);
    if (layer.template) {
      const link = document.createElement("a");
      link.href = layer.template.href;
      link.download = layer.template.href.split("/").pop()!;
      link.textContent = layer.template.label;
      link.className = "layer-template";
      tips.append(link);
    }
    tips.open = !data.image;

    card.append(h, what, tips, state, actions);
    if (layer.cutout) {
      const row = document.createElement("label");
      row.className = "layer-check";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = autoClean[layer.id] !== false;
      box.addEventListener("change", () => (autoClean[layer.id] = box.checked));
      row.append(
        box,
        document.createTextNode(" Remove a plain background automatically when the picture has no transparency "),
        infoTip("Applies to the next upload. Ticked: a white, gray or checkerboard background is cut away so only the logo or mascot shows. Untick to keep the picture exactly as it is (it will show as a rectangle).", "background removal"),
      );
      card.append(row);
      // The picture in use: say so if it has no see-through background, and offer to fix it.
      if (data.image && layer.cutout) {
        const cutout = layer.cutout;
        void checkSeeThrough(data.image).then((ok) => {
          if (ok || !card.isConnected) return;
          const warn = document.createElement("div");
          warn.className = "layer-warn";
          const text = document.createElement("p");
          text.textContent = "This picture has no transparent background, so it shows as a rectangle on the kiosk.";
          const fix = document.createElement("button");
          fix.textContent = "Remove its background";
          fix.addEventListener("click", async () => {
            fix.disabled = true;
            text.textContent = "Removing the background…";
            try {
              const cleaned = await removeBackground(data.image, cutout);
              const saved = await host.upload(cleaned.blob);
              host.set(`${BASE}.${layer.id}.image`, saved);
              host.changed();
              notes[layer.id] = { text: "Background removed. Check the edges on the preview, then Save.", tone: "ok" };
              await refresh();
            } catch (err) {
              text.textContent = (err as Error).message;
              fix.disabled = false;
            }
          });
          warn.append(text, fix);
          note.before(warn);
        });
      }
    }
    card.append(note);
    if (data.image) card.append(numbers(layer.id, layer.id === "tv" ? tvBox(preview!.scene.layers.tv) : data.box), ...extras(layer.id));
    card.addEventListener("focusin", () => {
      selected = layer.id;
      frame.querySelectorAll<HTMLElement>(".lp-handle").forEach((n) => n.classList.toggle("selected", n.dataset.handle === layer.id));
    });
    return card;
  }

  /** Left, top, width and height, in percent of the picture. */
  function numbers(id: Handle, box: Box): HTMLElement {
    const row = document.createElement("div");
    row.className = "layer-numbers";
    for (const key of ["left", "top", "width", "height"] as const) {
      const label = document.createElement("label");
      label.textContent = `${key[0].toUpperCase()}${key.slice(1)} %`;
      label.title = `Exact ${key} of this layer's box, in percent of the scene's ${key === "left" || key === "width" ? "width" : "height"}. Same as dragging it on the preview.`;
      const input = document.createElement("input");
      input.type = "number";
      input.step = "0.1";
      input.value = box[key].toFixed(2).replace(/\.?0+$/, "");
      input.addEventListener("change", () => {
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        setBox(id, { ...currentBox(id), [key]: value });
        draw();
      });
      label.append(input);
      row.append(label);
    }
    return row;
  }

  function extras(id: LayerId): HTMLElement[] {
    const data = preview!.scene.layers;
    if (id === "tv") {
      return [
        ...tvControls(),
        color("Screen color", data.tv.color, `${BASE}.tv.color`, "Fills the screen around the picture when it is shown whole.", "The TV screen's color around your picture, seen when the picture is shown whole or made smaller than the screen. Use the picture's own background color (the link above can pick it) so the edges disappear."),
        range("Softness", data.tv.softness, 0, 3, 0.1, `${BASE}.tv.softness`, "0 is sharp. 1 matches the rest of the room, which is out of focus.", "How blurred the TV picture is. 0 is perfectly sharp (easiest to read); 1 matches the slightly out-of-focus room so it looks part of the photo; higher blurs more."),
      ];
    }
    if (id === "headsetLogo") {
      return [
        range("Logo size", data.headsetLogo.size, 0.2, 1, 0.02, `${BASE}.headsetLogo.size`, "Share of the ear cup the logo fills.", "How much of the headset's ear cup the logo covers, from 20% to 100%. Bigger is easier to see but may spill past the ear cup."),
        color("Ear cup color", data.headsetLogo.backing, `${BASE}.headsetLogo.backing`, "Painted under the logo so the old one does not show around it.", "A color painted over the ear cup before your logo goes on, hiding the logo in the photo. Match the ear cup's own color (dark gray) so it doesn't look like a sticker."),
      ];
    }
    const mouth = data.bot.mouth;
    const row = document.createElement("label");
    row.className = "layer-check";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = mouth.enabled;
    check.addEventListener("change", () => {
      host.set(`${BASE}.bot.mouth`, { ...(currentOwn("bot.mouth") as Json), ...mouth, enabled: check.checked });
      host.changed();
      void refresh();
    });
    row.append(
      check,
      document.createTextNode(" Light mouth on the bot "),
      infoTip("Ticked: a light strip on the bot blinks with each syllable while she talks; drag the Mouth box on the preview onto the mascot's mouth. Unticked: no mouth is drawn.", "the light mouth"),
    );
    const mouthHelp = document.createElement("p");
    mouthHelp.className = "help";
    mouthHelp.textContent =
      "The light blinks while AVA talks. Drag the Mouth box on the preview onto the mascot's mouth. No mouth, like a bird? Put it just under the beak, or untick it.";
    const flipRow = document.createElement("label");
    flipRow.className = "layer-check";
    const flip = document.createElement("input");
    flip.type = "checkbox";
    flip.checked = data.bot.flip;
    flip.addEventListener("change", () => {
      host.set(`${BASE}.bot.flip`, flip.checked);
      host.changed();
      void refresh();
    });
    flipRow.append(
      flip,
      document.createTextNode(" Mirror it (the robot faces right, toward the agent) "),
      infoTip("Flips the picture left to right. Set for you on upload so the bot faces the agent like the robot does; untick if it now faces the wrong way.", "mirroring"),
    );
    const show = range(
      "Shows from the top",
      data.bot.show,
      0.3,
      1,
      0.05,
      `${BASE}.bot.show`,
      "How much of the picture shows above the desk. 0.6 is from the middle up, like the robot; 1 is the whole picture.",
    );
    return [flipRow, show, placementSliders(), row, mouthHelp];
  }

  /**
   * Size and position sliders for the bot, so it can be placed without dragging.
   * Size grows or shrinks it around the spot where it stands (its bottom middle),
   * so it stays on the desk.
   */
  function placementSliders(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "layer-sliders";
    const base = DEFAULT_BOT_BOX;
    const box = () => preview!.scene.layers.bot.box;
    const now = box();
    const values = {
      size: Math.round((now.height / base.height) * 100),
      x: Math.round((now.left + now.width / 2 - (base.left + base.width / 2)) * 10) / 10,
      y: Math.round((now.top + now.height - (base.top + base.height)) * 10) / 10,
    };
    const apply = () => {
      const scale = values.size / 100;
      const width = base.width * scale;
      const height = base.height * scale;
      const centerX = base.left + base.width / 2 + values.x;
      const bottom = base.top + base.height + values.y;
      setBox("bot", { left: centerX - width / 2, top: bottom - height, width, height });
      draw();
    };
    const slider = (label: string, key: keyof typeof values, min: number, max: number, step: number, unit: string, tip: string) => {
      const row = document.createElement("label");
      row.className = "layer-slider";
      const name = document.createElement("span");
      name.textContent = label;
      const input = document.createElement("input");
      input.type = "range";
      Object.assign(input, { min: String(min), max: String(max), step: String(step), value: String(values[key]) });
      const out = document.createElement("output");
      out.textContent = `${values[key]}${unit}`;
      input.addEventListener("input", () => {
        values[key] = Number(input.value);
        out.textContent = `${values[key]}${unit}`;
        apply();
      });
      input.addEventListener("change", () => drawCards());
      name.append(" ", infoTip(tip, label));
      row.append(name, input, out);
      return row;
    };
    const reset = document.createElement("button");
    reset.className = "link";
    reset.textContent = "Put it back in the robot's spot";
    reset.addEventListener("click", () => {
      setBox("bot", { ...base });
      draw();
      drawCards();
    });
    wrap.append(
      slider("Size", "size", 40, 160, 1, "%", "How big the bot is compared with the robot (100%). It grows or shrinks around the spot where it stands, so it stays on the desk."),
      slider("Left / right", "x", -15, 40, 0.5, "", "Moves the bot left (negative) or right (positive) from the robot's spot, in percent of the scene's width."),
      slider("Up / down", "y", -30, 15, 0.5, "", "Moves the bot up (negative) or down (positive), in percent of the scene's height. Lower sinks more of it behind the desk."),
      reset,
    );
    return wrap;
  }

  function range(label: string, value: number, min: number, max: number, step: number, path: string, help: string, about = help): HTMLElement {
    const wrap = labelled(label, help, about);
    const input = document.createElement("input");
    input.type = "range";
    Object.assign(input, { min: String(min), max: String(max), step: String(step), value: String(value) });
    input.addEventListener("change", () => {
      host.set(path, Number(input.value));
      host.changed();
      void refresh();
    });
    wrap.insertBefore(input, wrap.lastChild);
    return wrap;
  }

  function color(label: string, value: string, path: string, help = "", about = help): HTMLElement {
    const wrap = labelled(label, help, about);
    const input = document.createElement("input");
    input.type = "color";
    input.value = /^#[0-9a-f]{6}$/i.test(value) ? value : "#000000";
    input.addEventListener("change", () => {
      host.set(path, input.value);
      host.changed();
      void refresh();
    });
    wrap.insertBefore(input, wrap.lastChild);
    return wrap;
  }

  void refresh();
  return wrap;
}

/** "Bot name on screen": the scene's heading over AVA's bubble uses it. */
function nameField(host: LayersHost, onChange: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "field text";
  const label = document.createElement("label");
  label.htmlFor = "f-layers-bot-name";
  label.textContent = "Bot name on screen";
  const head = document.createElement("div");
  head.className = "field-head";
  head.append(
    label,
    infoTip(
      "The name in the heading over AVA's bubble. This is the same setting as Name on screen on the Basics tab: changing it here changes it there. Leave it as {{avatarName}} to always match her name.",
      "the bot name",
    ),
  );
  const input = document.createElement("input");
  input.id = "f-layers-bot-name";
  input.value = String(get(host.show(), "screen.avaName") ?? host.effective("screen.avaName") ?? "");
  let timer = 0;
  input.addEventListener("input", () => {
    host.set("screen.avaName", input.value);
    host.changed();
    clearTimeout(timer);
    timer = window.setTimeout(onChange, 250);
  });
  const help = document.createElement("p");
  help.className = "help";
  help.textContent =
    "Same setting as Name on screen on the Basics tab. The name she speaks is Her name, also on the Basics tab.";
  row.append(head, input, help);
  return row;
}

function labelled(text: string, help: string, about = help): HTMLElement {
  const wrap = document.createElement("label");
  wrap.className = "layer-extra";
  const name = document.createElement("span");
  name.textContent = text;
  name.append(" ", infoTip(about, text));
  wrap.append(name);
  const tip = document.createElement("span");
  tip.className = "help";
  tip.textContent = help;
  wrap.append(tip);
  return wrap;
}

function describe(value: string, layer: LayerInfo): string {
  if (value === layer.example) return `the ${layer.exampleName}`;
  const sample = layer.samples?.find((x) => x.image === value);
  if (sample) return `the ${sample.name}`;
  if (value.startsWith("uploads/")) return "your uploaded picture";
  return value || "the default";
}

/** "a JPG" or "a PNG", for messages about a picture's background. */
function describeType(file: File): string {
  const type = file.type.split("/")[1]?.toUpperCase().replace("JPEG", "JPG") || "picture";
  return `a ${type}`;
}

function get(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Json)[key] : undefined), obj);
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function pct(box: Box): Partial<CSSStyleDeclaration> {
  return { left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` };
}

function el(tag: string, cls: string, box: Box | null): HTMLElement {
  const node = document.createElement(tag);
  node.className = cls;
  if (box) Object.assign(node.style, pct(box));
  return node;
}

function img(src: string, cls: string, box: Box | null): HTMLImageElement {
  const node = el("img", cls, box) as HTMLImageElement;
  node.alt = "";
  node.src = src;
  node.draggable = false;
  return node;
}

const PIN_KEY = "ava-admin-layers-pinned";

/**
 * A tick box that keeps the preview pinned to the top of the window while the
 * cards below are scrolled, so a change can be judged as it is made. On unless
 * unticked; the choice is remembered in this browser.
 */
function pinToggle(stage: HTMLElement): HTMLElement {
  let pinned = true;
  try {
    pinned = localStorage.getItem(PIN_KEY) !== "off";
  } catch {
    // Storage blocked: keep the default.
  }
  stage.classList.toggle("pinned", pinned);
  const label = document.createElement("label");
  label.className = "layers-pin";
  label.title = "Keeps the preview at the top of the window while you scroll down to the settings.";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = pinned;
  box.addEventListener("change", () => {
    stage.classList.toggle("pinned", box.checked);
    try {
      localStorage.setItem(PIN_KEY, box.checked ? "on" : "off");
    } catch {
      // Storage blocked: the choice lasts until the page reloads.
    }
  });
  label.append(box, " Keep preview on screen while scrolling");
  return label;
}
