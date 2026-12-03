import "dotenv/config";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { adminRouter, StartError } from "./admin.ts";
import { defaultTvImage, sceneForKiosk } from "./sceneAssets.ts";
import { AdminAuth } from "./adminAuth.ts";
import { KioskGate, positiveInt, seedShows, UsageCap } from "./hosting.ts";
import { ProfileStore } from "./profiles.ts";
import { ClaudeBrain, type Brain } from "./brain.ts";
import { loadShow, pickGenesys, pickRenderer, readEnv, type Renderer, type ShowConfig } from "./config.ts";
import { Conversation, warmLines } from "./conversation.ts";
import { FallbackBrain, GenesysBrain, webMessagingUrl } from "./genesys.ts";
import { InputClassifier } from "./guardrails.ts";
import { InsightHub } from "./insights.ts";
import { createAnamSessionToken } from "./anam.ts";
import { createLiteSessionToken } from "./liveavatar.ts";
import { SourceMatcher } from "./sources.ts";
import { TranscriptLog } from "./transcriptLog.ts";
import { readBuildInfo, versionLabel } from "./version.ts";
import { apiKeyMatches, AudioConnectorSession } from "./phone/audioConnector.ts";
import { mulawToLinear } from "./phone/audio.ts";
import { PhoneCall } from "./phone/call.ts";
import { DeepgramCallStt } from "./phone/listener.ts";
import { phoneShow, type PhoneSettings } from "./phone/phoneShow.ts";
import { DeepgramStt, DeepgramTts, ElevenLabsTts, elevenLabsPlanCheck, FallbackTts, pcmToWav, type Stt, type Tts } from "./voice.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const env = readEnv();
const build = readBuildInfo(root);
console.log(`Ava ${versionLabel(build)}`);
/**
 * Profiles live in the repo's shows/ folder, or in SHOWS_DIR when set (on Render,
 * a folder on the persistent disk, so admin edits, uploaded pictures and the change
 * log survive deploys). Profiles that ship with the code are copied there once.
 */
const repoShowsDir = path.join(root, "shows");
const showsDir = process.env.SHOWS_DIR ? path.resolve(root, process.env.SHOWS_DIR) : repoShowsDir;
if (showsDir !== repoShowsDir) {
  const copied = seedShows(repoShowsDir, showsDir);
  console.log(`PROFILES: kept in ${showsDir}${copied.length ? `; copied in from the code: ${copied.join(", ")}` : ""}.`);
}
const store = new ProfileStore(showsDir);

if (!env.deepgramApiKey) throw new Error("DEEPGRAM_API_KEY is required for speech-to-text and text-to-speech.");

// AVA_ANTHROPIC_API_KEY works where the host reserves ANTHROPIC_API_KEY for itself
// (Claude cloud environments do); otherwise the SDK reads ANTHROPIC_API_KEY.
const client = new Anthropic({ apiKey: process.env.AVA_ANTHROPIC_API_KEY || undefined });
if (env.elevenLabsApiKey) {
  void elevenLabsPlanCheck(env.elevenLabsApiKey).then(({ ok, message }) => (ok ? console.log(message) : console.warn(message)));
}
const stt = new DeepgramStt(env.deepgramApiKey, env.deepgramSttModel, "en");
const log = new TranscriptLog(path.resolve(root, env.logDir));
/** Public hosting (Render): an access code for the kiosk, and a daily cap on visits and questions. */
const gate = new KioskGate(process.env.KIOSK_ACCESS_CODE, positiveInt(process.env.KIOSK_ACCESS_DAYS));
if (gate.problem) console.warn(`ACCESS: ${gate.problem} Nobody can sign in to the kiosk until it is fixed.`);
const usage = new UsageCap(
  path.join(path.resolve(root, env.logDir), "usage.json"),
  { visitsPerDay: positiveInt(process.env.MAX_VISITS_PER_DAY), turnsPerDay: positiveInt(process.env.MAX_TURNS_PER_DAY) },
  process.env.USAGE_TIME_ZONE || "UTC",
);
const LIMIT_TEXT = "Ava has had a busy day and is resting now. Please try again tomorrow.";
const insights = new InsightHub();
/** A voice and the fixed lines it has already said, kept across profile switches. */
interface Voice {
  tts: Tts;
  fallbackTts: FallbackTts | null;
  lineAudio: Map<string, Promise<Buffer>>;
}
const voices = new Map<string, Voice>();

function voiceFor(deepgramVoice: string, elevenLabsVoice: string): Voice {
  const key = env.elevenLabsApiKey ? `${elevenLabsVoice}|${env.elevenLabsModel}|${deepgramVoice}` : deepgramVoice;
  let voice = voices.get(key);
  if (!voice) {
    const deepgramTts = new DeepgramTts(env.deepgramApiKey!, deepgramVoice);
    const fallbackTts = env.elevenLabsApiKey
      ? new FallbackTts(new ElevenLabsTts(env.elevenLabsApiKey, elevenLabsVoice, env.elevenLabsModel), deepgramTts, {
          primaryName: "ElevenLabs",
          backupName: "Deepgram",
        })
      : null;
    voice = { tts: fallbackTts ?? deepgramTts, fallbackTts, lineAudio: new Map() };
    voices.set(key, voice);
  }
  return voice;
}

/** Everything built from one Ava profile. Switching profiles builds a new one and swaps it in. */
interface Runtime {
  name: string;
  show: ShowConfig;
  renderer: Renderer;
  avatarId: string;
  sandbox: boolean;
  prewarm: boolean;
  genesys: ShowConfig["genesys"] | null;
  /** Version 3: visitors phone in and the kiosk shows the call. Null for walk-up profiles. */
  phone: { show: ShowConfig; settings: PhoneSettings; stt: DeepgramCallStt } | null;
  makeBrain(): Brain;
  classifier: InputClassifier;
  tts: Tts;
  fallbackTts: FallbackTts | null;
  stt: Stt;
  voiceName: string;
  deepgramVoice: string;
  elevenLabsVoice: string;
  sources: SourceMatcher;
  lineAudio: Map<string, Promise<Buffer>>;
  assets: express.Handler;
}

/** Builds a profile's face, voice and brain. Throws (with a reason for the admin page) if it cannot start. */
function buildRuntime(name: string, show: ShowConfig): Runtime {
  let picked: { renderer: Renderer; avatarId: string };
  let genesys: ShowConfig["genesys"] | null;
  try {
    picked = pickRenderer(env, show);
    genesys = pickGenesys(env, show);
  } catch (err) {
    throw new StartError(`Profile "${name}" cannot start: ${(err as Error).message}`);
  }
  const { renderer, avatarId } = picked;
  if (show.phone.enabled && renderer !== "image") {
    throw new StartError(
      `Profile "${name}" cannot start: phone calls ("phone": {"enabled": true}) need "renderer": "image", because the kiosk shows the call on the robot scene. Remove AVA_RENDERER from .env if it is set.`,
    );
  }
  const claude = new ClaudeBrain(client, env.claudeModel, env.claudeEffort, show);
  /** With genesys.claudeBackup off, a turn the AVA doesn't answer gets no reply at all. */
  const noReply: Brain = { async *reply() {} };
  /** Claude is shared by every kiosk; a Genesys AVA keeps one chat per kiosk, so each kiosk gets its own. */
  const makeBrain = (): Brain =>
    genesys
      ? new FallbackBrain(
          new GenesysBrain({ ...genesys, origin: genesys.origin || undefined }),
          show.genesys.claudeBackup ? claude : noReply,
          show.genesys.claudeBackup ? "Claude" : "no one (Claude backup is off)",
        )
      : claude;
  const deepgramVoice = env.deepgramTtsModel || show.voice;
  const elevenLabsVoice = env.elevenLabsVoiceId || show.elevenLabsVoiceId;
  const { tts, fallbackTts, lineAudio } = voiceFor(deepgramVoice, elevenLabsVoice);
  return {
    name,
    show,
    renderer,
    avatarId,
    /** LiveAvatar's sandbox and prewarm settings only apply to the LiveAvatar face. */
    sandbox: renderer === "liveavatar" && env.liveAvatarSandbox,
    prewarm: renderer === "liveavatar" && env.liveAvatarPrewarm,
    genesys,
    phone: show.phone.enabled
      ? (() => {
          const { show: callShow, phone: settings } = phoneShow(show);
          return { show: callShow, settings, stt: new DeepgramCallStt(env.deepgramApiKey!, env.deepgramSttModel, show.language, settings.endpointingMs) };
        })()
      : null,
    makeBrain,
    classifier: new InputClassifier(client, env.classifierModel, show.about || `${show.company}: its company, products, demos and the event`),
    tts,
    fallbackTts,
    stt: show.language === "en" ? stt : new DeepgramStt(env.deepgramApiKey!, env.deepgramSttModel, show.language),
    voiceName: fallbackTts
      ? `ElevenLabs ${elevenLabsVoice} (${env.elevenLabsModel}), Deepgram ${deepgramVoice} as backup`
      : `Deepgram ${deepgramVoice} only (no ELEVENLABS_API_KEY)`,
    deepgramVoice,
    elevenLabsVoice,
    sources: new SourceMatcher(show.knowledgeFiles),
    lineAudio,
    // Logos and other images for the kiosk header live in shows/<profile>/assets/.
    assets: express.static(path.join(store.dir(name), "assets")),
  };
}

/** Says in Terminal what the profile runs on, and voices its fixed lines ahead of the first visitor. */
function announce(rt: Runtime): void {
  const { show } = rt;
  console.log(
    rt.genesys
      ? `BRAIN: Genesys AVA via ${webMessagingUrl(rt.genesys.region, rt.genesys.deploymentId)}, ${rt.genesys.claudeBackup ? "Claude answers" : "Ava stays quiet (Claude backup off)"} if it fails or takes over ${rt.genesys.replyTimeoutMs} ms.`
      : `BRAIN: Claude ${env.claudeModel}, not the Genesys AVA. shows/${rt.name}/show.json has "brain": "${show.brain}"${env.brain ? ` and .env has AVA_BRAIN=${env.brain}` : ""}; set it to "genesys" to use the AVA.`,
  );
  const face =
    rt.renderer === "image"
      ? "FACE: none, image scene with the conversation typing into its speech bubbles (no avatar service used)"
      : rt.renderer === "anam"
        ? `FACE: Anam (audio passthrough), avatar ${rt.avatarId}`
        : `FACE: LiveAvatar ${env.liveAvatarSandbox ? "SANDBOX (free, ~1 minute sessions)" : "LIVE"} mode, avatar ${rt.avatarId}${rt.prewarm ? ", kept warm between visits" : ""}`;
  console.log(`${face}, voice ${rt.voiceName}, model ${env.claudeModel}`);
  if (rt.phone) {
    console.log(
      `PHONE: Version 3 takes calls${rt.phone.settings.phoneNumber ? ` on ${rt.phone.settings.phoneNumber}` : ""}; the kiosk shows each call (no Start button, no sound). ` +
        (phoneKey || phoneAllowNoKey
          ? publicUrl
            ? `Audio Connector Base Connection URI: ${publicUrl.replace(/^http/, "ws")}/audio-connector`
            : `Audio Connector endpoint: ws://localhost:${phonePort}/audio-connector (Genesys reaches it through ngrok on port ${phonePort}; ${phoneShared ? "it shares the kiosk's port" : "only calls use that port"}).`
          : "AUDIO_CONNECTOR_API_KEY is not set in .env, so calls are refused. See docs/PHONE.md."),
    );
  }
  void warmLines(show, rt.tts, rt.lineAudio).then(async () => {
    // Voice check: the greeting was just voiced, so say plainly which voice did it.
    const greeting = await rt.lineAudio.get(show.greeting)?.catch(() => undefined);
    if (!rt.fallbackTts) {
      console.log(`VOICE CHECK: Deepgram ${rt.deepgramVoice}. Add ELEVENLABS_API_KEY to .env for the ElevenLabs voice.`);
    } else if (greeting && rt.fallbackTts.voiceOf(greeting) === "ElevenLabs") {
      console.log(`VOICE CHECK: ElevenLabs is working (voice ${rt.elevenLabsVoice}, ${env.elevenLabsModel}).`);
    } else {
      console.warn(
        `VOICE CHECK FAILED: ElevenLabs did not voice the greeting, so you will hear the Deepgram backup. Reason: ${rt.fallbackTts.lastError ?? "unknown"}`,
      );
    }
  });
}

/** Version 3: the key Genesys's Audio Connector must send, and who may call. */
const phoneKey = process.env.AUDIO_CONNECTOR_API_KEY || "";
/**
 * Calls come in on their own port, so ngrok exposes only the phone line, never the kiosk or admin page.
 * PHONE_PORT=same puts calls on the kiosk's port instead, for hosts with one public port (Render).
 */
const phoneShared = (process.env.PHONE_PORT ?? "").trim().toLowerCase() === "same" || Number(process.env.PHONE_PORT) === env.port;
const phonePort = phoneShared ? env.port : Number(process.env.PHONE_PORT || env.port + 1);
/** The public address (Render sets RENDER_EXTERNAL_URL), for telling you the Base Connection URI. */
const publicUrl = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");
const phoneAllowNoKey = (process.env.PHONE_ALLOW_NO_KEY ?? "").toLowerCase() === "true";
/** Optional: only these caller numbers reach Ava (digits only, compared on the last 10). */
const allowedCallers = (process.env.PHONE_ALLOWED_CALLERS ?? "")
  .split(",")
  .map((n) => n.replace(/\D/g, "").slice(-10))
  .filter(Boolean);

const startName = store.active(env.showName);
if (startName !== env.showName) {
  console.log(`PROFILE: ${startName}, picked on the admin page (SHOW=${env.showName} in .env is used once shows/.active is deleted).`);
}
let current = buildRuntime(startName, loadShow(showsDir, startName));
announce(current);

const app = express();
// Behind Render's (or another host's) proxy: real visitor addresses for sign-in lockouts, and HTTPS cookies.
if (process.env.RENDER || process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || 1);
app.use(express.json());
app.get("/access", gate.page);
app.post("/access", express.urlencoded({ extended: false, limit: "4kb" }), gate.login);
app.use(gate.guard);
app.get(["/admin", "/admin.html"], (_req, res) => {
  // No framing (clickjacking), no inline or outside scripts, no caching of the page.
  res.setHeader("Content-Security-Policy", "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(root, "public", "admin.html"));
});
app.use(express.static(path.join(root, "public")));
app.use("/show-assets", (req, res, next) => current.assets(req, res, next));

// Which build is running, for checking a kiosk at a show. No secrets here.
app.get(["/api/version", "/api/health"], (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, ...build, label: versionLabel(build), profile: current.name, ...(usage.enabled ? { usageToday: usage.counts() } : {}) });
});

app.get("/api/show", (_req, res) => {
  const { show, genesys, phone, renderer, avatarId, sandbox, prewarm, voiceName } = current;
  const screen = show.screen;
  res.json({
    profile: current.name,
    /** Changes when the kiosk must open a new face session (another face or avatar). */
    faceKey: `${renderer}:${avatarId}`,
    company: show.company,
    avatarName: show.avatarName,
    eventName: show.eventName,
    // With the AVA, the buttons are its own quick replies, sent once it greets.
    suggestedQuestions: genesys || phone ? [] : show.suggestedQuestions,
    screen: {
      ...screen,
      logo: screen.logo && !/^https?:\/\//.test(screen.logo) ? `/show-assets/${screen.logo}` : screen.logo,
      scene: sceneForKiosk(screen.scene, "/show-assets", defaultTvImage(show.version)),
    },
    sandbox,
    prewarm,
    renderer,
    /** Version 3: visits are phone calls, shown on the scene; the kiosk has no Start or talk button. */
    phone: phone ? { number: phone.settings.phoneNumber, showCallBox: phone.settings.showCallBox, bubblesOnlyInCall: phone.settings.bubblesOnlyInCall } : null,
    voice: voiceName,
  });
});

// The kiosk page reports its own errors here so they show up in this Terminal window.
app.post("/api/kiosk-error", (req, res) => {
  const message = typeof req.body?.message === "string" ? req.body.message.slice(0, 2000) : "(no message)";
  console.error(`KIOSK ERROR (from the browser): ${message}`);
  res.status(204).end();
});

app.post("/api/session", async (_req, res) => {
  try {
    // The image scene has no face to start: the browser plays the voice itself.
    const { renderer, avatarId } = current;
    if (renderer === "image") {
      res.json({ renderer, sessionToken: "" });
      return;
    }
    const { sessionToken } =
      renderer === "anam"
        ? await createAnamSessionToken({ apiKey: env.anamApiKey!, avatarId })
        : await createLiteSessionToken({
            apiKey: env.liveAvatarApiKey!,
            avatarId,
            sandbox: env.liveAvatarSandbox,
            quality: env.liveAvatarVideoQuality,
          });
    res.json({ renderer, sessionToken });
  } catch (err) {
    console.error(`FACE ERROR: could not get a ${current.renderer} session. ${(err as Error).message}`);
    res.status(502).json({ error: "Could not start the avatar session.", detail: (err as Error).message });
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const backstage = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const route = new URL(req.url ?? "/", "http://kiosk").pathname;
  // Version 3 calls on the kiosk's port (PHONE_PORT=same): the Audio Connector has its own key, not the kiosk code.
  if (phoneShared && (route === "/audio-connector" || route.startsWith("/audio-connector/"))) {
    acceptCall(req, socket, head);
    return;
  }
  const target = route === "/ws" ? wss : route === "/backstage-ws" ? backstage : null;
  if (target && !gate.allowed(req)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  if (!target) {
    socket.destroy();
    return;
  }
  target.handleUpgrade(req, socket, head, (ws) => target.emit("connection", ws, req));
});

// The backstage screen only listens; it never sends anything that changes the kiosk.
backstage.on("connection", (socket) => {
  const unsubscribe = insights.subscribe((insight) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(insight));
  });
  socket.on("close", unsubscribe);
});

/** Messages the kiosk page sends. Binary frames are PCM16 16 kHz mic audio. */
type ClientMessage =
  | { type: "visit_starting" }
  | { type: "visit_cancelled" }
  | { type: "start_visit"; faceMs?: number }
  | { type: "ptt_start" }
  | { type: "ptt_end" }
  | { type: "ask"; text: string }
  | { type: "staff_reset" };

/** One kiosk page and its conversation, which moves to a new profile between visits. */
interface Kiosk {
  socket: WebSocket;
  conversation: Conversation;
  runtime: Runtime;
  /** A visitor is at the kiosk: keep their profile until they leave. */
  inVisit: boolean;
}
const kiosks = new Set<Kiosk>();

function newConversation(kiosk: Kiosk, rt: Runtime): Conversation {
  return new Conversation({
    show: rt.show,
    brain: rt.makeBrain(),
    classifier: rt.classifier,
    tts: rt.tts,
    stt: rt.stt,
    log,
    send: (message) => {
      if (kiosk.socket.readyState === kiosk.socket.OPEN) kiosk.socket.send(JSON.stringify(message));
      if (message.type === "end_visit") {
        kiosk.inVisit = false;
        // After endVisit returns, so the old conversation finishes first.
        queueMicrotask(() => catchUp(kiosk));
      }
    },
    kioskId: env.kioskId,
    lineAudio: rt.lineAudio,
    insight: (insight) => insights.publish(insight),
    sources: rt.sources,
  });
}

/** Moves an idle kiosk onto the current profile. A kiosk mid-visit moves when its visit ends. */
function catchUp(kiosk: Kiosk): void {
  if (kiosk.inVisit || kiosk.runtime === current || !kiosks.has(kiosk)) return;
  kiosk.conversation.dispose();
  kiosk.runtime = current;
  kiosk.conversation = newConversation(kiosk, current);
}

/** Swaps in a new profile and tells every kiosk page to fetch its new screen text. */
function goLive(rt: Runtime): void {
  const previous = current;
  current = rt;
  console.log(
    previous.name === rt.name ? `PROFILE: "${rt.name}" was edited on the admin page; kiosks updated.` : `PROFILE: switched from "${previous.name}" to "${rt.name}".`,
  );
  announce(rt);
  for (const kiosk of kiosks) {
    catchUp(kiosk);
    if (kiosk.socket.readyState === kiosk.socket.OPEN) kiosk.socket.send(JSON.stringify({ type: "config", profile: rt.name }));
  }
}

wss.on("connection", (socket) => {
  const kiosk = { socket, runtime: current, inVisit: false } as Kiosk;
  kiosk.conversation = newConversation(kiosk, current);
  kiosks.add(kiosk);

  /** Today's limit is reached: tell the page, and end any visit without another answer. */
  const refuse = () => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: "limit", text: LIMIT_TEXT }));
    if (kiosk.inVisit) kiosk.conversation.endVisit("staff");
    else kiosk.conversation.cancelVisit();
    kiosk.inVisit = false;
  };

  socket.on("message", (data, isBinary) => {
    const conversation = kiosk.conversation;
    if (isBinary) {
      conversation.pushAudio(data as Buffer);
      return;
    }
    let message: ClientMessage;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    switch (message.type) {
      case "visit_starting":
        if (!kiosk.inVisit && !usage.startVisit()) {
          refuse();
          break;
        }
        // A new visitor always gets the latest profile.
        if (!kiosk.inVisit) catchUp(kiosk);
        kiosk.inVisit = true;
        kiosk.conversation.prepareVisit();
        break;
      case "visit_cancelled":
        conversation.cancelVisit();
        kiosk.inVisit = false;
        catchUp(kiosk);
        break;
      case "start_visit":
        if (!kiosk.inVisit && !usage.startVisit()) {
          refuse();
          break;
        }
        if (!kiosk.inVisit) catchUp(kiosk);
        kiosk.inVisit = true;
        void kiosk.conversation.greet(typeof message.faceMs === "number" ? message.faceMs : undefined);
        break;
      case "ptt_start":
        conversation.startListening();
        break;
      case "ptt_end":
        if (usage.turn()) void conversation.stopListening();
        else refuse();
        break;
      case "ask":
        if (typeof message.text !== "string") break;
        if (usage.turn()) void conversation.handleVisitor(message.text);
        else refuse();
        break;
      case "staff_reset":
        if (shownCall && shownCall.kiosks.has(kiosk)) shownCall.end();
        else conversation.endVisit("staff");
        break;
    }
  });
  socket.on("close", () => {
    shownCall?.kiosks.delete(kiosk);
    kiosks.delete(kiosk);
    kiosk.conversation.dispose();
  });
});

/**
 * Hand edits to the active profile's files (show.json, persona.md, knowledge)
 * go live too: the files are checked every couple of seconds. A file with a
 * mistake is reported here and the kiosks keep the last good settings.
 */
function profileStamp(name: string): string {
  const dir = store.dir(name);
  const files = ["show.json", "persona.md", "knowledge.md"].map((file) => path.join(dir, file));
  try {
    for (const file of fs.readdirSync(path.join(dir, "knowledge"))) files.push(path.join(dir, "knowledge", file));
  } catch {
    // no knowledge folder
  }
  return files.map((file) => `${file}:${fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0}`).join("|");
}
let seenStamp = { name: current.name, stamp: profileStamp(current.name) };
function reloadActive(): void {
  goLive(buildRuntime(current.name, loadShow(showsDir, current.name)));
  seenStamp = { name: current.name, stamp: profileStamp(current.name) };
}
setInterval(() => {
  const stamp = profileStamp(current.name);
  if (seenStamp.name !== current.name) seenStamp = { name: current.name, stamp };
  if (stamp === seenStamp.stamp) return;
  seenStamp.stamp = stamp;
  try {
    reloadActive();
  } catch (err) {
    console.warn(`PROFILE: shows/${current.name} changed but has a problem, so the kiosks keep the last good settings. ${(err as Error).message}`);
  }
}, 2000).unref();

/** .env settings that override a profile's own; shown on the admin page so a switch isn't a surprise. */
function envOverrides(): string[] {
  const names = [
    "AVA_RENDERER",
    "LIVEAVATAR_AVATAR_ID",
    "ANAM_AVATAR_ID",
    "DEEPGRAM_TTS_MODEL",
    "ELEVENLABS_VOICE_ID",
    "AVA_BRAIN",
    "GENESYS_REGION",
    "GENESYS_DEPLOYMENT_ID",
    "GENESYS_ORIGIN",
  ];
  const overrides = names.filter((name) => process.env[name]).map((name) => `${name}=${process.env[name]}`);
  if (env.liveAvatarSandbox && current.renderer === "liveavatar") overrides.push("LIVEAVATAR_SANDBOX=true (LiveAvatar faces use the sandbox avatar)");
  return overrides;
}

// ---- Version 3: phone calls through Genesys's Audio Connector ----------------

const calls = new WebSocketServer({ noServer: true, maxPayload: 65536 });
let activeCalls = 0;
/** The call on the kiosk screens now; a call that comes in while one is shown is answered but not shown. */
let shownCall: { kiosks: Set<Kiosk>; end(): void } | null = null;

/** Last four digits of the caller's number, enough to tell calls apart in the logs. */
const maskCaller = (ani?: string) => (ani ? `…${ani.replace(/\D/g, "").slice(-4)}` : "unknown");

function acceptCall(req: http.IncomingMessage, socket: import("node:stream").Duplex, head: Buffer): void {
  if (!phoneKey && !phoneAllowNoKey) {
    console.warn("PHONE: refused a call: AUDIO_CONNECTOR_API_KEY is not set in .env.");
    socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  if (phoneKey && !apiKeyMatches(req.headers["x-api-key"], phoneKey)) {
    console.warn(`PHONE: refused a connection with a missing or wrong X-API-KEY from ${req.socket.remoteAddress}.`);
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  calls.handleUpgrade(req, socket, head, (ws) => calls.emit("connection", ws, req));
}

calls.on("connection", (ws, req) => {
  const sessionHeader = req.headers["audiohook-session-id"];
  const sessionId = (Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader) ?? randomUUID();
  new AudioConnectorSession(ws, sessionId, (params, line) => {
    const rt = current;
    const caller = maskCaller(params.participant?.ani);
    if (!rt.phone) {
      console.warn(`PHONE: call from ${caller} hung up: the live profile "${rt.name}" does not take phone calls (make Version 3 live on the admin page).`);
      return null;
    }
    const digits = (params.participant?.ani ?? "").replace(/\D/g, "").slice(-10);
    if (allowedCallers.length && !allowedCallers.includes(digits)) {
      console.warn(`PHONE: call from ${caller} is not in PHONE_ALLOWED_CALLERS; hanging up.`);
      return null;
    }
    if (!usage.startVisit()) {
      console.warn(`PHONE: call from ${caller} hung up: today's visit limit (MAX_VISITS_PER_DAY) is reached.`);
      return null;
    }
    const label = `call from ${caller}`;
    const startedAt = Date.now();
    activeCalls++;

    // The first call takes the kiosk screens that show this profile; they stay with it until it ends.
    const screens = new Set<Kiosk>();
    const show = (message: object) => {
      for (const kiosk of screens) if (kiosk.socket.readyState === kiosk.socket.OPEN) kiosk.socket.send(JSON.stringify(message));
    };
    let lastLevelAt = 0;
    let level = 0;
    let call: PhoneCall | null = null;
    const display = shownCall
      ? null
      : {
          kiosks: screens,
          end: () => {
            console.log(`PHONE: staff reset the kiosk during the ${label}; Ava says goodbye and hangs up.`);
            conversation?.endVisit("staff");
          },
        };
    if (display) {
      shownCall = display;
      for (const kiosk of kiosks) {
        if (kiosk.runtime !== rt && !kiosk.inVisit) catchUp(kiosk);
        if (kiosk.runtime === rt) {
          kiosk.inVisit = true;
          screens.add(kiosk);
        }
      }
      show({ type: "call_started" });
    }
    console.log(
      `PHONE: ${label} connected (${activeCalls} on the line now)${display ? `, shown on ${screens.size} kiosk screen${screens.size === 1 ? "" : "s"}` : ", not shown: another call is on the screen"}.`,
    );

    let conversation: Conversation | null = null;
    call = new PhoneCall({
      makeConversation: (send) => {
        conversation = new Conversation({
          show: rt.phone!.show,
          brain: rt.makeBrain(),
          classifier: rt.classifier,
          tts: rt.tts,
          log,
          send: (message) => {
            send(message);
            // The kiosk animates and types Ava's lines without playing them: the caller hears her on the phone.
            if (message.type !== "end_visit" && message.type !== "suggestions") show(message);
          },
          kioskId: `phone ${caller}`,
          lineAudio: rt.lineAudio,
          insight: (insight) => insights.publish(insight),
          sources: rt.sources,
        });
        // Open the AVA's chat and voice its welcome straight away: there's no face to wait for.
        conversation.prepareVisit();
        return conversation;
      },
      stt: rt.phone.stt,
      keyterms: rt.show.keyterms,
      line,
      settings: rt.phone.settings,
      voiceLine: (text) => {
        let audio = rt.lineAudio.get(text);
        if (!audio) {
          audio = rt.tts.synthesize(text);
          audio.catch(() => rt.lineAudio.delete(text));
          rt.lineAudio.set(text, audio);
        }
        return audio;
      },
      goodbye: rt.phone.show.cannedLines.goodbye,
      label,
      onCallerSpeech: (text, isFinal) => {
        if (!isFinal) show({ type: "state", state: "listening" });
        show({ type: "caption_partial", role: "visitor", text });
      },
    });
    return {
      start: () => call!.start(),
      audio: (mulaw) => {
        call!.audio(mulaw);
        if (!display) return;
        // How loud the caller is, for the caller's side of the sound wave (about 12 updates a second).
        let sum = 0;
        for (const byte of mulaw) {
          const sample = mulawToLinear(byte) / 32768;
          sum += sample * sample;
        }
        level = Math.max(level * 0.5, Math.sqrt(sum / Math.max(1, mulaw.length)));
        const now = Date.now();
        if (now - lastLevelAt >= 80) {
          lastLevelAt = now;
          show({ type: "caller_level", level: Math.round(level * 1000) / 1000 });
          level = 0;
        }
      },
      close: () => {
        call!.close();
        activeCalls--;
        console.log(`PHONE: ${label} ended after ${Math.round((Date.now() - startedAt) / 1000)} s.`);
        if (!display) return;
        show({ type: "end_visit", reason: "idle" });
        if (shownCall === display) shownCall = null;
        for (const kiosk of screens) {
          kiosk.inVisit = false;
          catchUp(kiosk);
        }
        screens.clear();
      },
    };
  });
});

// The phone port serves nothing but the Audio Connector WebSocket (unless calls share the kiosk's port).
if (!phoneShared) {
  const phoneServer = http.createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });
  phoneServer.on("upgrade", (req, socket, head) => {
    const route = new URL(req.url ?? "/", "http://phone").pathname;
    // Genesys appends the Connector ID set in the call flow, so accept anything under /audio-connector.
    if (route === "/audio-connector" || route.startsWith("/audio-connector/")) acceptCall(req, socket, head);
    else socket.destroy();
  });
  phoneServer.on("error", (err) => console.warn(`PHONE: could not open port ${phonePort} for calls (${err.message}). Set PHONE_PORT in .env to a free port.`));
  phoneServer.listen(phonePort);
}

const adminAuth = new AdminAuth(process.env.ADMIN_PASSWORD || undefined);
app.use(
  "/api/admin",
  adminRouter(
    {
      store,
      active: () => current.name,
      activate: (name) => {
        const show = store.preview(name, {}).show;
        const rt = buildRuntime(name, show);
        store.setActive(name);
        goLive(rt);
        seenStamp = { name, stamp: profileStamp(name) };
      },
      check: (name, edit) => {
        buildRuntime(name, store.preview(name, edit).show);
      },
      reload: reloadActive,
      kioskCount: () => kiosks.size,
      overrides: envOverrides,
      summary: () => ({
        face: current.phone
          ? `Image scene showing phone calls${current.phone.settings.phoneNumber ? ` to ${current.phone.settings.phoneNumber}` : ""}`
          : current.renderer === "image"
            ? "Image scene (no face)"
            : `${current.renderer} ${current.avatarId}`,
        voice: current.voiceName,
        brain: current.genesys ? `Genesys AVA (${current.genesys.region}), Claude as backup` : `Claude ${env.claudeModel}`,
      }),
      voiceSample: async (voiceId, text) => {
        if (!env.elevenLabsApiKey) throw new Error("ELEVENLABS_API_KEY is not set, so there is no ElevenLabs voice to play.");
        const pcm = await new ElevenLabsTts(env.elevenLabsApiKey, voiceId, env.elevenLabsModel).synthesize(text, AbortSignal.timeout(15000));
        return pcmToWav(pcm);
      },
    },
    adminAuth,
  ),
);

server.listen(env.port, () => {
  if (gate.enabled) console.log("ACCESS: the kiosk and backstage pages ask for KIOSK_ACCESS_CODE.");
  if (usage.enabled) {
    const { visitsPerDay, turnsPerDay } = usage.limits;
    console.log(`USAGE: at most ${[visitsPerDay && `${visitsPerDay} visits`, turnsPerDay && `${turnsPerDay} questions`].filter(Boolean).join(" and ")} a day (${process.env.USAGE_TIME_ZONE || "UTC"}).`);
  }
  console.log(`${current.show.avatarName} kiosk for ${current.show.eventName} on http://localhost:${env.port}`);
  console.log(`Backstage screen on http://localhost:${env.port}/backstage.html`);
  console.log(
    adminAuth.offReason
      ? `Admin page off. ${adminAuth.offReason}`
      : `Admin page on http://localhost:${env.port}/admin (profile "${current.name}" active)`,
  );
});
