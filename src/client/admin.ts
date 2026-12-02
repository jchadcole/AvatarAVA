/**
 * The admin page: pick which Ava profile the kiosks run and edit its screen
 * text, face, voice, brain, spoken lines, persona and knowledge. Saving the
 * active profile, or making another one active, updates every kiosk at once.
 */

import { layersPane } from "./adminLayers.ts";

type Json = Record<string, unknown>;

interface KnowledgeFile {
  name: string;
  text: string;
}

interface Profile {
  name: string;
  active: boolean;
  show: Json;
  effective: Json | null;
  persona: string;
  knowledge: KnowledgeFile[];
}

interface State {
  active: string;
  profiles: ProfileSummary[];
  kiosks: number;
  overrides: string[];
  running: Record<string, string>;
}

interface ProfileSummary {
  name: string;
  avatarName: string;
  eventName: string;
  company: string;
  version: number | null;
  versionName: string;
}

interface Revision {
  rev: number;
  savedAt: string;
  action: "start" | "save" | "rollback" | "created";
  note: string;
  changes: string[];
}

type Kind = "text" | "textarea" | "lines" | "color" | "number" | "select" | "onoff" | "voice";

interface Field {
  path: string;
  label: string;
  kind: Kind;
  help?: string;
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
}

/**
 * ElevenLabs voices offered by name on the Ava tab. The premade ones come with
 * every ElevenLabs account; on a paid plan their audio may be used commercially.
 * Any other voice in the account's library can still be typed in as an ID.
 */
const ELEVENLABS_VOICES: { group: string; id: string; name: string }[] = [
  { group: "Female", id: "Qm3vYqvY6yNUsbo2dIyn", name: "Ava: clear, warm educator (American)" },
  { group: "Female", id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah: mature, reassuring (American)" },
  { group: "Female", id: "XrExE9yKIg1WjnnlVkGX", name: "Matilda: knowledgeable, professional (American)" },
  { group: "Female", id: "hpp4J3VqNfWAUOO0d1Us", name: "Bella: professional, bright, warm (American)" },
  { group: "Female", id: "Xb7hH8MSUJpSbSDYk0k2", name: "Alice: clear, engaging (British)" },
  { group: "Male", id: "cjVigY5qzO86Huf0OWal", name: "Eric: smooth, trustworthy (American)" },
  { group: "Male", id: "iP95p4xoKVk53GoZ742B", name: "Chris: charming, down to earth (American)" },
  { group: "Male", id: "nPczCjzI2devNBz1zQrb", name: "Brian: deep, resonant, comforting (American)" },
  { group: "Male", id: "bIHbv24MWmeRgasZH58o", name: "Will: relaxed, optimistic, young (American)" },
  { group: "Male", id: "CwhRBWXzGAHq8TQ4Fs17", name: "Roger: laid back, casual (American)" },
  { group: "Male", id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel: steady broadcaster (British)" },
  { group: "Male", id: "JBFqnCBsd6RMkjVDRZzb", name: "George: warm storyteller (British)" },
];
const OTHER_VOICE = "__other__";

const PLACEHOLDERS = "{{avatarName}}, {{company}} and {{eventName}} are filled in from the Ava tab.";

/** The form's tabs. Paths are into show.json; anything not here is on the show.json tab. */
const TABS: { id: string; label: string; intro?: string; fields?: Field[] }[] = [
  {
    id: "text",
    label: "Screen text",
    intro: PLACEHOLDERS,
    fields: [
      { path: "screen.headline", label: "Headline", kind: "text" },
      { path: "screen.accentText", label: "Accent words in the headline", kind: "text", help: "Drawn in the accent color. Leave empty for none." },
      { path: "screen.subtitle", label: "Subtitle", kind: "text", help: "Under the headline. Leave empty to hide it." },
      { path: "screen.logoText", label: "Logo text", kind: "text", help: "Shown when there is no logo picture." },
      { path: "screen.startPrompt", label: "Start screen line", kind: "text", help: "Above the Start button. Leave empty to hide it." },
      { path: "screen.startButton", label: "Start button", kind: "text" },
      { path: "screen.avaName", label: "Ava's name in the transcript", kind: "text" },
      { path: "screen.visitorName", label: "Visitor's name in the transcript", kind: "text" },
      {
        path: "suggestedQuestions",
        label: "Tap-to-ask buttons",
        kind: "lines",
        help: "One per line. Not shown when the Genesys AVA is the brain: it sends its own quick replies.",
      },
      { path: "screen.scene.avaTitle", label: "Image scene: Ava's bubble heading", kind: "text", help: "{{avaName}} is Ava's transcript name." },
      { path: "screen.scene.callerTitle", label: "Image scene: caller's bubble heading", kind: "text" },
      { path: "screen.scene.idleText", label: "Image scene: Ava's bubble before a visit", kind: "text" },
    ],
  },
  {
    id: "look",
    label: "Look",
    fields: [
      { path: "screen.accentColor", label: "Accent color", kind: "color" },
      { path: "screen.waveColor", label: "Sound wave color", kind: "color" },
      { path: "screen.backgroundColor", label: "Background color", kind: "color" },
      { path: "screen.logo", label: "Logo picture", kind: "text", help: "A file in this profile's assets folder (e.g. logo.svg) or an https link." },
      { path: "screen.videoFit", label: "Avatar video fit", kind: "select", options: ["cover", "contain"] },
      { path: "screen.avatarShare", label: "Avatar's share of the screen", kind: "number", min: 0.3, max: 0.8, step: 0.05 },
      {
        path: "screen.scene.preset",
        label: "Image scene",
        kind: "select",
        options: ["robot", "irs-example"],
        help: "robot is the original scene. irs-example is the example IRS scene, with its bubbles and wave already placed. Switch back here any time.",
      },
      {
        path: "screen.scene.wave.style",
        label: "Image scene: sound wave",
        kind: "select",
        options: ["bars", "line", "speakers"],
        help: "bars: one glowing wave mid-scene. line: a call line between AVA and the caller that ripples toward the listener. speakers: a small wave in each bubble's heading for whoever is talking.",
      },
      { path: "screen.scene.image", label: "Image scene picture file", kind: "text", help: "Leave as is to use the scene above, or a file in assets/ to use your own picture." },
      { path: "screen.scene.avaColor", label: "Image scene: Ava's text color", kind: "color" },
      { path: "screen.scene.callerColor", label: "Image scene: caller's text color", kind: "color" },
    ],
  },
  { id: "layers", label: "Scene layers" },
  {
    id: "ava",
    label: "Ava",
    intro: "Who Ava is, her face, voice and brain. Changes reach a kiosk when its current visitor leaves.",
    fields: [
      { path: "version", label: "Version number", kind: "number", min: 1, step: 1, help: "Which demo version this profile is, e.g. 1 for the human avatar." },
      { path: "versionName", label: "Version name", kind: "text", help: "A short name for the version, e.g. Human avatar or Robot scene." },
      { path: "avatarName", label: "Ava's name", kind: "text" },
      { path: "company", label: "Company", kind: "text" },
      { path: "eventName", label: "Event", kind: "text" },
      { path: "greeting", label: "Greeting", kind: "textarea", help: "What Ava says when a visit starts (the Genesys AVA uses its own welcome)." },
      { path: "about", label: "What the booth is about", kind: "textarea", help: "Tells the safety check which questions are on topic." },
      { path: "renderer", label: "Face", kind: "select", options: ["liveavatar", "anam", "image"] },
      { path: "avatarId", label: "LiveAvatar avatar ID", kind: "text" },
      { path: "anamAvatarId", label: "Anam avatar ID", kind: "text" },
      {
        path: "elevenLabsVoiceId",
        label: "ElevenLabs voice",
        kind: "voice",
        help: "Pick a female or male voice, or Other to paste any voice ID from your ElevenLabs library. Play speaks a sample before you save.",
      },
      {
        path: "voice",
        label: "Deepgram voice (backup)",
        kind: "text",
        help: "Spoken only if ElevenLabs fails. Match the voice above: aura-2-orpheus-en or aura-2-arcas-en are male, aura-2-thalia-en or aura-2-asteria-en are female.",
      },
      { path: "language", label: "Language", kind: "text" },
      { path: "brain", label: "Brain", kind: "select", options: ["claude", "genesys"] },
      { path: "genesys.region", label: "Genesys region", kind: "text" },
      { path: "genesys.deploymentId", label: "Genesys deployment ID", kind: "text" },
      { path: "genesys.origin", label: "Genesys origin", kind: "text" },
      {
        path: "genesys.claudeBackup",
        label: "Claude answers if the AVA doesn't",
        kind: "onoff",
        help: "On: Claude steps in when the Genesys AVA fails, is slow or sends nothing. Off: Ava stays quiet for that turn, so callers only ever hear the AVA's own answers.",
      },
      {
        path: "phone.enabled",
        label: "Phone calls (Version 3)",
        kind: "onoff",
        help: "On: visitors phone Ava from their own mobile and the kiosk shows the call on the robot scene (needs Face: image). The kiosk has no Start or talk button.",
      },
      { path: "phone.phoneNumber", label: "Number visitors call", kind: "text", help: "Shown on the start screen wherever the text says {{phoneNumber}}." },
      { path: "phone.greeting", label: "Phone greeting", kind: "textarea", help: "What Ava says when she answers with Claude as the brain (the Genesys AVA uses its own welcome)." },
      { path: "phone.idleResetSeconds", label: "Hang up after silence (seconds)", kind: "number", min: 10, step: 1 },
      { path: "phone.maxCallMinutes", label: "Longest call (minutes)", kind: "number", min: 1, step: 1 },
    ],
  },
  {
    id: "lines",
    label: "Spoken lines",
    intro: "Fixed lines Ava says when the guardrails step in or something goes wrong.",
    fields: [
      { path: "cannedLines.didNotCatch", label: "Didn't catch that", kind: "textarea" },
      { path: "cannedLines.suggest", label: "Suggest the buttons", kind: "textarea" },
      { path: "cannedLines.deflectAbuse", label: "Rude visitor", kind: "textarea" },
      { path: "cannedLines.endSession", label: "Ending after repeated abuse", kind: "textarea" },
      { path: "cannedLines.deflectInjection", label: "Attempt to break her rules", kind: "textarea" },
      { path: "cannedLines.safeFallback", label: "Hand off to a teammate", kind: "textarea" },
      { path: "cannedLines.error", label: "Error", kind: "textarea" },
      { path: "cannedLines.goodbye", label: "Goodbye", kind: "textarea" },
    ],
  },
  { id: "persona", label: "Persona" },
  { id: "knowledge", label: "Knowledge" },
  { id: "json", label: "show.json" },
  { id: "history", label: "Change log" },
];

/** "Version 1 · Human avatar", or the profile name for a profile with no version yet. */
function versionTitle(p: { name: string; version?: unknown; versionName?: unknown }): string {
  if (typeof p.version !== "number") return p.name;
  return [`Version ${p.version}`, typeof p.versionName === "string" ? p.versionName : ""].filter(Boolean).join(" · ");
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Sent back on every change; the session itself is an HttpOnly cookie the page never sees. */
let csrfToken = "";
let state: State | null = null;
/** The profile as loaded, and the working copy being edited. */
let loaded: Profile | null = null;
let draft: { show: Json; persona: string; knowledge: KnowledgeFile[] } | null = null;
let currentTab = "text";
let currentFile = "";

// ---- Server calls -------------------------------------------------------

class AuthError extends Error {}

async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/admin${url}`, {
    method,
    headers: {
      ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401 && !url.startsWith("/login")) {
    csrfToken = "";
    showLogin(data.error);
    throw new AuthError(data.error ?? "Sign in again.");
  }
  if (!res.ok) throw new Error(data.error ?? `${method} ${url} answered ${res.status}`);
  return data as T;
}

// ---- Sign in ------------------------------------------------------------

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const field = $<HTMLInputElement>("password");
  $("login-error").textContent = "";
  try {
    ({ csrfToken } = await api<{ csrfToken: string }>("POST", "/login", { password: field.value }));
    field.value = "";
    await start();
  } catch (err) {
    $("login-error").textContent = (err as Error).message;
  }
});

$("sign-out").addEventListener("click", async () => {
  if (dirty() && !confirm("Discard your unsaved changes?")) return;
  await api("POST", "/logout").catch(() => {});
  csrfToken = "";
  showLogin();
});

function showLogin(reason?: string): void {
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = reason ?? "";
  $<HTMLInputElement>("password").focus();
}

async function start(): Promise<void> {
  await loadState();
  $("login").hidden = true;
  $("app").hidden = false;
  await openProfile(state!.active);
}

// ---- Profiles -----------------------------------------------------------

async function loadState(): Promise<void> {
  state = await api<State>("GET", "/state");
  const { active, kiosks, running, overrides } = state;
  $("live").textContent = `Live: ${active} on ${kiosks} kiosk${kiosks === 1 ? "" : "s"} · ${running.face} · ${running.brain}`;
  const banner = $("overrides");
  banner.hidden = !overrides.length;
  banner.textContent = overrides.length
    ? `These .env settings win over every profile's own: ${overrides.join(", ")}. Remove them from .env and restart for profiles to control them.`
    : "";
  $("profiles").replaceChildren(
    ...state.profiles.map((p) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.className = "profile";
      button.setAttribute("aria-current", String(p.name === loaded?.name));
      const name = document.createElement("strong");
      name.textContent = versionTitle(p);
      const detail = document.createElement("span");
      detail.textContent = [p.version !== null ? p.name : "", p.avatarName, p.eventName].filter(Boolean).join(" · ");
      button.append(name, detail);
      if (p.name === active) {
        const badge = document.createElement("em");
        badge.className = "badge";
        badge.textContent = "Live";
        button.append(badge);
      }
      button.addEventListener("click", () => void switchTo(p.name));
      li.append(button);
      return li;
    }),
  );
  $("new-from").replaceChildren(
    ...state.profiles.map((p) => {
      const option = document.createElement("option");
      option.value = p.name;
      option.textContent = versionTitle(p);
      option.selected = p.name === (loaded?.name ?? active);
      return option;
    }),
  );
}

async function switchTo(name: string): Promise<void> {
  if (dirty() && !confirm("Discard your unsaved changes?")) return;
  await openProfile(name);
}

async function openProfile(name: string): Promise<void> {
  loaded = await api<Profile>("GET", `/profiles/${encodeURIComponent(name)}`);
  draft = structuredClone({ show: loaded.show, persona: loaded.persona, knowledge: loaded.knowledge });
  currentFile = loaded.knowledge[0]?.name ?? "";
  setStatus("");
  render();
  await loadState();
}

$("new-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("new-error").textContent = "";
  const name = $<HTMLInputElement>("new-name").value.trim();
  try {
    if (dirty() && !confirm("Discard your unsaved changes?")) return;
    await api("POST", "/profiles", { name, from: $<HTMLSelectElement>("new-from").value });
    $<HTMLInputElement>("new-name").value = "";
    $<HTMLDetailsElement>("new-profile").open = false;
    await openProfile(name);
    setStatus(`Created "${name}". Edit it, save, then make it active.`, "ok");
  } catch (err) {
    $("new-error").textContent = (err as Error).message;
  }
});

$("activate").addEventListener("click", async () => {
  if (!loaded) return;
  if (dirty()) {
    setStatus("Save or discard your changes first.", "error");
    return;
  }
  const button = $<HTMLButtonElement>("activate");
  button.disabled = true;
  setStatus(`Switching the kiosks to "${loaded.name}"…`);
  try {
    await api("POST", "/active", { name: loaded.name });
    await openProfile(loaded.name);
    setStatus(`"${loaded.name}" is live. Idle kiosks changed now; a kiosk with a visitor changes when they leave.`, "ok");
  } catch (err) {
    setStatus((err as Error).message, "error");
  } finally {
    button.disabled = false;
  }
});

// ---- Saving -------------------------------------------------------------

function dirty(): boolean {
  if (!loaded || !draft) return false;
  return (
    JSON.stringify(draft.show) !== JSON.stringify(loaded.show) ||
    draft.persona !== loaded.persona ||
    JSON.stringify(draft.knowledge) !== JSON.stringify(loaded.knowledge)
  );
}

function setStatus(text: string, tone: "ok" | "error" | "" = ""): void {
  const el = $("save-status");
  el.textContent = text;
  el.dataset.tone = tone;
}

function updateSaveBar(): void {
  const changed = dirty();
  $<HTMLButtonElement>("save").disabled = !changed;
  $<HTMLButtonElement>("revert").disabled = !changed;
  $("save").textContent = loaded?.active ? "Save and go live" : "Save";
  document.body.classList.toggle("dirty", changed);
  if (changed && !$("save-status").dataset.tone) setStatus("Unsaved changes");
  if (!changed && $("save-status").textContent === "Unsaved changes") setStatus("");
}

$("revert").addEventListener("click", () => {
  if (!loaded) return;
  draft = structuredClone({ show: loaded.show, persona: loaded.persona, knowledge: loaded.knowledge });
  setStatus("");
  render();
});

$("save").addEventListener("click", async () => {
  if (!loaded || !draft) return;
  if (currentTab === "json" && !applyJsonPane()) return;
  const changedFiles = draft.knowledge.filter((file) => {
    const before = loaded!.knowledge.find((k) => k.name === file.name);
    return !before || before.text !== file.text;
  });
  const button = $<HTMLButtonElement>("save");
  button.disabled = true;
  setStatus("Saving…");
  try {
    const note = $<HTMLInputElement>("save-note");
    const result = await api<{ live: boolean }>("PUT", `/profiles/${encodeURIComponent(loaded.name)}`, {
      show: draft.show,
      persona: draft.persona,
      knowledge: changedFiles,
      note: note.value,
    });
    note.value = "";
    const tab = currentTab;
    await openProfile(loaded.name);
    currentTab = tab;
    render();
    setStatus(
      result.live
        ? "Saved and live. Screen text changed on the kiosks now; face, voice and brain changes start with the next visitor."
        : "Saved. Make this profile active to put it on the kiosks.",
      "ok",
    );
  } catch (err) {
    if (err instanceof AuthError) return;
    setStatus((err as Error).message, "error");
    button.disabled = false;
  }
});

window.addEventListener("beforeunload", (e) => {
  if (dirty()) e.preventDefault();
});

// ---- The form -----------------------------------------------------------

function get(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (value && typeof value === "object" ? (value as Json)[key] : undefined), obj);
}

function set(obj: Json, path: string, value: unknown): void {
  const keys = path.split(".");
  let target = obj;
  for (const key of keys.slice(0, -1)) {
    if (!target[key] || typeof target[key] !== "object") target[key] = {};
    target = target[key] as Json;
  }
  target[keys[keys.length - 1]] = value;
}

function render(): void {
  if (!loaded || !draft) return;
  $("profile-name").textContent = versionTitle({ name: loaded.name, ...(loaded.show as Json) });
  $("profile-note").textContent = `Profile "${loaded.name}". ${
    loaded.active ? "Live on the kiosks. Saving updates them right away." : "Not live. Save your edits, then make it active."
  }`;
  $("activate").hidden = loaded.active;
  $("tabs").replaceChildren(
    ...TABS.map((tab) => {
      const button = document.createElement("button");
      button.role = "tab";
      button.textContent = tab.label;
      button.setAttribute("aria-selected", String(tab.id === currentTab));
      button.addEventListener("click", () => {
        if (currentTab === "json" && !applyJsonPane()) return;
        currentTab = tab.id;
        render();
      });
      return button;
    }),
  );
  const tab = TABS.find((t) => t.id === currentTab)!;
  jsonArea = null;
  const pane = document.createElement("div");
  pane.className = "pane";
  if (tab.intro) {
    const intro = document.createElement("p");
    intro.className = "muted intro";
    intro.textContent = tab.intro;
    pane.append(intro);
  }
  if (tab.fields) pane.append(...tab.fields.map(fieldRow));
  else if (tab.id === "persona") pane.append(personaPane());
  else if (tab.id === "knowledge") pane.append(knowledgePane());
  else if (tab.id === "json") pane.append(jsonPane());
  else if (tab.id === "history") pane.append(historyPane());
  else if (tab.id === "layers") pane.append(sceneLayersPane());
  $("panes").replaceChildren(pane);
  updateSaveBar();
}

/** A named list of ElevenLabs voices, a box for any other voice ID, and a button that plays a sample. */
function voicePicker(field: Field, id: string, value: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "voice-wrap";
  const select = document.createElement("select");
  select.id = id;
  for (const group of ["Female", "Male"]) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = group;
    for (const voice of ELEVENLABS_VOICES.filter((v) => v.group === group)) optgroup.append(new Option(voice.name, voice.id));
    select.append(optgroup);
  }
  select.append(new Option("Other (paste a voice ID)", OTHER_VOICE));
  const known = ELEVENLABS_VOICES.some((v) => v.id === value);
  select.value = known ? value : OTHER_VOICE;

  const custom = document.createElement("input");
  custom.type = "text";
  custom.placeholder = "ElevenLabs voice ID";
  custom.setAttribute("aria-label", `${field.label} ID`);
  custom.value = known ? "" : value;
  custom.hidden = known;

  const play = document.createElement("button");
  play.type = "button";
  play.textContent = "Play";
  const status = document.createElement("span");
  status.className = "voice-status";

  const current = () => (select.value === OTHER_VOICE ? custom.value.trim() : select.value);
  const update = () => {
    custom.hidden = select.value !== OTHER_VOICE;
    set(draft!.show, field.path, current());
    updateSaveBar();
  };
  select.addEventListener("change", () => {
    update();
    if (select.value === OTHER_VOICE) custom.focus();
  });
  custom.addEventListener("input", update);

  let audio: HTMLAudioElement | null = null;
  play.addEventListener("click", async () => {
    const voiceId = current();
    if (!voiceId) return;
    audio?.pause();
    play.disabled = true;
    status.textContent = "Loading…";
    try {
      const name = String(get(draft!.show, "avatarName") ?? get(loaded!.effective, "avatarName") ?? "Ava");
      const res = await fetch("/api/admin/voice-sample", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}) },
        body: JSON.stringify({ voiceId, text: `Hi! I'm ${name}. Thanks for stopping by. What can I help you with today?` }),
        credentials: "same-origin",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || `Sample failed (${res.status})`);
      }
      audio = new Audio(URL.createObjectURL(await res.blob()));
      await audio.play();
      status.textContent = "";
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      play.disabled = false;
    }
  });

  wrap.append(select, custom, play, status);
  return wrap;
}

function fieldRow(field: Field): HTMLElement {
  const row = document.createElement("div");
  row.className = `field ${field.kind}`;
  const id = `f-${field.path.replaceAll(".", "-")}`;
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = field.label;
  row.append(label);

  const own = get(draft!.show, field.path);
  const value = own ?? get(loaded!.effective, field.path) ?? "";
  let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (field.kind === "voice") {
    row.append(voicePicker(field, id, String(value)));
    if (field.help) {
      const help = document.createElement("p");
      help.className = "help";
      help.textContent = field.help;
      row.append(help);
    }
    return row;
  }
  if (field.kind === "textarea" || field.kind === "lines") {
    input = document.createElement("textarea");
    input.rows = field.kind === "lines" ? 5 : 3;
    input.value = Array.isArray(value) ? value.join("\n") : String(value);
  } else if (field.kind === "select") {
    input = document.createElement("select");
    for (const option of field.options ?? []) input.append(new Option(option, option, false, option === value));
  } else if (field.kind === "onoff") {
    input = document.createElement("select");
    input.append(new Option("Off", "off", false, value !== true), new Option("On", "on", false, value === true));
  } else {
    input = document.createElement("input");
    input.type = field.kind === "number" ? "number" : "text";
    if (field.min !== undefined) input.min = String(field.min);
    if (field.max !== undefined) input.max = String(field.max);
    if (field.step !== undefined) input.step = String(field.step);
    input.value = String(value);
  }
  input.id = id;
  const update = () => {
    const raw = input.value;
    const next =
      field.kind === "lines"
        ? raw.split("\n").map((line) => line.trim()).filter(Boolean)
        : field.kind === "number"
          ? Number(raw)
          : field.kind === "onoff"
            ? raw === "on"
            : raw;
    set(draft!.show, field.path, next);
    if (swatch) swatch.value = /^#[0-9a-f]{6}$/i.test(raw) ? raw : swatch.value;
    updateSaveBar();
  };
  input.addEventListener("input", update);
  input.addEventListener("change", update);

  let swatch: HTMLInputElement | null = null;
  if (field.kind === "color") {
    const wrap = document.createElement("div");
    wrap.className = "color-wrap";
    swatch = document.createElement("input");
    swatch.type = "color";
    swatch.setAttribute("aria-label", `${field.label} picker`);
    swatch.value = /^#[0-9a-f]{6}$/i.test(String(value)) ? String(value) : "#000000";
    swatch.addEventListener("input", () => {
      input.value = swatch!.value;
      update();
    });
    wrap.append(swatch, input);
    row.append(wrap);
  } else row.append(input);

  if (field.help) {
    const help = document.createElement("p");
    help.className = "help";
    help.textContent = field.help;
    row.append(help);
  }
  return row;
}

function sceneLayersPane(): HTMLElement {
  const name = loaded!.name;
  return layersPane({
    profile: () => name,
    show: () => draft!.show,
    effective: (path) => get(loaded!.effective, path),
    set: (path, value) => set(draft!.show, path, value),
    changed: updateSaveBar,
    api,
    upload: async (file: Blob) => {
      const res = await fetch(`/api/admin/profiles/${encodeURIComponent(name)}/assets`, {
        method: "POST",
        headers: { "X-CSRF-Token": csrfToken, "Content-Type": file.type || "application/octet-stream" },
        body: file,
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
      if (res.status === 401) {
        csrfToken = "";
        showLogin(data.error);
        throw new AuthError(data.error ?? "Sign in again.");
      }
      if (!res.ok || !data.path) throw new Error(data.error ?? `Upload answered ${res.status}`);
      return data.path;
    },
  });
}

function personaPane(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const help = document.createElement("p");
  help.className = "muted intro";
  help.textContent = `Ava's instructions (persona.md). ${PLACEHOLDERS} {{competitors}} lists the show's competitors. The guardrails run the same whatever this says.`;
  const area = document.createElement("textarea");
  area.className = "big";
  area.setAttribute("aria-label", "Persona");
  area.value = draft!.persona;
  area.addEventListener("input", () => {
    draft!.persona = area.value;
    updateSaveBar();
  });
  wrap.append(help, area);
  return wrap;
}

function knowledgePane(): HTMLElement {
  const wrap = document.createElement("div");
  const help = document.createElement("p");
  help.className = "muted intro";
  help.textContent = "What Ava may answer from. Each file is booth knowledge; the backstage screen shows which file an answer came from.";

  const bar = document.createElement("div");
  bar.className = "file-bar";
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Knowledge file");
  for (const file of draft!.knowledge) select.append(new Option(file.name, file.name, false, file.name === currentFile));
  select.addEventListener("change", () => {
    currentFile = select.value;
    render();
  });
  const newName = document.createElement("input");
  newName.placeholder = "new-file.md";
  newName.setAttribute("aria-label", "New knowledge file name");
  const add = document.createElement("button");
  add.textContent = "Add file";
  add.addEventListener("click", () => {
    let name = newName.value.trim();
    if (!name) return;
    if (!/\.(md|txt)$/i.test(name)) name += ".md";
    if (!name.startsWith("knowledge/") && name !== "knowledge.md") name = `knowledge/${name}`;
    if (!draft!.knowledge.some((f) => f.name === name)) draft!.knowledge.push({ name, text: "" });
    currentFile = name;
    render();
  });
  bar.append(select, newName, add);

  const area = document.createElement("textarea");
  area.className = "big";
  area.setAttribute("aria-label", currentFile || "Knowledge");
  const file = draft!.knowledge.find((f) => f.name === currentFile);
  area.value = file?.text ?? "";
  area.disabled = !file;
  area.addEventListener("input", () => {
    if (file) file.text = area.value;
    updateSaveBar();
  });
  wrap.append(help, bar, area);
  return wrap;
}

let jsonArea: HTMLTextAreaElement | null = null;

function jsonPane(): HTMLElement {
  const wrap = document.createElement("div");
  const help = document.createElement("p");
  help.className = "muted intro";
  help.textContent =
    "Every setting in show.json, including the guardrail settings (blocked terms, strikes) and scene positions. The server checks it before saving.";
  jsonArea = document.createElement("textarea");
  jsonArea.className = "big code";
  jsonArea.spellcheck = false;
  jsonArea.setAttribute("aria-label", "show.json");
  jsonArea.value = JSON.stringify(draft!.show, null, 2);
  jsonArea.addEventListener("input", () => {
    try {
      draft!.show = JSON.parse(jsonArea!.value);
      jsonArea!.classList.remove("invalid");
      if ($("save-status").dataset.tone === "error") setStatus("");
    } catch {
      jsonArea!.classList.add("invalid");
    }
    updateSaveBar();
  });
  wrap.append(help, jsonArea);
  return wrap;
}

/** Leaving the show.json tab: refuse while it is not valid JSON. */
function applyJsonPane(): boolean {
  if (!jsonArea) return true;
  try {
    draft!.show = JSON.parse(jsonArea.value);
    return true;
  } catch (err) {
    setStatus(`show.json is not valid JSON: ${(err as Error).message}`, "error");
    return false;
  }
}

// ---- Change log and rollback --------------------------------------------

const ACTION_LABEL: Record<Revision["action"], string> = {
  start: "Starting point",
  save: "Saved",
  rollback: "Rolled back",
  created: "Created",
};

function historyPane(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "history";
  const intro = document.createElement("p");
  intro.className = "muted intro";
  intro.textContent =
    "Every save of this version, newest first. Roll back puts the version back the way it was then, and is itself saved here, so you can undo it the same way.";
  const list = document.createElement("ol");
  list.className = "revisions";
  list.textContent = "Loading…";
  wrap.append(intro, list);
  const name = loaded!.name;
  api<{ entries: Revision[] }>("GET", `/profiles/${encodeURIComponent(name)}/history`)
    .then(({ entries }) => {
      if (loaded?.name !== name) return;
      list.replaceChildren(...entries.map((entry, i) => revisionRow(entry, i === 0)));
    })
    .catch((err) => {
      if (!(err instanceof AuthError)) list.textContent = (err as Error).message;
    });
  return wrap;
}

function revisionRow(entry: Revision, current: boolean): HTMLElement {
  const li = document.createElement("li");
  li.className = "revision";
  const head = document.createElement("div");
  head.className = "revision-head";
  const title = document.createElement("strong");
  title.textContent = `Revision ${entry.rev} · ${ACTION_LABEL[entry.action] ?? entry.action}`;
  const when = document.createElement("time");
  when.dateTime = entry.savedAt;
  when.textContent = new Date(entry.savedAt).toLocaleString();
  when.className = "muted";
  head.append(title, when);
  if (current) {
    const badge = document.createElement("em");
    badge.className = "badge";
    badge.textContent = "Current";
    head.append(badge);
  } else {
    const button = document.createElement("button");
    button.textContent = "Roll back to this";
    button.addEventListener("click", () => void rollback(entry.rev, button));
    head.append(button);
  }
  li.append(head);
  if (entry.note) {
    const note = document.createElement("p");
    note.className = "revision-note";
    note.textContent = entry.note;
    li.append(note);
  }
  if (entry.changes.length) {
    const changes = document.createElement("ul");
    changes.className = "revision-changes muted";
    const shown = entry.changes.slice(0, 8);
    for (const change of shown) {
      const item = document.createElement("li");
      item.textContent = change;
      changes.append(item);
    }
    if (entry.changes.length > shown.length) {
      const more = document.createElement("li");
      more.textContent = `and ${entry.changes.length - shown.length} more`;
      changes.append(more);
    }
    li.append(changes);
  } else if (entry.action === "save" || entry.action === "rollback") {
    const none = document.createElement("p");
    none.className = "revision-note muted";
    none.textContent = "No changes to the settings.";
    li.append(none);
  }
  return li;
}

async function rollback(rev: number, button: HTMLButtonElement): Promise<void> {
  if (!loaded) return;
  if (dirty()) {
    setStatus("Save or discard your changes first.", "error");
    return;
  }
  button.disabled = true;
  setStatus(`Rolling back to revision ${rev}…`);
  try {
    const result = await api<{ live: boolean; rev: number }>(
      "POST",
      `/profiles/${encodeURIComponent(loaded.name)}/history/${rev}/rollback`,
    );
    await openProfile(loaded.name);
    currentTab = "history";
    render();
    setStatus(
      `Rolled back to revision ${rev} (saved as revision ${result.rev}).${result.live ? " Live on the kiosks now." : ""}`,
      "ok",
    );
  } catch (err) {
    if (err instanceof AuthError) return;
    setStatus((err as Error).message, "error");
    button.disabled = false;
  }
}

// ---- Start --------------------------------------------------------------

// Still signed in from before a reload? The cookie says so; fetch this session's CSRF token.
fetch("/api/admin/session", { credentials: "same-origin" })
  .then(async (res) => {
    const data = (await res.json().catch(() => ({}))) as { csrfToken?: string; error?: string };
    if (!res.ok || !data.csrfToken) return showLogin(res.status === 503 ? data.error : undefined);
    csrfToken = data.csrfToken;
    await start();
  })
  .catch(() => showLogin());

// Show which build is running, so it is clear at a show what is installed.
fetch("/api/version")
  .then((res) => (res.ok ? res.json() : null))
  .then((info: { label?: string; startedAt?: string } | null) => {
    if (!info?.label) return;
    $("version").textContent = `Build ${info.label}`;
    if (info.startedAt) $("version").title = `Build running on this computer, started ${new Date(info.startedAt).toLocaleString()}`;
  })
  .catch(() => {});

// Keep the kiosk count and live profile fresh (another admin may switch it).
setInterval(() => {
  if (!$("app").hidden) void loadState().catch(() => {});
}, 10000);
