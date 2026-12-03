import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const CannedLines = z.object({
  didNotCatch: z.string(),
  suggest: z.string(),
  deflectAbuse: z.string(),
  endSession: z.string(),
  deflectInjection: z.string(),
  safeFallback: z.string(),
  error: z.string(),
  goodbye: z.string(),
});

/** A text box inside the scene picture, in percent of the picture's width and height. */
const SceneBox = z.object({
  left: z.number().min(0).max(100),
  top: z.number().min(0).max(100),
  width: z.number().min(1).max(100),
  height: z.number().min(1).max(100),
});

/**
 * A picture layer's box (the TV, the headset logo, the bot), in percent of the scene.
 * It may hang past the scene's edges: a bot made bigger or slid left from the robot's
 * spot by the admin page's sliders starts left of the picture, and the kiosk simply
 * crops what is outside the scene. A box entirely outside the scene is refused.
 */
const LayerBox = z
  .object({
    left: z.number().min(-100).max(100),
    top: z.number().min(-100).max(100),
    width: z.number().min(0.5).max(300),
    height: z.number().min(0.5).max(300),
  })
  .refine((b) => b.left < 100 && b.top < 100 && b.left + b.width > 0 && b.top + b.height > 0, {
    message: "the box must overlap the scene; it is entirely outside it",
  });

/**
 * The animated sound wave in the scene. Its box is in percent of the picture; bar
 * heights are fractions of the box's height, and spacing and barWidth fractions of
 * its width. The defaults sit on the wave in the built-in picture, whose own bars
 * were painted out.
 */
const SceneWave = z.object({
  /** false: no animated wave (use with a picture that keeps its own bars). */
  enabled: z.boolean().default(true),
  /**
   * How the wave looks: "bars" is one group of glowing bars in the box below that
   * moves with whoever is talking; "line" is a glowing call line across lineBox
   * that ripples toward the listener, tinted by who is talking; "speakers" puts a
   * small wave at the left of each bubble's heading (avaSpot, callerSpot), in
   * place of the icon painted there, that moves only while that side talks.
   */
  style: z.enum(["bars", "line", "speakers"]).default("bars"),
  left: z.number().min(0).max(100).default(52.45),
  top: z.number().min(0).max(100).default(59.26),
  width: z.number().min(1).max(100).default(9.81),
  height: z.number().min(1).max(100).default(20),
  /** Resting height of each bar, left to right. */
  bars: z.array(z.number().min(0).max(1)).min(1).default([0.088, 0.176, 0.333, 0.245, 0.495, 0.296, 0.269, 0.185, 0.088]),
  spacing: z.number().positive().default(0.0936),
  barWidth: z.number().positive().default(0.042),
  color: z.string().default("#ffffff"),
  glowColor: z.string().default("#4d9fff"),
  /** The "line" style's box, in percent of the picture; the line runs across its middle. */
  lineBox: SceneBox.default({ left: 38.4, top: 63, width: 37.6, height: 12 }),
  /**
   * The "speakers" style's two small waves, left of each bubble's heading, each the
   * size of AVA's painted bars icon. They sit over the painted icons (the phone and
   * the bars) and hide them under spotBacking, the bubble's own white.
   */
  avaSpot: SceneBox.default({ left: 19.22, top: 9.7, width: 3.43, height: 4.95 }),
  callerSpot: SceneBox.default({ left: 70.27, top: 10.49, width: 3.43, height: 4.95 }),
  spotBacking: z.string().default("#fefefe"),
  /** The small waves' resting bar heights (shaped like the painted icon), spacing and bar width, as fractions of the spot. */
  spotBars: z.array(z.number().min(0).max(1)).min(1).default([0.2, 0.6, 0.4, 0.88, 0.6, 0.2]),
  spotSpacing: z.number().positive().default(0.16),
  spotBarWidth: z.number().positive().default(0.085),
  /** Each side's color, for the "line" tint and the "speakers" bars. */
  avaColor: z.string().default("#ff5a1f"),
  callerColor: z.string().default("#2f5bff"),
});

/**
 * The robot's mouth, drawn over the picture: a recessed speaker slot with a row
 * of light segments that blink with each syllable while AVA speaks. Its box is in
 * percent of the picture; the mouth is centered in it.
 */
const SceneMouth = z.object({
  /** false: no mouth (use with a picture that already has one). */
  enabled: z.boolean().default(true),
  left: z.number().min(0).max(100).default(14.61),
  top: z.number().min(0).max(100).default(51.39),
  width: z.number().min(1).max(100).default(5.74),
  height: z.number().min(1).max(100).default(6.94),
  /** Mouth width as a share of the box's width (the rest leaves room for the glow). */
  size: z.number().min(0.1).max(1).default(0.6),
  /** The segments' light when lit, and the glow around them (and their color when dim). */
  color: z.string().default("#fff4e6"),
  glowColor: z.string().default("#ffd08a"),
});

/**
 * Pictures laid over the scene so one scene can be tailored to each agency from
 * the admin page: the TV on the wall, the logo on the live agent's headset and
 * the bot itself. Each layer's image is "" (keep the scene as it is), a file in
 * shows/<show>/assets/ (the admin page uploads to assets/uploads/), a path under
 * public/ ("/...") or an https URL. Boxes are in percent of the picture.
 */
const SceneTvLayer = z.object({
  /** What to show on the TV: "" keeps the picture's own screen. */
  image: z.string().default(""),
  /** The TV's screen in the picture. */
  box: LayerBox.default({ left: 47.4, top: 11.4, width: 20.3, height: 18.4 }),
  /**
   * A black-and-white picture the size of `box` (white = TV, black = whatever is
   * in front of it, like heads), so people in front stay in front. "" for none.
   */
  mask: z.string().default("/scene-layers/robot-tv-mask.png"),
  /**
   * The same for the whole scene: white where the back wall (and so a TV picture)
   * can be seen, clear where something stands in front of it (heads, plants, the
   * painted speech bubbles, the caller's side). It stays lined up with the scene
   * wherever the box is moved or resized, so those stay in front of a bigger TV.
   * Used instead of `mask` when set; "" goes back to `mask`.
   */
  matte: z.string().default("/scene-layers/robot-tv-matte.png"),
  /**
   * "own" (default): the scene's big TV is painted out (`wall`) and a smaller TV
   * with its own frame hangs at `ownBox`, where no head or bubble overlaps it.
   * "scene": the picture goes on the scene's own TV screen (`box`, `mask`, `matte`).
   */
  style: z.enum(["own", "scene"]).default("own"),
  /** Where the smaller TV hangs, frame included, in percent of the scene. */
  ownBox: SceneBox.default({ left: 50.55, top: 10, width: 14.5, height: 14.5 }),
  /** The wall that covers the scene's own TV for the "own" style (a picture with see-through heads), and where it goes. */
  wall: z.string().default("/scene-layers/robot-tv-wall.webp"),
  wallBox: SceneBox.default({ left: 46.6, top: 10.3, width: 26.4, height: 20.4 }),
  /** "cover" fills the screen and crops the image's edges; "contain" shows all of it on the screen's color. */
  fit: z.enum(["cover", "contain"]).default("cover"),
  /** Screen color around a "contain" image. */
  color: z.string().default("#0a1f4d"),
  /** Size of the image on the screen: 1 as fitted, less leaves a border of the screen color, more zooms in. */
  zoom: z.number().min(0.3).max(3).default(1),
  /** Where the image sits on the screen, 0..100 across and down (50 = centered), when it doesn't fill it or is cropped. */
  x: z.number().min(0).max(100).default(50),
  y: z.number().min(0).max(100).default(50),
  /** Blur so the image sits in the background like the rest of the room: 0 is sharp, 1 matches the picture. */
  softness: z.number().min(0).max(3).default(1),
});

const SceneHeadsetLogoLayer = z.object({
  /** The logo on the live agent's headset: "" keeps the picture's own. */
  image: z.string().default(""),
  /** The headset's ear cup. */
  box: LayerBox.default({ left: 47.03, top: 39.63, width: 2.09, height: 4.44 }),
  /** Ear-cup color painted under the logo, so the old logo does not show around it. "" paints nothing. */
  backing: z.string().default("#121418"),
  /** Share of the ear cup the logo fills. */
  size: z.number().min(0.2).max(1).default(0.72),
});

const SceneBotLayer = z.object({
  /** The bot, e.g. an agency mascot with a transparent background: "" keeps the scene's robot. */
  image: z.string().default(""),
  /** Where the bot stands. The default is where the scene's robot is. */
  box: LayerBox.default({ left: 2.24, top: 25.37, width: 22.9, height: 58.4 }),
  /** The scene without its robot, shown behind a custom bot. "" keeps the picture (the robot shows behind). */
  plate: z.string().default("/scene-layers/robot-plate.jpg"),
  /** What stands in front of the robot (laptop, desk, plants), cut out, so a custom bot sits behind it. "" for none. */
  foreground: z.string().default("/scene-layers/robot-foreground.webp"),
  /**
   * Mirror the picture left to right, so the bot faces the same way as the
   * robot (toward the agent). Set when a picture is uploaded, from the way it faces.
   */
  flip: z.boolean().default(false),
  /**
   * How much of the picture shows, from the top, 0.2..1: like the robot, a custom
   * bot shows from about the middle up, the rest behind the desk. That part is
   * sized to the box, so the bot comes out the robot's size.
   */
  show: z.number().min(0.2).max(1).default(0.6),
  /**
   * The light mouth on a custom bot, in percent of the whole picture as it would
   * be drawn unflipped, so it moves, scales and mirrors with the bot.
   */
  mouth: z
    .object({
      /** Off until someone places it: a mascot's mouth (or beak) is never where the robot's was. */
      enabled: z.boolean().default(false),
      left: z.number().min(-50).max(150).default(54),
      top: z.number().min(-50).max(150).default(44.5),
      width: z.number().min(1).max(200).default(25),
      height: z.number().min(1).max(200).default(11.9),
    })
    .default({ enabled: false, left: 54, top: 44.5, width: 25, height: 11.9 }),
});

const SceneLayers = z.object({
  tv: SceneTvLayer.default(SceneTvLayer.parse({})),
  headsetLogo: SceneHeadsetLogoLayer.default(SceneHeadsetLogoLayer.parse({})),
  bot: SceneBotLayer.default(SceneBotLayer.parse({})),
});

/**
 * The "image" renderer: one landscape picture, full screen, with the AVA's words
 * typing into one speech bubble and the visitor's into another. The defaults fit
 * the built-in picture (public/ava-scene.jpg, a robot, an agent and a caller).
 */
const SceneScreenFields = z.object({
  /**
   * A built-in picture with its bubbles, wave and mouth already placed: "robot"
   * (public/ava-scene.jpg) or "irs-example" (public/ava-scene-irs.jpg, an example
   * scene for demos). Anything set in show.json still wins over the preset.
   */
  preset: z.enum(["robot", "irs-example"]).default("robot"),
  /** The picture: "" for the built-in one, a file in shows/<show>/assets/, a path under public/ ("/..."), or an https URL. Bubbles must be empty. */
  image: z.string().default(""),
  /** Width / height of the picture, so the text boxes stay on the bubbles at any screen size. */
  aspectRatio: z.number().positive().default(1916 / 1080),
  /** The blank part of the AVA's bubble, where its words type out. */
  avaBox: SceneBox.default({ left: 18.4, top: 15.0, width: 24.4, height: 20.2 }),
  /** The blank part of the caller's bubble, where the visitor's words type out. */
  callerBox: SceneBox.default({ left: 70.0, top: 16.3, width: 22.8, height: 9.2 }),
  /** Largest text size in the bubbles, in percent of the picture's width; longer text shrinks to fit. */
  fontSize: z.number().positive().default(1.75),
  /** Text color in the AVA's bubble and in the caller's bubble. */
  avaColor: z.string().default("#14213d"),
  callerColor: z.string().default("#14213d"),
  /**
   * Headings at the top of the two bubbles, next to their icons. {{avaName}} is the
   * screen's avaName and {{avatarName}} the show's avatarName, so each demo's
   * show.json can name its own virtual agent.
   */
  avaTitle: z.string().default("{{avaName}} – Virtual Agent"),
  callerTitle: z.string().default("Caller"),
  /** Where the headings go, in percent of the picture (to the right of each bubble's icon). */
  avaTitleBox: SceneBox.default({ left: 23.1, top: 10.4, width: 19.6, height: 3.7 }),
  callerTitleBox: SceneBox.default({ left: 73.7, top: 10.8, width: 18.4, height: 4 }),
  /** Heading size in percent of the picture's width; long names shrink to fit. */
  titleSize: z.number().positive().default(1.95),
  avaTitleColor: z.string().default("#0d1b4f"),
  callerTitleColor: z.string().default("#0d1b4f"),
  /** What the AVA's bubble says before a visit starts. "" leaves it empty. */
  idleText: z.string().default("Hi! Tap Start and ask me anything."),
  /**
   * The picture's bubble areas painted out (transparent elsewhere), laid over it to hide
   * the bubbles between Version 3 calls. "" uses the built-in one for the built-in
   * pictures; a custom picture without one keeps its (empty) bubbles.
   */
  bubbleCover: z.string().default(""),
  /** The glowing sound wave drawn over the picture, moving with the voice and the visitor's mic. */
  wave: SceneWave.default(SceneWave.parse({})),
  /** The robot's light mouth, which glows while AVA speaks. */
  mouth: SceneMouth.default(SceneMouth.parse({})),
  /** Agency pictures over the scene: the TV, the agent's headset logo and the bot. All off by default. */
  layers: SceneLayers.default(SceneLayers.parse({})),
});

/**
 * Each preset's settings, used wherever show.json leaves a setting out. The
 * "robot" preset is the schema's own defaults, so it needs nothing here.
 */
export const SCENE_PRESETS: Record<string, Record<string, unknown>> = {
  "irs-example": {
    image: "/ava-scene-irs.jpg",
    aspectRatio: 1670 / 942,
    avaBox: { left: 19.3, top: 15, width: 23.3, height: 21 },
    callerBox: { left: 70.8, top: 16.1, width: 21.2, height: 10.4 },
    avaTitleBox: { left: 23.4, top: 10, width: 15.4, height: 4 },
    callerTitleBox: { left: 74, top: 10.3, width: 13.6, height: 4.3 },
    wave: {
      style: "speakers",
      left: 49.05,
      top: 60.1,
      width: 9.2,
      height: 17.1,
      lineBox: { left: 37.9, top: 61.7, width: 37.9, height: 14 },
      avaSpot: { left: 19.2, top: 9.41, width: 3.48, height: 5.01 },
      callerSpot: { left: 70.3, top: 10.42, width: 3.43, height: 5.01 },
    },
    // The IRS scene's left side matches the robot scene's, so only its cut-outs differ.
    layers: {
      tv: { mask: "/scene-layers/irs-tv-mask.png", matte: "/scene-layers/irs-tv-matte.png", wall: "/scene-layers/irs-tv-wall.webp" },
      bot: { plate: "/scene-layers/irs-plate.jpg", foreground: "/scene-layers/irs-foreground.webp" },
    },
  },
};

/** show.json's scene with its preset's settings filled in under it, nested settings included. */
function applyScenePreset(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const preset = SCENE_PRESETS[String(raw.preset ?? "")];
  return preset ? deepMerge(preset, raw) : raw;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `over` on top of `under`; objects merge key by key, anything else in `over` wins. */
function deepMerge(under: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...under };
  for (const [key, value] of Object.entries(over)) {
    merged[key] = isPlainObject(value) && isPlainObject(under[key]) ? deepMerge(under[key], value) : value;
  }
  return merged;
}

const SceneScreen = z.preprocess(applyScenePreset, SceneScreenFields);

/** What the kiosk screen shows above the avatar. Text may use {{avatarName}}, {{company}} and {{eventName}}. */
const KioskScreen = z.object({
  /** Big line at the top, e.g. "Meet {{avatarName}}". */
  headline: z.string().default("Meet {{avatarName}}"),
  /** Words in the headline drawn in the accent color, e.g. "{{avatarName}}". "" colors nothing. */
  accentText: z.string().default("{{avatarName}}"),
  /** Accent color for the highlighted words, the listening light and buttons. */
  accentColor: z.string().default("#ff4f1f"),
  /** Color of the sound wave under the transcript. */
  waveColor: z.string().default("#5468ff"),
  /** Page background behind the header and avatar. */
  backgroundColor: z.string().default("#0b1626"),
  /** Logo above the headline: a file in shows/<show>/assets/ (e.g. "logo.svg") or an https URL. */
  logo: z.string().default(""),
  /** Text shown in place of the logo when there is no logo image. "" shows nothing. */
  logoText: z.string().default(""),
  /** How the avatar video fills its frame: "cover" crops the sides to fill it, "contain" shows the whole video. */
  videoFit: z.enum(["cover", "contain"]).default("cover"),
  /** Share of the height under the header given to the avatar (0.3 to 0.8); the transcript gets the rest. */
  avatarShare: z.number().min(0.3).max(0.8).default(0.6),
  /** Name shown on the avatar's lines in the transcript. */
  avaName: z.string().default("{{avatarName}}"),
  /** Name shown on the visitor's lines in the transcript. */
  visitorName: z.string().default("You"),
  /** Smaller line under the headline. "" hides it. */
  subtitle: z.string().default(""),
  /** Line on the start screen above the Start button. "" hides it. */
  startPrompt: z.string().default("{{company}}'s digital host. Tap to start a conversation."),
  /** Label on the Start button. */
  startButton: z.string().default("Start"),
  /** The landscape picture used when the renderer is "image", and where its two speech bubbles are. */
  scene: SceneScreen.default(SceneScreen.parse({})),
});

export const ShowFile = z.object({
  id: z.string(),
  /** Which demo version this profile is, e.g. 1 for the human avatar and 2 for the robot scene. */
  version: z.number().int().positive().optional(),
  /** A short name for that version, shown on the admin page, e.g. "Human avatar". */
  versionName: z.string().optional(),
  eventName: z.string(),
  company: z.string(),
  avatarName: z.string(),
  /** LiveAvatar avatar for this show (from the LiveAvatar dashboard). Ignored in sandbox mode. */
  avatarId: z.string().optional(),
  /**
   * Which face shows the host: "liveavatar" (default) or "anam", hosted faces that
   * lip-sync to our own voice, or "image": no face, just the scene picture with the
   * conversation typing into its speech bubbles (see screen.scene).
   */
  renderer: z.enum(["liveavatar", "anam", "image"]).default("liveavatar"),
  /** Anam avatar for this show (from the Anam Lab), used when renderer is "anam". */
  anamAvatarId: z.string().optional(),
  /** Deepgram Aura voice for the host, e.g. "aura-2-orpheus-en". Also the backup when ElevenLabs is on. */
  voice: z.string().default("aura-2-orpheus-en"),
  /** ElevenLabs voice ID for the host; used when ELEVENLABS_API_KEY is set. Default: "Brian". */
  elevenLabsVoiceId: z.string().default("nPczCjzI2devNBz1zQrb"),
  language: z.string().default("en"),
  /** What the booth is about, for the safety classifier. Default: the company, its products, demos and the event. */
  about: z.string().optional(),
  /** Who writes the answers: "claude" (default) or "genesys" (a Genesys AVA, with Claude as backup). */
  brain: z.enum(["claude", "genesys"]).default("claude"),
  /** Genesys Web Messaging deployment that reaches the AVA; used when brain is "genesys". */
  genesys: z
    .object({
      /** Org region domain, e.g. "mypurecloud.com" or "usw2.pure.cloud". */
      region: z.string().default(""),
      deploymentId: z.string().default(""),
      /** Origin header to send when the deployment restricts domains, e.g. "https://booth.example.com". */
      origin: z.string().default(""),
      /** Claude answers the turn if the AVA has not started answering by then. */
      replyTimeoutMs: z.number().int().positive().default(10000),
      /** The AVA's reply counts as finished after this long with no new message. */
      quietMs: z.number().int().positive().default(800),
      /** true: hold each question until the safety classifier passes it (adds 1-3 s). */
      waitForScreening: z.boolean().default(false),
      /** Sent when a visitor taps Start so the bot's welcome message is out of the way; "" turns it off. */
      warmUpText: z.string().default("Hello"),
      /**
       * true: Claude answers when the AVA fails, is slow or sends nothing. false: Ava stays
       * quiet for that turn instead, so only the AVA's own words are ever spoken (Claude
       * doesn't know the AVA's scenario and may contradict it).
       */
      claudeBackup: z.boolean().default(true),
    })
    .default({
      region: "",
      deploymentId: "",
      origin: "",
      replyTimeoutMs: 10000,
      quietMs: 800,
      waitForScreening: false,
      warmUpText: "Hello",
      claudeBackup: true,
    }),
  /**
   * Version 3: visitors phone this profile's Ava from their own mobile. A Genesys Cloud
   * number's call flow hands the call to this server (Call Audio Connector), and the
   * kiosk shows the call on the robot scene with no sound of its own. Needs renderer "image".
   */
  phone: z
    .object({
      enabled: z.boolean().default(false),
      /** The number visitors dial, for the start screen ({{phoneNumber}} in screen text). */
      phoneNumber: z.string().default(""),
      /** false hides the start screen's "Call … from your phone" box (screen.startPrompt), e.g. while the number is not answering. */
      showCallBox: z.boolean().default(true),
      /** true: the scene's speech bubbles (and their headings) show only while a call is on. */
      bubblesOnlyInCall: z.boolean().default(true),
      /** Spoken first when the brain is Claude. The Genesys AVA greets callers itself. */
      greeting: z.string().optional(),
      /** Replaces kiosk lines that mention the screen or the booth, e.g. "tap one of the options". */
      cannedLines: CannedLines.partial().default({}),
      /** Silence (after Ava answers) before she says goodbye and hangs up. Default: the show's idleResetSeconds. */
      idleResetSeconds: z.number().int().positive().optional(),
      /** Longest call before Ava says goodbye and hangs up, to cap cost. */
      maxCallMinutes: z.number().positive().default(10),
      /** true: the caller can talk over Ava and she stops to listen. */
      bargeIn: z.boolean().default(true),
      /** Words the caller must say over Ava before she stops, so a cough doesn't cut her off. */
      bargeInMinWords: z.number().int().positive().default(2),
      /** Silence that ends the caller's sentence. Lower answers sooner but may cut slow talkers off. */
      endpointingMs: z.number().int().min(10).max(5000).default(400),
    })
    .default({ enabled: false, phoneNumber: "", showCallBox: true, bubblesOnlyInCall: true, cannedLines: {}, maxCallMinutes: 10, bargeIn: true, bargeInMinWords: 2, endpointingMs: 400 }),
  greeting: z.string(),
  suggestedQuestions: z.array(z.string()).default([]),
  keyterms: z.array(z.string()).default([]),
  blockedTerms: z.array(z.string()).default([]),
  competitors: z.array(z.string()).default([]),
  idleResetSeconds: z.number().int().positive().default(45),
  maxStrikes: z.number().int().positive().default(2),
  maxTurnsInMemory: z.number().int().positive().default(8),
  maxVisitorChars: z.number().int().positive().default(600),
  cannedLines: CannedLines,
  screen: KioskScreen.default(KioskScreen.parse({})),
});

export type CannedLineKey = keyof z.infer<typeof CannedLines>;

export type ShowConfig = z.infer<typeof ShowFile> & {
  /** Persona prompt with {{placeholders}} filled in. */
  persona: string;
  /** Booth knowledge the avatar may answer from. */
  knowledge: string;
  /** The same knowledge, one entry per file, for showing where an answer came from. */
  knowledgeFiles: KnowledgeFile[];
};

export interface KnowledgeFile {
  name: string;
  text: string;
}

/** Loads shows/<name>/{show.json,persona.md} plus its knowledge (see loadKnowledge). */
export function loadShow(showsDir: string, name: string): ShowConfig {
  const dir = path.join(showsDir, name);
  const raw = JSON.parse(fs.readFileSync(path.join(dir, "show.json"), "utf8"));
  return buildShow(raw, fs.readFileSync(path.join(dir, "persona.md"), "utf8"), readKnowledgeFiles(dir));
}

/**
 * A show from its parts, as loadShow reads them from disk: the show.json object,
 * the persona prompt and the knowledge files. Throws if show.json is invalid.
 * The admin page uses it to check an edit before anything is written.
 */
export function buildShow(raw: unknown, persona: string, knowledgeFiles: KnowledgeFile[]): ShowConfig {
  const show = ShowFile.parse(raw);
  if (!knowledgeFiles.length) throw new Error("No booth knowledge: add knowledge.md or files in knowledge/.");
  const fill = (text: string) =>
    text
      .replaceAll("{{avatarName}}", show.avatarName)
      .replaceAll("{{company}}", show.company)
      .replaceAll("{{eventName}}", show.eventName)
      .replaceAll("{{competitors}}", show.competitors.join(", ") || "none listed")
      .replaceAll("{{phoneNumber}}", show.phone.phoneNumber || "Ava's number");
  const screen = Object.fromEntries(
    Object.entries(show.screen).map(([key, value]) => [key, typeof value === "string" ? fill(value) : value]),
  ) as typeof show.screen;
  return {
    ...show,
    screen,
    persona: fill(persona),
    knowledge: joinKnowledge(knowledgeFiles),
    knowledgeFiles,
  };
}

export type KioskScreenConfig = z.infer<typeof KioskScreen>;

/**
 * Reads just the kiosk screen settings from shows/<name>/show.json, so edits to
 * the header and transcript names show up on the next page load without a restart.
 */
export function loadScreen(showsDir: string, name: string): KioskScreenConfig {
  const raw = JSON.parse(fs.readFileSync(path.join(showsDir, name, "show.json"), "utf8"));
  const show = ShowFile.pick({ avatarName: true, company: true, eventName: true, screen: true }).parse(raw);
  const fill = (text: string) =>
    text
      .replaceAll("{{avatarName}}", show.avatarName)
      .replaceAll("{{company}}", show.company)
      .replaceAll("{{eventName}}", show.eventName);
  return Object.fromEntries(
    Object.entries(show.screen).map(([key, value]) => [key, typeof value === "string" ? fill(value) : value]),
  ) as KioskScreenConfig;
}

/** Roughly 100k tokens; beyond this replies slow down and cost more. */
const KNOWLEDGE_WARN_CHARS = 400_000;

/**
 * Booth knowledge is knowledge.md (if present) plus every .md and .txt file in
 * the show's knowledge/ folder, in name order, each tagged with its file name.
 */
export function loadKnowledge(showDir: string): string {
  return joinKnowledge(readKnowledgeFiles(showDir));
}

export function readKnowledgeFiles(showDir: string): KnowledgeFile[] {
  const files: string[] = [];
  if (fs.existsSync(path.join(showDir, "knowledge.md"))) files.push("knowledge.md");
  const folder = path.join(showDir, "knowledge");
  if (fs.existsSync(folder)) {
    for (const name of fs.readdirSync(folder).sort()) {
      if (/\.(md|txt)$/i.test(name)) files.push(path.join("knowledge", name));
    }
  }
  if (!files.length) throw new Error(`No booth knowledge in ${showDir}: add knowledge.md or files in knowledge/.`);
  return files.map((name) => ({ name, text: fs.readFileSync(path.join(showDir, name), "utf8").trim() }));
}

function joinKnowledge(files: KnowledgeFile[]): string {
  const knowledge = files.map((f) => `<source name="${f.name}">\n${f.text}\n</source>`).join("\n\n");
  if (knowledge.length > KNOWLEDGE_WARN_CHARS) {
    console.warn(`Booth knowledge is ${knowledge.length} characters; consider trimming it to the topics visitors ask about.`);
  }
  return knowledge;
}

export interface Env {
  port: number;
  kioskId: string;
  showName: string;
  logDir: string;
  claudeModel: string;
  /** Model for the input classifier; a faster model here cuts the wait before speech. */
  classifierModel: string;
  claudeEffort: "low" | "medium" | "high" | "xhigh" | "max";
  liveAvatarApiKey?: string;
  liveAvatarSandbox: boolean;
  /** LIVEAVATAR_AVATAR_ID, an override for the show's avatarId. */
  liveAvatarAvatarId?: string;
  liveAvatarVideoQuality: "very_high" | "high" | "medium" | "low";
  /**
   * LIVEAVATAR_PREWARM: keep an avatar session open between visits so Start is
   * instant. Uses credits the whole time the page is open; never in sandbox.
   */
  liveAvatarPrewarm: boolean;
  /** AVA_RENDERER: overrides the show's renderer ("liveavatar", "anam" or "image"). */
  renderer?: Renderer;
  anamApiKey?: string;
  /** ANAM_AVATAR_ID, an override for the show's anamAvatarId. */
  anamAvatarId?: string;
  deepgramApiKey?: string;
  deepgramSttModel: string;
  /** DEEPGRAM_TTS_MODEL, an override for the show's voice. */
  deepgramTtsModel?: string;
  /** ELEVENLABS_API_KEY: when set, the host speaks with ElevenLabs and Deepgram is the backup. */
  elevenLabsApiKey?: string;
  /** ELEVENLABS_VOICE_ID, an override for the show's elevenLabsVoiceId. */
  elevenLabsVoiceId?: string;
  elevenLabsModel: string;
  /** AVA_BRAIN: overrides the show's brain ("claude" or "genesys"). */
  brain?: "claude" | "genesys";
  /** GENESYS_REGION, GENESYS_DEPLOYMENT_ID and GENESYS_ORIGIN: override the show's genesys settings. */
  genesysRegion?: string;
  genesysDeploymentId?: string;
  genesysOrigin?: string;
}

/** The only avatar LiveAvatar allows in sandbox mode ("Wayne"). */
export const SANDBOX_AVATAR_ID = "dd73ea75-1218-4ef3-92ce-606d5f7fbc0a";

export function readEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const effort = env.CLAUDE_EFFORT ?? "low";
  if (!["low", "medium", "high", "xhigh", "max"].includes(effort)) {
    throw new Error(`CLAUDE_EFFORT must be low, medium, high, xhigh or max (got "${effort}")`);
  }
  const quality = env.LIVEAVATAR_VIDEO_QUALITY ?? "high";
  if (!["very_high", "high", "medium", "low"].includes(quality)) {
    throw new Error(`LIVEAVATAR_VIDEO_QUALITY must be very_high, high, medium or low (got "${quality}")`);
  }
  const brain = env.AVA_BRAIN?.toLowerCase() || undefined;
  if (brain && brain !== "claude" && brain !== "genesys") {
    throw new Error(`AVA_BRAIN must be claude or genesys (got "${env.AVA_BRAIN}")`);
  }
  const renderer = env.AVA_RENDERER?.toLowerCase() || undefined;
  if (renderer && !RENDERERS.includes(renderer as Renderer)) {
    throw new Error(`AVA_RENDERER must be liveavatar, anam or image (got "${env.AVA_RENDERER}")`);
  }
  const sandbox = (env.LIVEAVATAR_SANDBOX ?? "true").toLowerCase() !== "false";
  return {
    port: Number(env.PORT ?? 3000),
    kioskId: env.KIOSK_ID ?? "booth-1",
    showName: env.SHOW ?? "demo",
    logDir: env.LOG_DIR ?? "logs",
    claudeModel: env.CLAUDE_MODEL || "claude-opus-5-5",
    classifierModel: env.CLAUDE_CLASSIFIER_MODEL || "claude-haiku-4-5",
    claudeEffort: effort as Env["claudeEffort"],
    liveAvatarApiKey: env.LIVEAVATAR_API_KEY || undefined,
    liveAvatarSandbox: sandbox,
    liveAvatarAvatarId: env.LIVEAVATAR_AVATAR_ID || undefined,
    liveAvatarVideoQuality: quality as Env["liveAvatarVideoQuality"],
    liveAvatarPrewarm: !sandbox && (env.LIVEAVATAR_PREWARM ?? "").toLowerCase() === "true",
    renderer: renderer as Env["renderer"],
    anamApiKey: env.ANAM_API_KEY || undefined,
    anamAvatarId: env.ANAM_AVATAR_ID || undefined,
    deepgramApiKey: env.DEEPGRAM_API_KEY || undefined,
    deepgramSttModel: env.DEEPGRAM_STT_MODEL ?? "nova-3",
    deepgramTtsModel: env.DEEPGRAM_TTS_MODEL || undefined,
    elevenLabsApiKey: env.ELEVENLABS_API_KEY || undefined,
    elevenLabsVoiceId: env.ELEVENLABS_VOICE_ID || undefined,
    elevenLabsModel: env.ELEVENLABS_MODEL || "eleven_flash_v2_5",
    brain: brain as Env["brain"],
    genesysRegion: env.GENESYS_REGION || undefined,
    genesysDeploymentId: env.GENESYS_DEPLOYMENT_ID || undefined,
    genesysOrigin: env.GENESYS_ORIGIN || undefined,
  };
}

/**
 * Which avatar to start. Sandbox mode only allows the sandbox avatar; otherwise
 * LIVEAVATAR_AVATAR_ID wins over the show's avatarId.
 */
export function pickAvatarId(env: Env, show: Pick<ShowConfig, "avatarId">): string {
  if (env.liveAvatarSandbox) return SANDBOX_AVATAR_ID;
  const id = env.liveAvatarAvatarId || show.avatarId;
  if (!id) throw new Error('Live mode needs an avatar: set "avatarId" in show.json or LIVEAVATAR_AVATAR_ID.');
  return id;
}

/**
 * The Genesys settings to use, or null when the show answers with Claude.
 * Environment variables win over show.json.
 */
export function pickGenesys(env: Env, show: Pick<ShowConfig, "brain" | "genesys">): ShowConfig["genesys"] | null {
  if ((env.brain ?? show.brain) !== "genesys") return null;
  const settings = {
    ...show.genesys,
    region: env.genesysRegion || show.genesys.region,
    deploymentId: env.genesysDeploymentId || show.genesys.deploymentId,
    origin: env.genesysOrigin || show.genesys.origin,
  };
  if (!settings.region || !settings.deploymentId) {
    throw new Error(
      'The Genesys brain needs a region and deploymentId: set "genesys" in show.json or GENESYS_REGION and GENESYS_DEPLOYMENT_ID.',
    );
  }
  return settings;
}

export const RENDERERS = ["liveavatar", "anam", "image"] as const;
export type Renderer = (typeof RENDERERS)[number];

/** The face to use and its avatar ("" for the image scene). Environment variables win over show.json. */
export function pickRenderer(
  env: Env,
  show: Pick<ShowConfig, "renderer" | "avatarId" | "anamAvatarId">,
): { renderer: Renderer; avatarId: string } {
  const renderer = env.renderer ?? show.renderer;
  // The image scene has no face, so it needs no avatar service or key.
  if (renderer === "image") return { renderer, avatarId: "" };
  if (renderer === "anam") {
    if (!env.anamApiKey) throw new Error("ANAM_API_KEY is required when the renderer is anam.");
    const avatarId = env.anamAvatarId || show.anamAvatarId;
    if (!avatarId) throw new Error('The Anam face needs an avatar: set "anamAvatarId" in show.json or ANAM_AVATAR_ID.');
    return { renderer, avatarId };
  }
  if (!env.liveAvatarApiKey) throw new Error("LIVEAVATAR_API_KEY is required to start avatar sessions.");
  return { renderer, avatarId: pickAvatarId(env, show) };
}
