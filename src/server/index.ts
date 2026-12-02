import "dotenv/config";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { adminRouter, StartError } from "./admin.ts";
import { sceneForKiosk } from "./sceneAssets.ts";
import { AdminAuth } from "./adminAuth.ts";
import { ProfileStore } from "./profiles.ts";
import { ClaudeBrain, type Brain } from "./brain.ts";
import {
  loadShow,
  pickGenesys,
  pickGenesysVoice,
  pickRenderer,
  readEnv,
  type GenesysVoiceSettings,
  type Renderer,
  type ShowConfig,
} from "./config.ts";
import { CallConversation } from "./callConversation.ts";
import { GenesysVoiceAuth, isLoopback, type VoiceClient } from "./genesysVoice.ts";
import { Conversation, warmLines } from "./conversation.ts";
import { FallbackBrain, GenesysBrain, webMessagingUrl } from "./genesys.ts";
import { InputClassifier } from "./guardrails.ts";
import { InsightHub } from "./insights.ts";
import { createAnamSessionToken } from "./anam.ts";
import { createLiteSessionToken } from "./liveavatar.ts";
import { SourceMatcher } from "./sources.ts";
import { TranscriptLog } from "./transcriptLog.ts";
import { readBuildInfo, versionLabel } from "./version.ts";
import { DeepgramLiveStt, DeepgramStt, DeepgramTts, ElevenLabsTts, elevenLabsPlanCheck, FallbackTts, type Stt, type Tts } from "./voice.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const env = readEnv();
const build = readBuildInfo(root);
console.log(`Ava ${versionLabel(build)}`);
const showsDir = path.join(root, "shows");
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
  /** Version 3: the kiosk calls the AVA by voice instead of chatting with it. */
  voiceCall: GenesysVoiceSettings | null;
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
  let voiceCall: GenesysVoiceSettings | null;
  try {
    picked = pickRenderer(env, show);
    genesys = pickGenesys(env, show);
    voiceCall = pickGenesysVoice(env, show);
  } catch (err) {
    throw new StartError(`Profile "${name}" cannot start: ${(err as Error).message}`);
  }
  const { renderer, avatarId } = picked;
  const claude = new ClaudeBrain(client, env.claudeModel, env.claudeEffort, show);
  /** Claude is shared by every kiosk; a Genesys AVA keeps one chat per kiosk, so each kiosk gets its own. */
  const makeBrain = (): Brain =>
    genesys
      ? new FallbackBrain(new GenesysBrain({ ...genesys, origin: genesys.origin || undefined }), claude, "Claude")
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
    voiceCall,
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
  if (rt.voiceCall) {
    const call = rt.voiceCall;
    console.log(`BRAIN: Genesys AVA by VOICE CALL to ${call.phoneNumber || "(no number yet)"} in ${call.region || "(no region yet)"}; the AVA speaks in its own Genesys voice.`);
    if (call.missing.length) console.warn(`CALL SETUP: still needed before a call can start: ${call.missing.join("; ")}.`);
    else {
      const who = voiceAuth.signedInAs(voiceClient(call));
      console.log(
        who
          ? `CALL SETUP: signed in to Genesys as ${who}.`
          : `CALL SETUP: sign the kiosk's Genesys user in at http://localhost:${env.port}/genesys-voice/login (on this computer, or from the admin page).`,
      );
    }
    console.log("FACE: none, robot scene; the mouth and wave follow the call audio, and both sides' words type into the bubbles (Deepgram).");
    return;
  }
  console.log(
    rt.genesys
      ? `BRAIN: Genesys AVA via ${webMessagingUrl(rt.genesys.region, rt.genesys.deploymentId)}, Claude answers if it fails or takes over ${rt.genesys.replyTimeoutMs} ms.`
      : `BRAIN: Claude ${env.claudeModel}, not the Genesys AVA. shows/${rt.name}/show.json has "brain": "${show.brain}"${env.brain ? ` and .env has AVA_BRAIN=${env.brain}` : ""}; set it to "genesys" to use the AVA.`,
  );
  const face =
    rt.renderer === "image"
      ? "FACE: none, image scene with the conversation typing into its speech bubbles (no avatar service used)"
      : rt.renderer === "anam"
        ? `FACE: Anam (audio passthrough), avatar ${rt.avatarId}`
        : `FACE: LiveAvatar ${env.liveAvatarSandbox ? "SANDBOX (free, ~1 minute sessions)" : "LIVE"} mode, avatar ${rt.avatarId}${rt.prewarm ? ", kept warm between visits" : ""}`;
  console.log(`${face}, voice ${rt.voiceName}, model ${env.claudeModel}`);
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

const startName = store.active(env.showName);
if (startName !== env.showName) {
  console.log(`PROFILE: ${startName}, picked on the admin page (SHOW=${env.showName} in .env is used once shows/.active is deleted).`);
}
const voiceAuth = new GenesysVoiceAuth();
function voiceClient(call: GenesysVoiceSettings): VoiceClient {
  return {
    region: call.region,
    clientId: call.clientId,
    clientSecret: env.genesysVoiceClientSecret ?? "",
    redirectUri: env.genesysVoiceRedirectUri || `http://localhost:${env.port}/genesys-voice/callback`,
  };
}
const liveStt = new DeepgramLiveStt(env.deepgramApiKey, env.deepgramSttModel, "en");

let current = buildRuntime(startName, loadShow(showsDir, startName));
announce(current);

const app = express();
app.use(express.json());
app.get(["/admin", "/admin.html"], (_req, res) => {
  // No framing (clickjacking), no inline or outside scripts, no caching of the page.
  res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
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
  res.json({ ok: true, ...build, label: versionLabel(build), profile: current.name });
});

app.get("/api/show", (_req, res) => {
  const { show, genesys, voiceCall, renderer, avatarId, sandbox, prewarm, voiceName } = current;
  const screen = show.screen;
  res.json({
    profile: current.name,
    /** Changes when the kiosk must open a new face session (another face or avatar). */
    faceKey: `${renderer}:${avatarId}`,
    company: show.company,
    avatarName: show.avatarName,
    eventName: show.eventName,
    // With the AVA, the buttons are its own quick replies, sent once it greets.
    // On a voice call nothing can be tapped into the call, so there are no buttons.
    suggestedQuestions: genesys || voiceCall ? [] : show.suggestedQuestions,
    screen: {
      ...screen,
      logo: screen.logo && !/^https?:\/\//.test(screen.logo) ? `/show-assets/${screen.logo}` : screen.logo,
      scene: sceneForKiosk(screen.scene, "/show-assets"),
    },
    sandbox,
    prewarm,
    renderer,
    /** Version 3: the visit is a voice call to the Genesys AVA. */
    call: voiceCall ? "genesys" : undefined,
    voice: voiceCall ? "Genesys AVA's own voice (on the call)" : voiceName,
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
    const { renderer, avatarId, voiceCall } = current;
    if (voiceCall) {
      if (voiceCall.missing.length) {
        console.error(`CALL ERROR: Version 3 can't place a call yet. Still needed: ${voiceCall.missing.join("; ")}.`);
        res.status(409).json({ error: "The Genesys call is not set up yet.", detail: voiceCall.missing.join("; ") });
        return;
      }
      const token = await voiceAuth.accessToken(voiceClient(voiceCall));
      if (!token) {
        const url = `http://localhost:${env.port}/genesys-voice/login`;
        console.error(`CALL ERROR: no Genesys user is signed in for the call. Sign in at ${url} (on this computer, or via the admin page).`);
        res.status(409).json({ error: "No Genesys user is signed in for the call.", detail: `Sign in at ${url}` });
        return;
      }
      res.json({
        renderer,
        sessionToken: "",
        call: { kind: "genesys", accessToken: token.token, region: voiceCall.region, phoneNumber: voiceCall.phoneNumber },
      });
      return;
    }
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
  const target = route === "/ws" ? wss : route === "/backstage-ws" ? backstage : null;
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
        if (!kiosk.inVisit) catchUp(kiosk);
        kiosk.inVisit = true;
        void kiosk.conversation.greet(typeof message.faceMs === "number" ? message.faceMs : undefined);
        break;
      case "ptt_start":
        conversation.startListening();
        break;
      case "ptt_end":
        void conversation.stopListening();
        break;
      case "ask":
        if (typeof message.text === "string") void conversation.handleVisitor(message.text);
        break;
      case "staff_reset":
        conversation.endVisit("staff");
        break;
    }
  });
  socket.on("close", () => {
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
        face: current.renderer === "image" ? "Image scene (no face)" : `${current.renderer} ${current.avatarId}`,
        voice: current.voiceName,
        brain: current.genesys ? `Genesys AVA (${current.genesys.region}), Claude as backup` : `Claude ${env.claudeModel}`,
      }),
    },
    adminAuth,
  ),
);

server.listen(env.port, () => {
  console.log(`${current.show.avatarName} kiosk for ${current.show.eventName} on http://localhost:${env.port}`);
  console.log(`Backstage screen on http://localhost:${env.port}/backstage.html`);
  console.log(
    adminAuth.offReason
      ? `Admin page off. ${adminAuth.offReason}`
      : `Admin page on http://localhost:${env.port}/admin (profile "${current.name}" active)`,
  );
});
