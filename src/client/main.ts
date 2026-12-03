import { createFace, createMirrorFace, unlockAudio, voiceLevel, type Face, type Renderer } from "./faces.ts";
import { botMouth, botRects, flipSpan, tvBox, tvMask, visibleSpan } from "./sceneMath.ts";

type ServerMessage =
  | { type: "say"; text: string; audio: string }
  | { type: "interrupt" }
  | { type: "state"; state: "idle" | "listening" | "thinking" | "speaking" }
  | { type: "caption"; role: "visitor" | "avatar"; text: string }
  | { type: "caption_partial"; role: "visitor" | "avatar"; text: string }
  | { type: "suggestions"; items: string[] }
  | { type: "end_visit"; reason: string }
  /** An admin switched Ava's profile or edited it: fetch the screen settings again. */
  | { type: "config"; profile: string }
  /** Version 3: a visitor phoned in; show their call. It ends with end_visit. */
  | { type: "call_started" }
  /** Version 3: how loud the caller is, for their side of the wave. */
  | { type: "caller_level"; level: number }
  /** Today's usage limit is reached (hosted demo): show why and go back to the start screen. */
  | { type: "limit"; text: string };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>("avatar");
const attract = $("attract");
const startButton = $<HTMLButtonElement>("start");
const talkButton = $<HTMLButtonElement>("talk");
const statusLine = $("status");
const captions = $("captions");
const suggestions = $("suggestions");
const sandboxBadge = $("sandbox");
const wave = $<HTMLCanvasElement>("wave");
const attractStatus = $("attract-status");

interface ScreenConfig {
  headline: string;
  accentText: string;
  accentColor: string;
  waveColor: string;
  backgroundColor: string;
  logo: string;
  logoText: string;
  subtitle: string;
  startPrompt: string;
  startButton: string;
  videoFit: "cover" | "contain";
  avatarShare: number;
  avaName: string;
  visitorName: string;
  scene: SceneConfig;
}

interface SceneBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The "image" renderer's picture and where its speech bubbles are (percent of the picture). */
interface SceneConfig {
  image: string;
  aspectRatio: number;
  avaBox: SceneBox;
  callerBox: SceneBox;
  fontSize: number;
  avaColor: string;
  callerColor: string;
  idleText: string;
  bubbleCover: string;
  avaTitle: string;
  callerTitle: string;
  avaTitleBox: SceneBox;
  callerTitleBox: SceneBox;
  titleSize: number;
  avaTitleColor: string;
  callerTitleColor: string;
  wave: SceneWave;
  mouth: SceneMouth;
  layers: SceneLayers;
}

/** Agency pictures over the scene (screen.scene.layers); an image of "" leaves the scene as it is. */
interface SceneLayers {
  tv: {
    image: string;
    box: SceneBox;
    mask: string;
    matte: string;
    style: "own" | "scene";
    ownBox: SceneBox;
    wall: string;
    wallBox: SceneBox;
    fit: "cover" | "contain";
    color: string;
    softness: number;
    zoom: number;
    x: number;
    y: number;
  };
  headsetLogo: { image: string; box: SceneBox; backing: string; size: number };
  bot: {
    image: string;
    box: SceneBox;
    plate: string;
    foreground: string;
    flip: boolean;
    show: number;
    mouth: SceneBox & { enabled: boolean };
  };
}

interface SceneMouth extends SceneBox {
  enabled: boolean;
  size: number;
  color: string;
  glowColor: string;
}

interface SceneWave extends SceneBox {
  enabled: boolean;
  style: "bars" | "line" | "speakers";
  lineBox: SceneBox;
  avaSpot: SceneBox;
  callerSpot: SceneBox;
  spotBacking: string;
  spotBars: number[];
  spotSpacing: number;
  spotBarWidth: number;
  avaColor: string;
  callerColor: string;
  bars: number[];
  spacing: number;
  barWidth: number;
  color: string;
  glowColor: string;
}

/** Names on the transcript lines, from show.json "screen". */
const speakerNames = { avatar: "Ava", visitor: "You" };

const IDLE_STATUS = "Hold to talk";

let session: Face | null = null;
/** With prewarm on, an avatar session already streaming, ready for the next visit. */
let spare: Face | null = null;
let warming: Promise<void> | null = null;
let prewarm = false;
let socket: WebSocket;
let mic: { context: AudioContext; stop(): void } | null = null;
let talking = false;

// ---- Server connection -------------------------------------------------

function connect(): void {
  socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket.binaryType = "arraybuffer";
  socket.onmessage = (event) => handle(JSON.parse(event.data) as ServerMessage);
  socket.onclose = () => setTimeout(connect, 2000);
}

function send(message: object): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function handle(message: ServerMessage): void {
  switch (message.type) {
    case "say":
      session?.say(message.audio);
      transcript.say(message.text, message.audio);
      break;
    case "interrupt":
      session?.interrupt();
      transcript.interrupt();
      break;
    case "state":
      if (message.state !== "speaking") session?.endTurn();
      document.body.dataset.state = message.state;
      if (message.state !== "listening") transcript.dropPartial();
      if (message.state === "listening") transcript.newReply();
      statusLine.textContent = {
        idle: IDLE_STATUS,
        listening: "Listening…",
        thinking: "Thinking…",
        speaking: "",
      }[message.state];
      break;
    case "caption":
      // Ava's lines are shown word by word from "say", in time with her voice.
      if (message.role === "visitor") transcript.visitor(message.text, true);
      break;
    case "caption_partial":
      if (message.role === "visitor") transcript.visitor(message.text, false);
      break;
    case "suggestions":
      setSuggestions(message.items);
      break;
    case "end_visit":
      // Let the goodbye line finish before the avatar leaves.
      setTimeout(() => void endVisit(), message.reason === "staff" ? 0 : 4000);
      break;
    case "config":
      void refreshShow();
      break;
    case "call_started":
      startCall();
      break;
    case "limit":
      limitText = message.text;
      attractStatus.textContent = message.text;
      // A visit in progress ends with the end_visit that follows.
      break;
    case "caller_level":
      // The caller's side of the wave moves while they talk, even before their words are recognized.
      callerLevelUntil = performance.now() + 300;
      micLevel = Math.max(micLevel * 0.5, message.level);
      break;
  }
}

// ---- Live transcript ---------------------------------------------------

/**
 * The scrolling transcript under the avatar. The visitor's words appear as they
 * are recognized; Ava's words appear one by one, paced to the length of each
 * line's audio, so the text keeps up with her voice.
 */
/** What the kiosk does with the words: a scrolling chat (portrait) or two speech bubbles (image scene). */
interface TranscriptView {
  visitor(text: string, final: boolean): void;
  dropPartial(): void;
  newReply(): void;
  say(text: string, audio: string): void;
  interrupt(): void;
  clear(): void;
}

class Transcript implements TranscriptView {
  private partial: HTMLParagraphElement | null = null;
  private reply: HTMLParagraphElement | null = null;
  private queue: { words: string[]; msPerWord: number }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** The visitor's words so far (final = false) or their finished line. */
  visitor(text: string, final: boolean): void {
    if (!this.partial) {
      this.partial = this.line("visitor");
      this.reply = null;
    }
    this.partial.textContent = text;
    this.partial.classList.toggle("partial", !final);
    if (final) this.partial = null;
    this.scroll();
  }

  /** Removes words that were never confirmed (nothing was heard). */
  dropPartial(): void {
    this.partial?.parentElement?.remove();
    this.partial = null;
  }

  /** The next thing Ava says starts a new paragraph. */
  newReply(): void {
    this.flush();
    this.reply = null;
  }

  /** Queues one spoken line; audio is base64 PCM16 at 24 kHz mono. */
  say(text: string, audio: string): void {
    const words = text.split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const ms = ((audio.length * 3) / 4 / 2 / 24000) * 1000;
    this.queue.push({ words, msPerWord: Math.min(600, ms / words.length) });
    if (!this.timer) this.next();
  }

  /** Ava was cut off: show the line she was on and drop what she never said. */
  interrupt(): void {
    this.flush(false);
  }

  clear(): void {
    this.flush(false);
    this.partial = null;
    this.reply = null;
    captions.replaceChildren();
  }

  /** Stops the word-by-word reveal; with showRest, writes out what is queued. */
  private flush(showRest = true): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const rest = this.queue.splice(0);
    if (showRest) for (const item of rest) item.words.forEach((w) => this.word(w));
    else if (rest[0]) rest[0].words.forEach((w) => this.word(w));
    this.scroll();
  }

  private next(): void {
    const item = this.queue[0];
    if (!item) {
      this.timer = null;
      return;
    }
    const word = item.words.shift();
    if (word) {
      this.word(word);
      this.scroll();
    }
    if (!item.words.length) this.queue.shift();
    this.timer = setTimeout(() => this.next(), item.msPerWord);
  }

  private word(word: string): void {
    this.reply ??= this.line("avatar");
    this.reply.textContent = this.reply.textContent ? `${this.reply.textContent} ${word}` : word;
  }

  /** Adds a chat message with the speaker's name; returns the element for its text. */
  private line(role: "visitor" | "avatar"): HTMLParagraphElement {
    const message = document.createElement("div");
    message.className = `message ${role}`;
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = speakerNames[role];
    const p = document.createElement("p");
    p.className = role;
    message.append(name, p);
    captions.append(message);
    // Keep the whole visit, but not without limit.
    while (captions.children.length > 60) captions.firstElementChild?.remove();
    return p;
  }

  private scroll(): void {
    captions.scrollTo({ top: captions.scrollHeight, behavior: "smooth" });
  }
}

// ---- Speech bubbles (image scene) -------------------------------------------

/**
 * Types text into one speech bubble, a character at a time, shrinking the font
 * so it stays inside the bubble.
 */
class Typer {
  private text: HTMLParagraphElement;
  /** Characters still to type, each with its delay. */
  private queue: { chars: string[]; msPerChar: number }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Live mode (the visitor): type toward this text, quickly, as it changes. */
  private target: string | null = null;

  constructor(private box: HTMLElement) {
    this.text = box.querySelector("p")!;
  }

  get shown(): string {
    return this.text.textContent ?? "";
  }

  /** Empties the bubble (or shows fixed text) and stops any typing. */
  reset(text = ""): void {
    this.stop();
    this.queue = [];
    this.target = null;
    this.text.textContent = text;
    this.fit(true);
  }

  /** Adds a line, typed over durationMs (the length of its audio). */
  append(line: string, durationMs: number): void {
    const chars = [...(this.shown || this.queue.length ? " " : "") + line];
    this.queue.push({ chars, msPerChar: Math.max(12, Math.min(70, durationMs / chars.length)) });
    this.run();
  }

  /** Types toward text, keeping what already matches (speech-to-text revises its guesses). */
  follow(text: string): void {
    const shown = this.shown;
    let same = 0;
    while (same < shown.length && same < text.length && shown[same] === text[same]) same++;
    if (same < shown.length) {
      this.text.textContent = shown.slice(0, same);
      this.fit(true);
    }
    this.target = text;
    this.run();
  }

  /** Writes out the current line at once; with all, everything queued too. */
  finish(all: boolean): void {
    this.stop();
    if (this.target !== null) this.text.textContent = this.target;
    const rest = all ? this.queue.splice(0) : this.queue.splice(0, 1);
    this.queue = [];
    this.text.textContent += rest.map((item) => item.chars.join("")).join("");
    this.target = null;
    this.fit(false);
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.box.classList.remove("typing");
  }

  private run(): void {
    if (this.timer) return;
    this.box.classList.add("typing");
    this.tick();
  }

  private tick(): void {
    let delay: number;
    if (this.target !== null) {
      const behind = this.target.length - this.shown.length;
      if (behind <= 0) return this.stop();
      // Catch up faster when the visitor is far ahead of the typing.
      const step = Math.max(1, Math.ceil(behind / 12));
      this.text.textContent = this.target.slice(0, this.shown.length + step);
      delay = 22;
    } else {
      const item = this.queue[0];
      if (!item) return this.stop();
      this.text.textContent += item.chars.shift() ?? "";
      if (!item.chars.length) this.queue.shift();
      delay = item.msPerChar;
    }
    this.fit(false);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, delay);
  }

  /** Shrinks the text until it fits the bubble (down to 45%); past that, the newest words stay in view. */
  private fit(fromTop: boolean): void {
    const box = this.box;
    let fit = fromTop ? 1 : Number(box.style.getPropertyValue("--fit") || 1);
    box.style.setProperty("--fit", String(fit));
    while (this.text.scrollHeight > box.clientHeight + 1 && fit > 0.45) {
      fit = Math.round((fit - 0.05) * 100) / 100;
      box.style.setProperty("--fit", String(fit));
    }
    box.classList.toggle("overflow", this.text.scrollHeight > box.clientHeight + 1);
  }
}

/**
 * The image scene's transcript: the AVA's words type into the robot's bubble in
 * time with its voice, and the visitor's into the caller's bubble as they are
 * heard. Each new turn replaces the bubble's text.
 */
class BubbleTranscript implements TranscriptView {
  private ava = new Typer($("ava-bubble"));
  private caller = new Typer($("caller-bubble"));
  /** The next AVA line starts a new reply, so it replaces the bubble's text. */
  private freshReply = true;
  /** The visitor is mid-utterance; partial is true until speech-to-text confirms it. */
  private visitorOpen = false;
  private partial = false;

  constructor(private idleText: string) {
    this.ava.reset(idleText);
  }

  visitor(text: string, final: boolean): void {
    if (!this.visitorOpen) {
      this.caller.reset();
      this.visitorOpen = true;
    }
    this.freshReply = true;
    this.partial = !final;
    $("caller-bubble").classList.toggle("partial", !final);
    this.caller.follow(text);
    if (final) this.visitorOpen = false;
  }

  dropPartial(): void {
    // Nothing was heard: take back the guesses.
    if (this.visitorOpen && this.partial) this.caller.reset();
    this.visitorOpen = false;
    this.partial = false;
    $("caller-bubble").classList.remove("partial");
  }

  newReply(): void {
    this.ava.finish(true);
    this.freshReply = true;
  }

  say(text: string, audio: string): void {
    if (!text.trim()) return;
    if (this.freshReply) {
      this.ava.reset();
      this.freshReply = false;
    }
    // Base64 PCM16 at 24 kHz mono: its length gives the line's duration.
    this.ava.append(text.trim(), ((audio.length * 3) / 4 / 2 / 24000) * 1000);
  }

  interrupt(): void {
    this.ava.finish(false);
  }

  clear(): void {
    this.ava.reset(this.idleText);
    this.caller.reset();
    this.freshReply = true;
    this.visitorOpen = false;
    this.partial = false;
  }
}

/** Re-fits each bubble heading when the window or fonts change; one per heading, however often it is set. */
const titleFits = new Map<string, () => void>();
window.addEventListener("resize", () => titleFits.forEach((fit) => fit()));

/** Writes a bubble heading, shrinking it until it fits its box. */
function setTitle(id: string, text: string, color: string, box: SceneBox): void {
  const el = $(id);
  Object.assign(el.style, { left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%`, color });
  el.textContent = text;
  el.hidden = !text;
  const fit = () => {
    let f = 1;
    el.style.setProperty("--fit", "1");
    while (el.scrollWidth > el.clientWidth + 1 && f > 0.5) {
      f = Math.round((f - 0.04) * 100) / 100;
      el.style.setProperty("--fit", String(f));
    }
  };
  fit();
  // Fonts and the window size change the text's width.
  void document.fonts?.ready.then(fit);
  titleFits.set(id, fit);
}

/** Sets up the landscape scene: the picture, the bubbles' places, and the controls bar. */
function showScene(scene: SceneConfig, names: { avaName: string; avatarName: string }): void {
  document.body.classList.add("scene-mode");
  const frame = $("scene-frame");
  frame.style.setProperty("--scene-ar", String(scene.aspectRatio));
  frame.style.setProperty("--bubble-font", String(scene.fontSize));
  frame.style.setProperty("--ava-ink", scene.avaColor);
  frame.style.setProperty("--caller-ink", scene.callerColor);
  const bot = scene.layers.bot;
  const customBot = Boolean(bot.image);
  // A custom bot stands on the scene without its robot (the plate), when the scene has one.
  setSrc($<HTMLImageElement>("scene-image"), customBot && bot.plate ? bot.plate : scene.image);
  const cover = $<HTMLImageElement>("scene-bubble-cover");
  cover.hidden = !scene.bubbleCover;
  if (scene.bubbleCover) setSrc(cover, scene.bubbleCover);
  const place = (id: string, box: SceneBox) =>
    Object.assign($(id).style, {
      left: `${box.left}%`,
      top: `${box.top}%`,
      width: `${box.width}%`,
      height: `${box.height}%`,
    });
  place("ava-bubble", scene.avaBox);
  place("caller-bubble", scene.callerBox);
  frame.style.setProperty("--title-font", String(scene.titleSize));
  const fill = (text: string) => text.replaceAll("{{avaName}}", names.avaName).replaceAll("{{avatarName}}", names.avatarName);
  setTitle("ava-title", fill(scene.avaTitle), scene.avaTitleColor, scene.avaTitleBox);
  setTitle("caller-title", fill(scene.callerTitle), scene.callerTitleColor, scene.callerTitleBox);
  placeLayers(scene.layers, place);
  // The robot's light mouth; on a custom bot it follows the bot (see placeBotMouth).
  const mouthOn = customBot ? bot.mouth.enabled && scene.mouth.enabled : scene.mouth.enabled;
  sceneMouth = mouthOn ? scene.mouth : null;
  $("scene-mouth").hidden = !mouthOn;
  if (mouthOn && !customBot) place("scene-mouth", scene.mouth);
  if (customBot) placeBot(bot, scene.aspectRatio, mouthOn);
  sceneWave = scene.wave.enabled ? scene.wave : null;
  const style = scene.wave.enabled ? scene.wave.style : null;
  $("scene-wave").hidden = style !== "bars" && style !== "line";
  $("scene-wave-ava").hidden = style !== "speakers";
  $("scene-wave-caller").hidden = style !== "speakers";
  if (style === "bars") place("scene-wave", scene.wave);
  if (style === "line") place("scene-wave", scene.wave.lineBox);
  for (const id of ["scene-wave-ava", "scene-wave-caller"]) {
    // The spots hide the icons painted in the bubbles under the bubble's own white.
    $(id).style.background = style === "speakers" ? scene.wave.spotBacking : "";
  }
  if (style === "speakers") {
    place("scene-wave-ava", scene.wave.avaSpot);
    place("scene-wave-caller", scene.wave.callerSpot);
  }
  frame.append($("panel"));
  $("scene").hidden = false;
}

/** Sets an image's source only when it changes, so a live edit does not make it flicker. */
function setSrc(img: HTMLImageElement, url: string): void {
  if (img.getAttribute("src") !== url) img.src = url;
}

/** Shows or hides the agency layers (TV, headset logo, bot) and puts each in its box. */
function placeLayers(layers: SceneLayers, place: (id: string, box: SceneBox) => void): void {
  const tv = $("layer-tv");
  const wall = $<HTMLImageElement>("layer-tv-wall");
  // The "own" style paints out the scene's TV and hangs a smaller one that nothing overlaps.
  const own = Boolean(layers.tv.image) && layers.tv.style === "own";
  tv.hidden = !layers.tv.image;
  wall.hidden = !own || !layers.tv.wall;
  tv.classList.toggle("framed", own);
  if (own && layers.tv.wall) {
    place("layer-tv-wall", layers.tv.wallBox);
    setSrc(wall, layers.tv.wall);
  }
  if (layers.tv.image) {
    place("layer-tv", tvBox(layers.tv));
    setSrc(tv.querySelector("img")!, layers.tv.image);
    const mask = own ? tvMask({ box: layers.tv.box, mask: "", matte: "" }) : tvMask(layers.tv);
    for (const [key, value] of Object.entries(mask)) tv.style.setProperty(key, value);
    tv.style.setProperty("--tv-fit", layers.tv.fit);
    tv.style.setProperty("--tv-color", layers.tv.color);
    tv.style.setProperty("--tv-soft", String(layers.tv.softness));
    tv.style.setProperty("--tv-zoom", String(layers.tv.zoom));
    tv.style.setProperty("--tv-x", `${layers.tv.x}%`);
    tv.style.setProperty("--tv-y", `${layers.tv.y}%`);
  }

  const logo = $("layer-logo");
  logo.hidden = !layers.headsetLogo.image;
  if (layers.headsetLogo.image) {
    place("layer-logo", layers.headsetLogo.box);
    setSrc(logo.querySelector("img")!, layers.headsetLogo.image);
    logo.style.setProperty("--logo-backing", layers.headsetLogo.backing || "transparent");
    logo.style.setProperty("--logo-size", `${layers.headsetLogo.size * 100}%`);
  }

  const bot = $("layer-bot");
  const front = $<HTMLImageElement>("layer-foreground");
  bot.hidden = !layers.bot.image;
  front.hidden = !layers.bot.image || !layers.bot.foreground;
  if (layers.bot.image) {
    setSrc(bot.querySelector("img")!, layers.bot.image);
    if (layers.bot.foreground) setSrc(front, layers.bot.foreground);
  }
}

/**
 * Puts a custom bot in the scene once its picture has loaded (its shape sets its
 * size): its top part standing on the desk, mirrored if set, and the light mouth
 * on it when that is on (in percent of the picture, so it follows the bot).
 */
function placeBot(bot: SceneLayers["bot"], sceneAr: number, mouthOn: boolean): void {
  const holder = $("layer-bot");
  const img = holder.querySelector("img")!;
  const pct = (box: SceneBox) => ({ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` });
  const apply = () => {
    if (!img.naturalWidth || !img.naturalHeight) return;
    const span = flipSpan(visibleSpan(img, bot.show), bot.flip);
    const { visible, picture } = botRects(bot.box, img.naturalWidth / img.naturalHeight, sceneAr, bot.show, span);
    Object.assign(holder.style, pct(visible));
    holder.style.setProperty("--bot-show", String(bot.show));
    holder.style.setProperty("--bot-flip", bot.flip ? "-1" : "1");
    holder.style.visibility = "";
    if (mouthOn) Object.assign($("scene-mouth").style, pct(botMouth(picture, bot.mouth, bot.flip)));
  };
  if (img.complete && img.naturalWidth && img.getAttribute("src") === bot.image) apply();
  else {
    holder.style.visibility = "hidden";
    img.addEventListener("load", apply, { once: true });
  }
}

/** Back to the portrait kiosk from the image scene (an admin switched to a profile with a face). */
function hideScene(): void {
  document.body.classList.remove("scene-mode");
  $("stage").append($("panel"));
  $("scene").hidden = true;
  sceneMouth = null;
  sceneWave = null;
  titleFits.clear();
}

let transcript: TranscriptView = new Transcript();

// ---- Sound wave --------------------------------------------------------

/** Mic loudness, 0..1, updated while the visitor holds the talk button. */
let micLevel = 0;
const levels: number[] = new Array(48).fill(0);

/** Draws the wave under the transcript: the mic while listening, a soft pulse while Ava talks. */
function drawWave(time: number): void {
  const ratio = window.devicePixelRatio || 1;
  const width = wave.clientWidth * ratio;
  const height = wave.clientHeight * ratio;
  if (wave.width !== width || wave.height !== height) {
    wave.width = width;
    wave.height = height;
  }
  const state = document.body.dataset.state;
  let level = 0;
  if (state === "listening") level = Math.min(1, micLevel * 6);
  else if (state === "speaking") level = 0.25 + 0.2 * Math.abs(Math.sin(time / 160) * Math.sin(time / 410));
  levels.push(level);
  levels.shift();

  const ctx = wave.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = getComputedStyle(wave).getPropertyValue("--wave").trim() || "#5468ff";
    const bar = width / levels.length;
    levels.forEach((value, i) => {
      // Taper the ends so the wave reads as a shape, not a bar chart.
      const taper = Math.sin((Math.PI * (i + 0.5)) / levels.length);
      const h = Math.max(ratio * 2, value * taper * height);
      ctx.fillRect(i * bar + bar * 0.2, (height - h) / 2, bar * 0.6, h);
    });
  }
  if (sceneWave) drawSceneWave(time, sceneWave);
  if (sceneMouth) drawSceneMouth(time, sceneMouth);
  requestAnimationFrame(drawWave);
}

/** The robot's mouth in the image scene, when it has one. */
let sceneMouth: SceneMouth | null = null;
/** Smoothed loudness of AVA's voice for the mouth, 0..1. */
let mouthLevel = 0;

/** Sizes a canvas to its box on screen; returns false while it has no size. */
function fitCanvas(canvas: HTMLCanvasElement): boolean {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(canvas.clientWidth * ratio);
  const height = Math.round(canvas.clientHeight * ratio);
  if (!width || !height) return false;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return true;
}

/**
 * Draws the robot's mouth: a recessed speaker slot with a row of light segments,
 * like a real robot's display. It never changes shape; while AVA speaks its
 * lights blink with each syllable of her voice, spreading from the center on
 * louder sounds. At rest the segments glow faintly, like the eyes.
 */
function drawSceneMouth(time: number, config: SceneMouth): void {
  const canvas = $<HTMLCanvasElement>("scene-mouth");
  if (!fitCanvas(canvas)) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  // Follow the voice closely, so the light blinks on each syllable and dims in
  // the gaps between them, the way a mouth moves, instead of glowing steadily.
  const target = Math.min(1, Math.max(0, (voiceLevel() * 6 - 0.15) * 1.4));
  mouthLevel += (target - mouthLevel) * (target > mouthLevel ? 0.7 : 0.3);
  const glow = mouthLevel;
  const ratio = window.devicePixelRatio || 1;

  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  const w = (config.size * width) / 2; // half the mouth's width
  ctx.scale(w, w);

  // The recessed slot: dark, with a lit lower rim and a shadowed upper edge.
  const slotH = 0.42;
  const slot = new Path2D();
  slot.roundRect(-1, -slotH / 2, 2, slotH, slotH / 2);
  const recess = ctx.createLinearGradient(0, -slotH / 2, 0, slotH / 2);
  recess.addColorStop(0, "rgba(10, 3, 2, 0.95)");
  recess.addColorStop(1, "rgba(40, 12, 6, 0.9)");
  ctx.fillStyle = recess;
  ctx.fill(slot);
  const rim = ctx.createLinearGradient(0, -slotH / 2, 0, slotH / 2);
  rim.addColorStop(0, "rgba(60, 10, 0, 0.7)");
  rim.addColorStop(1, "rgba(255, 190, 150, 0.55)");
  ctx.lineWidth = 0.045;
  ctx.strokeStyle = rim;
  ctx.stroke(slot);

  // The light segments: the center ones light first, the outer ones join on louder sounds.
  const count = 7;
  const gap = 0.06;
  const inner = 2 - 0.22; // the slot's width less its rounded ends
  const segW = (inner - gap * (count - 1)) / count;
  const segH = slotH * 0.62;
  ctx.shadowColor = config.glowColor;
  for (let i = 0; i < count; i++) {
    const fromCenter = Math.abs(i - (count - 1) / 2) / ((count - 1) / 2); // 0 center, 1 ends
    const reach = Math.min(1, Math.max(0, glow * 1.6 - fromCenter * 0.9));
    const flicker = 0.88 + 0.12 * Math.sin(time / (55 + i * 9) + i * 2.1);
    const light = 0.16 + 0.84 * reach * (glow > 0.02 ? flicker : 1);
    ctx.shadowBlur = (2 + reach * 14) * ratio;
    ctx.fillStyle = withAlpha(light > 0.6 ? config.color : config.glowColor, light);
    ctx.beginPath();
    ctx.roundRect(-inner / 2 + i * (segW + gap), -segH / 2, segW, segH, segH / 2);
    ctx.fill();
  }
  ctx.restore();
}

/** A #rrggbb color with an alpha, for gradients. */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

/** The image scene's wave, when it has one. */
let sceneWave: SceneWave | null = null;
/** Smoothed loudness driving the scene's wave, 0..1: both sides, AVA's voice, the visitor's mic. */
let sceneLevel = 0;
let avaWaveLevel = 0;
let callerWaveLevel = 0;
/** Which side the "line" wave is tinted for and flowing from: 1 AVA, -1 the caller, 0 nobody. */
let lineSide = 0;
let linePhase = 0;
let lastWaveTime = 0;

/**
 * ?previewWave=ava or ?previewWave=caller on the kiosk's address fakes that side
 * talking, so the wave styles can be compared without a visit.
 */
const previewWave = new URLSearchParams(location.search).get("previewWave");
function previewLevel(side: "ava" | "caller", time: number): number {
  if (previewWave !== side) return 0;
  return 0.12 + 0.1 * Math.abs(Math.sin(time / 130) * Math.sin(time / 370));
}

/** Rise fast, fall slowly, so the bars read as speech rather than flicker. */
function smooth(level: number, target: number): number {
  return level + (target - level) * (target > level ? 0.45 : 0.12);
}

/** Draws the scene's wave in the style the show picked. */
function drawSceneWave(time: number, config: SceneWave): void {
  const state = document.body.dataset.state;
  const voice = Math.min(1, (voiceLevel() + previewLevel("ava", time)) * 5);
  const mic = Math.min(1, (callerTalking(state) ? micLevel * 6 : 0) + previewLevel("caller", time) * 6);
  sceneLevel = smooth(sceneLevel, Math.max(voice, mic));
  avaWaveLevel = smooth(avaWaveLevel, voice);
  callerWaveLevel = smooth(callerWaveLevel, mic);
  const dt = Math.min(100, time - (lastWaveTime || time));
  lastWaveTime = time;

  if (config.style === "speakers") {
    // Shaped like the painted icon they cover: still at rest, moving while that side talks.
    const bars = { bars: config.spotBars, spacing: config.spotSpacing, barWidth: config.spotBarWidth, glowColor: "" };
    drawBars($<HTMLCanvasElement>("scene-wave-ava"), time, { ...bars, color: config.avaColor }, avaWaveLevel, 1);
    drawBars($<HTMLCanvasElement>("scene-wave-caller"), time, { ...bars, color: config.callerColor }, callerWaveLevel, 1);
  } else if (config.style === "line") {
    drawLine($<HTMLCanvasElement>("scene-wave"), time, dt, config);
  } else {
    drawBars($<HTMLCanvasElement>("scene-wave"), time, config, sceneLevel, 1);
  }
}

/**
 * Glowing bars: calm and barely breathing when nobody talks, jumping with the
 * voice they follow. `restAlpha` dims them while quiet (1 keeps them lit).
 */
function drawBars(
  canvas: HTMLCanvasElement,
  time: number,
  look: Pick<SceneWave, "bars" | "spacing" | "barWidth" | "color" | "glowColor">,
  level: number,
  restAlpha: number,
): void {
  if (!fitCanvas(canvas)) return;
  const { width, height } = canvas;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  const n = look.bars.length;
  const barWidth = look.barWidth * width;
  const activity = Math.min(1, level * 3);
  ctx.globalAlpha = restAlpha + (1 - restAlpha) * activity;
  ctx.fillStyle = look.color;
  if (look.glowColor) {
    ctx.shadowColor = look.glowColor;
    ctx.shadowBlur = barWidth * 2.2;
  }
  look.bars.forEach((rest, i) => {
    const calm = 1 + 0.05 * Math.sin(time / 700 + i * 0.9);
    // Each bar moves at its own pace, so the wave ripples instead of pumping as one block.
    const wobble = 0.5 + 0.5 * Math.sin(time / (85 + i * 23) + i * 1.7) * Math.sin(time / (210 + i * 31));
    const lively = 0.45 + level * 1.5 * (0.55 + 0.75 * wobble);
    const scale = calm * (1 - activity) + lively * activity;
    const h = Math.min(height * 0.92, Math.max(barWidth, rest * height * scale));
    const x = width / 2 + (i - (n - 1) / 2) * look.spacing * width - barWidth / 2;
    const y = (height - h) / 2;
    ctx.beginPath();
    ctx.roundRect(x, y, barWidth, h, barWidth / 2);
    // Twice for a stronger glow, like the light in the picture.
    ctx.fill();
    if (look.glowColor) ctx.fill();
  });
  ctx.globalAlpha = 1;
}

/**
 * The call line: a thin glowing line between AVA and the caller that ripples
 * with the voice. The ripples travel away from whoever is talking, toward the
 * listener, and the glow takes that side's color.
 */
function drawLine(canvas: HTMLCanvasElement, time: number, dt: number, config: SceneWave): void {
  if (!fitCanvas(canvas)) return;
  const { width, height } = canvas;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const ratio = window.devicePixelRatio || 1;
  if (avaWaveLevel > 0.04 && avaWaveLevel >= callerWaveLevel) lineSide = 1;
  else if (callerWaveLevel > 0.04) lineSide = -1;
  else if (sceneLevel < 0.02) lineSide = 0;
  const level = Math.max(avaWaveLevel, callerWaveLevel);
  // AVA is on the left, so her ripples run right; the caller's run left.
  linePhase += (dt / 1000) * (lineSide >= 0 ? 1 : -1) * (2 + level * 10);
  const tint = lineSide > 0 ? config.avaColor : lineSide < 0 ? config.callerColor : config.glowColor;

  ctx.clearRect(0, 0, width, height);
  const mid = height / 2;
  const amp = height * 0.45 * Math.min(1, 0.04 + level * 1.6);
  const path = new Path2D();
  const steps = Math.max(60, Math.round(width / (3 * ratio)));
  for (let s = 0; s <= steps; s++) {
    const u = s / steps;
    // Taper to nothing at both ends, so the line meets the picture's own glow softly.
    const envelope = Math.pow(Math.sin(Math.PI * u), 1.5);
    const k = u * 26 - linePhase * 6;
    const wave = Math.sin(k) * 0.6 + Math.sin(k * 2.3 + time / 170) * 0.3 + Math.sin(k * 0.5 - time / 400) * 0.25;
    const y = mid + amp * envelope * wave;
    if (s === 0) path.moveTo(0, y);
    else path.lineTo(u * width, y);
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.shadowColor = tint;
  ctx.shadowBlur = (8 + level * 18) * ratio;
  ctx.strokeStyle = withAlpha(tint, 0.85);
  ctx.lineWidth = (3 + level * 3) * ratio;
  ctx.stroke(path);
  ctx.shadowBlur = 4 * ratio;
  ctx.strokeStyle = config.color;
  ctx.lineWidth = 1.4 * ratio;
  ctx.stroke(path);
}

// ---- Header ------------------------------------------------------------

function showHeader(screen: ScreenConfig): void {
  const root = document.documentElement.style;
  root.setProperty("--accent", screen.accentColor);
  root.setProperty("--wave", screen.waveColor);
  root.setProperty("--bg", screen.backgroundColor);
  video.style.objectFit = screen.videoFit;
  root.setProperty("--avatar-share", String(screen.avatarShare));
  speakerNames.avatar = screen.avaName;
  speakerNames.visitor = screen.visitorName;

  const headline = $("headline");
  const at = screen.accentText ? screen.headline.indexOf(screen.accentText) : -1;
  if (at < 0) headline.textContent = screen.headline;
  else {
    const accent = document.createElement("span");
    accent.className = "accent";
    accent.textContent = screen.accentText;
    headline.replaceChildren(
      screen.headline.slice(0, at),
      accent,
      screen.headline.slice(at + screen.accentText.length),
    );
  }

  const subtitle = $("subtitle");
  subtitle.textContent = screen.subtitle;
  subtitle.hidden = !screen.subtitle;

  const logo = $<HTMLImageElement>("logo-image");
  const logoText = $("logo-text");
  logoText.textContent = screen.logoText;
  logoText.hidden = Boolean(screen.logo) || !screen.logoText;
  logo.onerror = null;
  logo.hidden = !screen.logo;
  if (!screen.logo) logo.removeAttribute("src");
  if (screen.logo) {
    logo.src = screen.logo;
    logo.hidden = false;
    // A missing logo file falls back to the logo text.
    logo.onerror = () => {
      logo.hidden = true;
      logoText.hidden = !screen.logoText;
    };
  }
}

// ---- Avatar session ----------------------------------------------------

async function openSession(): Promise<Face> {
  const res = await fetch("/api/session", { method: "POST" });
  if (!res.ok) throw new Error(`/api/session answered ${res.status}: ${await res.text()} (see the server's Terminal window)`);
  const { renderer, sessionToken } = (await res.json()) as { renderer: Renderer; sessionToken: string };
  const opened = createFace(renderer, sessionToken);
  opened.onDisconnected(() => {
    if (opened === session) void endVisit();
    if (opened === spare) {
      spare = null;
      setTimeout(warmUp, 5000);
    }
  });
  opened.onSpeakEnded(() => {
    if (!talking) statusLine.textContent = IDLE_STATUS;
  });
  await opened.start(video);
  return opened;
}

/** Opens the next visit's avatar session in the background, when prewarm is on. */
function warmUp(): void {
  if (!prewarm || spare || warming) return;
  const key = shown?.faceKey;
  warming = openSession()
    .then((opened) => {
      // An admin switched faces while this one loaded: close it and warm the new one.
      if (key !== shown?.faceKey) {
        void opened.stop().catch(() => {});
        setTimeout(warmUp, 0);
        return;
      }
      spare = opened;
    })
    .catch((err) => {
      console.error("prewarm failed", err);
      setTimeout(warmUp, 15000);
    })
    .finally(() => {
      warming = null;
    });
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === "object" && err) {
    try {
      return JSON.stringify(err);
    } catch {}
  }
  return String(err);
}

/** Sends a kiosk error to the server, so it shows in the Terminal window too. */
function reportError(message: string): void {
  void fetch("/api/kiosk-error", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: message.slice(0, 2000) }),
  }).catch(() => {});
}

/** The longest a visitor waits after tapping Start before we say something went wrong. */
const START_TIMEOUT_MS = 20000;

/** Set when the server says today's limit is reached; the visit being started is dropped. */
let limitText: string | null = null;

async function startVisit(): Promise<void> {
  limitText = null;
  // The image scene plays the voice in this page, which browsers only allow after a tap.
  if (document.body.classList.contains("scene-mode")) unlockAudio();
  startButton.disabled = true;
  // The visit status line is hidden until the visit starts, so report on the start screen.
  attractStatus.textContent = "Starting…";
  // Ava's chat and her first words get ready on the server while the face loads.
  const tappedAt = performance.now();
  send({ type: "visit_starting" });
  const opening = (async () => {
    if (warming) await warming;
    const ready = spare ?? (await openSession());
    spare = null;
    return ready;
  })();
  let timedOut = false;
  try {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => {
        timedOut = true;
        reject(new Error(`the avatar did not start within ${START_TIMEOUT_MS / 1000} seconds`));
      }, START_TIMEOUT_MS),
    );
    session = await Promise.race([opening, timeout]);
    if (limitText) {
      // Refused while the face was loading: close it straight away (it bills while open).
      const refused = session;
      session = null;
      void refused.stop().catch(() => {});
      attractStatus.textContent = limitText;
      return;
    }
    attractStatus.textContent = "";
    document.body.classList.add("in-visit");
    send({ type: "start_visit", faceMs: Math.round(performance.now() - tappedAt) });
  } catch (err) {
    console.error("[kiosk] Start failed:", err);
    reportError(`Start failed: ${describe(err)}`);
    attractStatus.textContent = limitText ?? "The avatar is taking a break. Please ask a booth teammate.";
    session = null;
    send({ type: "visit_cancelled" });
    // A session that turns up after we gave up is closed, not left running (and billing).
    if (timedOut) void opening.then((late) => late.stop()).catch(() => {});
  } finally {
    startButton.disabled = false;
  }
}

/** Version 3: until when the caller's last loudness report counts (they talk into their phone, not this mic). */
let callerLevelUntil = 0;

/** True while the visitor's side of the wave should move: holding to talk, or talking on a phone call. */
function callerTalking(state: string | undefined): boolean {
  return state === "listening" || (Boolean(shown?.phone) && performance.now() < callerLevelUntil);
}

/** Version 3: a phone call came in; show it on the scene. The kiosk plays no sound. */
function startCall(): void {
  if (!shown?.phone) return;
  void session?.stop().catch(() => {});
  session = createMirrorFace();
  transcript.clear();
  attractStatus.textContent = "";
  document.body.classList.add("in-visit");
  statusLine.textContent = "";
}

async function endVisit(): Promise<void> {
  const ending = session;
  session = null;
  document.body.classList.remove("in-visit");
  delete document.body.dataset.state;
  transcript.clear();
  setSuggestions(startSuggestions);
  statusLine.textContent = "";
  await ending?.stop().catch(() => {});
  // Settings an admin changed during the visit wait until the visitor has gone.
  if (pendingShow) {
    const next = pendingShow;
    pendingShow = null;
    applyShow(next);
  }
  warmUp();
}

// ---- Push-to-talk microphone -------------------------------------------

const workletSource = `
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0][0];
    if (channel) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor("capture", Capture);
`;

async function openMic(): Promise<{ context: AudioContext; stop(): void }> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  // A 16 kHz context makes the browser resample for us.
  const context = new AudioContext({ sampleRate: 16000 });
  await context.audioWorklet.addModule(URL.createObjectURL(new Blob([workletSource], { type: "text/javascript" })));
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, "capture");
  node.port.onmessage = (event: MessageEvent<Float32Array>) => {
    if (!talking || socket.readyState !== WebSocket.OPEN) return;
    const samples = event.data;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    micLevel = micLevel * 0.6 + Math.sqrt(sum / samples.length) * 0.4;
    const pcm = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-1, Math.min(1, samples[i])) * 0x7fff;
    socket.send(pcm.buffer);
  };
  source.connect(node);
  return { context, stop: () => stream.getTracks().forEach((t) => t.stop()) };
}

async function pressTalk(): Promise<void> {
  // On a phone call the visitor talks into their phone, not the kiosk.
  if (!session || talking || shown?.phone) return;
  mic ??= await openMic();
  await mic.context.resume();
  talking = true;
  talkButton.classList.add("active");
  send({ type: "ptt_start" });
}

function releaseTalk(): void {
  if (!talking) return;
  talking = false;
  micLevel = 0;
  talkButton.classList.remove("active");
  send({ type: "ptt_end" });
}

// ---- Wiring ------------------------------------------------------------

startButton.addEventListener("click", () => void startVisit());
talkButton.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  void pressTalk();
});
for (const ev of ["pointerup", "pointerleave", "pointercancel"]) talkButton.addEventListener(ev, releaseTalk);
document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !e.repeat) void pressTalk();
});
document.addEventListener("keyup", (e) => {
  if (e.code === "Space") releaseTalk();
});

// Staff reset: tap the top-left corner three times within two seconds.
let cornerTaps: number[] = [];
$("staff-corner").addEventListener("click", () => {
  const now = Date.now();
  cornerTaps = [...cornerTaps.filter((t) => now - t < 2000), now];
  if (cornerTaps.length >= 3) {
    cornerTaps = [];
    send({ type: "staff_reset" });
  }
});

/** The buttons a new visitor sees before Ava greets them. */
let startSuggestions: string[] = [];

/** Replaces the tap-to-ask buttons (the AVA's quick replies, or the show's questions). */
function setSuggestions(items: string[]): void {
  suggestions.replaceChildren(
    ...items.map((question) => {
      const button = document.createElement("button");
      button.textContent = question;
      button.addEventListener("click", () => send({ type: "ask", text: question }));
      return button;
    }),
  );
}

/** What /api/show sends: the active Ava profile's screen settings and face. */
interface ShowInfo {
  profile: string;
  faceKey: string;
  company: string;
  avatarName: string;
  eventName: string;
  suggestedQuestions: string[];
  screen: ScreenConfig;
  sandbox: boolean;
  prewarm: boolean;
  renderer: Renderer;
  /** Version 3: visits are phone calls to this number; null for walk-up profiles. */
  phone?: { number: string; showCallBox: boolean; bubblesOnlyInCall: boolean } | null;
  voice: string;
}

/** The settings on screen now, and ones that arrived mid-visit and wait for it to end. */
let shown: ShowInfo | null = null;
let pendingShow: ShowInfo | null = null;

/** A visitor is at the kiosk, or one just tapped Start. */
function inVisit(): boolean {
  return session !== null || startButton.disabled || document.body.classList.contains("in-visit");
}

/**
 * Puts a profile's settings on screen. Safe to call again at any time: an admin
 * switching profiles or editing text calls it with no page reload. During a
 * visit only the header and headings change; the layout, face and buttons wait
 * until the visitor leaves.
 */
function applyShow(info: ShowInfo): void {
  const screen = info.screen;
  document.title = `${screen.avaName} · ${info.company}`;
  showHeader(screen);
  startSuggestions = info.suggestedQuestions;
  const wantScene = info.renderer === "image";
  if (inVisit()) {
    // Headings in the scene are text too; update them only if the layout stays the same.
    if (wantScene && shown?.renderer === "image") showScene(screen.scene, { avaName: screen.avaName, avatarName: info.avatarName });
    pendingShow = info;
    return;
  }
  pendingShow = null;
  const faceChanged = shown !== null && shown.faceKey !== info.faceKey;
  if (wantScene) {
    showScene(screen.scene, { avaName: screen.avaName, avatarName: info.avatarName });
    transcript = new BubbleTranscript(screen.scene.idleText);
  } else if (document.body.classList.contains("scene-mode")) {
    hideScene();
    transcript.clear();
    transcript = new Transcript();
  }
  transcript.clear();
  const attractSub = $("attract-sub");
  attractSub.textContent = screen.startPrompt;
  attractSub.hidden = !screen.startPrompt;
  startButton.textContent = screen.startButton || "Start";
  // Version 3: a visit starts when someone phones in, so there is nothing to tap.
  document.body.classList.toggle("phone-mode", Boolean(info.phone));
  document.body.classList.toggle("no-call-box", info.phone?.showCallBox === false);
  document.body.classList.toggle("bubbles-in-call", Boolean(info.phone?.bubblesOnlyInCall));
  sandboxBadge.hidden = !info.sandbox;
  prewarm = Boolean(info.prewarm);
  setSuggestions(startSuggestions);
  shown = info;
  // A face kept warm for the old profile is the wrong face now.
  if (faceChanged || !prewarm) {
    const old = spare;
    spare = null;
    void old?.stop().catch(() => {});
  }
  if (faceChanged) warmUp();
}

async function fetchShow(): Promise<ShowInfo> {
  const res = await fetch("/api/show", { cache: "no-store" });
  if (!res.ok) throw new Error(`/api/show answered ${res.status}`);
  return (await res.json()) as ShowInfo;
}

/** An admin changed the profile: show the new settings without reloading the page. */
async function refreshShow(): Promise<void> {
  try {
    applyShow(await fetchShow());
  } catch (err) {
    console.error("[kiosk] could not load the new settings", err);
    reportError(`Could not load new settings from the admin page: ${describe(err)}`);
  }
}

async function init(): Promise<void> {
  applyShow(await fetchShow());
  attract.hidden = false;
  requestAnimationFrame(drawWave);
  connect();
  warmUp();
}

void init();
