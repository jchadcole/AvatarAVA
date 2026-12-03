/**
 * The admin page: pick which Ava profile the kiosks run and edit its screen
 * text, face, voice, brain, spoken lines, persona and knowledge. Saving the
 * active profile, or making another one active, updates every kiosk at once.
 */

import { checkSettings } from "./adminChecks.ts";
import { ELEVENLABS_VOICES, TABS, type Field, type Read } from "./adminFields.ts";
import { layersPane } from "./adminLayers.ts";
import { infoTip } from "./tip.ts";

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

const PLACEHOLDERS = "{{avatarName}}, {{company}} and {{eventName}} are filled in from the Basics tab.";

/** "Version 1 · Human avatar", or "" for a profile with no version. Shown under the profile's name. */
function versionLabel(p: { version?: unknown; versionName?: unknown }): string {
  const parts = [typeof p.version === "number" ? `Version ${p.version}` : "", typeof p.versionName === "string" ? p.versionName : ""];
  return parts.filter(Boolean).join(" · ");
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Sent back on every change; the session itself is an HttpOnly cookie the page never sees. */
let csrfToken = "";
let state: State | null = null;
/** The profile as loaded, and the working copy being edited. */
let loaded: Profile | null = null;
let draft: { show: Json; persona: string; knowledge: KnowledgeFile[] } | null = null;
let currentTab = "basics";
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
      // Listed by the profile's own name (e.g. MassMax, IRS); its version and host name go underneath.
      name.textContent = p.name;
      const detail = document.createElement("span");
      detail.textContent = [versionLabel(p), p.avatarName].filter(Boolean).join(" · ");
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
      option.textContent = p.name;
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
  renderChecks();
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
  // An emptied optional number is left out of show.json, so its default applies.
  if (value === undefined) delete target[keys[keys.length - 1]];
  else target[keys[keys.length - 1]] = value;
}

function render(): void {
  if (!loaded || !draft) return;
  $("profile-name").textContent = loaded.name;
  const label = versionLabel(draft.show);
  $("profile-note").textContent = `${label ? `${label}. ` : ""}${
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
  const tab = TABS.find((t) => t.id === currentTab) ?? TABS[0];
  currentTab = tab.id;
  jsonArea = null;
  const pane = document.createElement("div");
  pane.className = "pane";
  if (tab.intro) {
    const intro = document.createElement("p");
    intro.className = "muted intro";
    intro.textContent = tab.intro;
    pane.append(intro);
  }
  if (tab.sections) pane.append(...tab.sections.map(sectionBox));
  else if (tab.id === "persona") pane.append(personaPane());
  else if (tab.id === "knowledge") pane.append(knowledgePane());
  else if (tab.id === "json") pane.append(jsonPane());
  else if (tab.id === "history") pane.append(historyPane());
  else if (tab.id === "layers") pane.append(sceneLayersPane());
  $("panes").replaceChildren(pane);
  updateSaveBar();
}

/** A setting as the kiosk would use it: the unsaved edit, else the saved value or its default. */
const read: Read = (path) => get(draft?.show, path) ?? get(loaded?.effective, path);

/** Settings that contradict each other or would stop this profile starting, above the tabs. */
function renderChecks(): void {
  const box = $("checks");
  if (!loaded || !draft) return void (box.hidden = true);
  const others = (state?.profiles ?? []).map((p) => ({ name: p.name, version: p.version }));
  const findings = checkSettings(read, loaded.name, others);
  box.hidden = !findings.length;
  if (!findings.length) return;
  const errors = findings.filter((f) => f.level === "error").length;
  box.dataset.tone = errors ? "error" : "warn";
  const summary = document.createElement("summary");
  summary.textContent = errors
    ? `Settings check: ${errors} problem${errors === 1 ? "" : "s"} that stop this profile from working`
    : `Settings check: ${findings.length} setting conflict${findings.length === 1 ? "" : "s"} to look at`;
  const list = document.createElement("ul");
  for (const finding of findings) {
    const li = document.createElement("li");
    li.dataset.level = finding.level;
    li.textContent = finding.text;
    list.append(li);
  }
  const wasOpen = (box as HTMLDetailsElement).open;
  box.replaceChildren(summary, list);
  (box as HTMLDetailsElement).open = wasOpen || errors > 0;
}

/** One group of settings, with its rarely changed ones folded under "More settings". */
function sectionBox(section: { title: string; intro?: string; fields: Field[] }): HTMLElement {
  // A whole section that does nothing for this profile (e.g. the portrait header on the robot scene)
  // folds up under one note instead of repeating it on every setting.
  const reasons = section.fields.map((f) => f.unused?.(read) ?? null);
  const allUnused = reasons.every(Boolean) && new Set(reasons).size === 1;
  const box = document.createElement(allUnused ? "details" : "section");
  box.className = allUnused ? "group folded" : "group";
  const h = document.createElement("h3");
  h.textContent = section.title;
  if (allUnused) {
    const summary = document.createElement("summary");
    const note = document.createElement("span");
    note.className = "unused-note";
    note.textContent = reasons[0]!;
    summary.append(h, note);
    box.append(summary);
  } else box.append(h);
  if (section.intro) {
    const intro = document.createElement("p");
    intro.className = "muted intro";
    intro.textContent = section.intro;
    box.append(intro);
  }
  const fields = document.createElement("div");
  fields.className = "group-fields";
  fields.append(...section.fields.filter((f) => !f.advanced).map(fieldRow));
  box.append(fields);
  const advanced = section.fields.filter((f) => f.advanced);
  if (advanced.length) {
    const more = document.createElement("details");
    more.className = "more";
    const summary = document.createElement("summary");
    summary.textContent = `More settings (${advanced.length})`;
    const inner = document.createElement("div");
    inner.className = "group-fields";
    inner.append(...advanced.map(fieldRow));
    more.append(summary, inner);
    // Keep it open while one of its settings has an unsaved change.
    more.open = advanced.some((f) => JSON.stringify(get(draft!.show, f.path)) !== JSON.stringify(get(loaded!.show, f.path)));
    box.append(more);
  }
  return box;
}

const OTHER_VOICE = "__other__";

/** A named list of ElevenLabs voices, a box for any other voice ID, and a button that plays a sample. */
function voicePicker(field: Field, id: string, value: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "voice-wrap";
  const select = document.createElement("select");
  select.id = id;
  for (const [gender, label] of [["female", "Female"], ["male", "Male"]] as const) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = label;
    for (const voice of ELEVENLABS_VOICES.filter((v) => v.gender === gender)) optgroup.append(new Option(voice.name, voice.id));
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
  const head = document.createElement("div");
  head.className = "field-head";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = field.label;
  head.append(label, infoTip(field.tip, field.label));
  row.append(head);
  const unused = field.unused?.(read) ?? null;
  if (unused) row.classList.add("unused");

  const own = get(draft!.show, field.path);
  const value = own ?? get(loaded!.effective, field.path) ?? "";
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
  let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (field.kind === "textarea" || field.kind === "lines") {
    input = document.createElement("textarea");
    input.rows = field.kind === "lines" ? 5 : 3;
    input.value = Array.isArray(value) ? value.join("\n") : String(value);
  } else if (field.kind === "select") {
    input = document.createElement("select");
    const options = field.options ?? [];
    for (const [optValue, optLabel] of options) input.append(new Option(optLabel, optValue, false, optValue === value));
    // A value this list doesn't know (typed into show.json) stays as it is.
    if (value !== "" && !options.some(([v]) => v === value)) input.append(new Option(String(value), String(value), true, true));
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
          ? raw.trim() === ""
            ? undefined
            : Number(raw)
          : field.kind === "onoff"
            ? raw === "on"
            : raw;
    set(draft!.show, field.path, next);
    if (swatch) swatch.value = /^#[0-9a-f]{6}$/i.test(raw) ? raw : swatch.value;
    updateSaveBar();
  };
  input.addEventListener("input", update);
  input.addEventListener("change", update);
  // A choice can make other settings used or unused (e.g. Face): redraw so their notes are right.
  if (input instanceof HTMLSelectElement) {
    input.addEventListener("change", () => {
      render();
      document.getElementById(id)?.focus();
    });
  }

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

  if (unused) {
    const note = document.createElement("p");
    note.className = "unused-note";
    note.textContent = unused;
    row.append(note);
    input.setAttribute("aria-describedby", `${id}-unused`);
    note.id = `${id}-unused`;
  }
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
