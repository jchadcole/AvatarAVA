/**
 * The admin page's "Settings check": settings in one profile that contradict
 * each other or would stop it from starting, worked out from the form as it is
 * now (saved values plus unsaved edits). Nothing here changes a setting; each
 * finding says what to change and where.
 */

import type { Read } from "./adminFields.ts";

export interface Finding {
  /** "error": the profile won't start or a visible part breaks. "warn": two settings disagree. */
  level: "error" | "warn";
  text: string;
}

/** Deepgram Aura voices by gender, for matching the backup voice to the main one. */
const DEEPGRAM_FEMALE = /^aura-2-(thalia|asteria|luna|athena|hera|andromeda|aurora|callista|cora|cordelia|delia|electra|harmonia|helena|iris|juno|minerva|ophelia|pandora|phoebe|selene|theia|vesta|amalthea)-/;
const DEEPGRAM_MALE = /^aura-2-(orpheus|arcas|apollo|aries|atlas|draco|hermes|hyperion|janus|jupiter|mars|neptune|odysseus|orion|pluto|saturn|zeus)-/;

/** ElevenLabs premade voices by gender (the ones offered on this page and in the project so far). */
const ELEVEN_FEMALE = new Set([
  "Qm3vYqvY6yNUsbo2dIyn", // Ava
  "EXAVITQu4vr4xnSDxMaL", // Sarah
  "XrExE9yKIg1WjnnlVkGX", // Matilda
  "hpp4J3VqNfWAUOO0d1Us", // Bella
  "Xb7hH8MSUJpSbSDYk0k2", // Alice
]);
const ELEVEN_MALE = new Set([
  "cjVigY5qzO86Huf0OWal", // Eric
  "iP95p4xoKVk53GoZ742B", // Chris
  "nPczCjzI2devNBz1zQrb", // Brian
  "bIHbv24MWmeRgasZH58o", // Will
  "CwhRBWXzGAHq8TQ4Fs17", // Roger
  "onwK4e9ZLuTAKqWW03F9", // Daniel
  "JBFqnCBsd6RMkjVDRZzb", // George
]);

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** "I'm Ava" / "I am Ava" / "you've reached Ava": the name a spoken line gives her, if any. */
export function nameInLine(line: string): string | null {
  const match = /\b(?:I'?m|I am|you've reached|this is)\s+([A-Z][A-Za-z]+)/.exec(line);
  return match ? match[1] : null;
}

export interface OtherProfile {
  name: string;
  version: number | null;
}

export function checkSettings(read: Read, profile: string, others: OtherProfile[] = []): Finding[] {
  const out: Finding[] = [];
  const renderer = str(read("renderer")) || "liveavatar";
  const scene = renderer === "image";
  const phone = read("phone.enabled") === true;
  const genesys = read("brain") === "genesys";
  const avatarName = str(read("avatarName"));

  // ---- Would not start ----
  if (phone && !scene) {
    out.push({
      level: "error",
      text: "Phone calls are on but Face is not the robot scene. This profile won't start: set Face to Robot scene picture (Face & voice tab) or turn phone calls off.",
    });
  }
  if (genesys && (!str(read("genesys.region")) || !str(read("genesys.deploymentId")))) {
    out.push({ level: "error", text: "Brain is a Genesys AVA but its region or deployment ID is empty (Brain tab). This profile won't start." });
  }
  if (renderer === "anam" && !str(read("anamAvatarId"))) {
    out.push({ level: "error", text: "Face is Anam but the Anam avatar ID is empty (Face & voice tab)." });
  }

  // ---- The phone number in two places ----
  if (phone) {
    const number = str(read("phone.phoneNumber")).trim();
    const prompt = str(read("screen.startPrompt"));
    const shown = read("phone.showCallBox") !== false;
    if (!number && prompt.includes("{{phoneNumber}}") && shown) {
      out.push({
        level: "warn",
        text: "The call box says {{phoneNumber}} but \"Number visitors call\" is empty, so the kiosk shows \"Ava's number\". Fill in the number on the Phone calls tab.",
      });
    }
    if (/\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}/.test(prompt) && !prompt.includes("{{phoneNumber}}")) {
      out.push({
        level: "warn",
        text: `The Start screen line has a phone number typed into it${number ? ` while "Number visitors call" is ${number}` : ""}. Put the number in "Number visitors call" (Phone calls tab) and write {{phoneNumber}} in the line, so it lives in one place.`,
      });
    }
  }

  // ---- Names that disagree ----
  const screenName = str(read("screen.avaName"));
  if (avatarName && screenName && !screenName.includes("{{") && screenName.toLowerCase() !== avatarName.toLowerCase()) {
    out.push({
      level: "warn",
      text: `Her name is ${avatarName} but the Name on screen is ${screenName}. Set Name on screen to {{avatarName}} (Basics tab) so the two always match.`,
    });
  }
  const spoken: [string, string][] = [];
  if (!genesys && !phone) spoken.push(["Greeting (Basics tab)", str(read("greeting"))]);
  if (!genesys && phone) spoken.push(["Phone greeting (Phone calls tab)", str(read("phone.greeting")) || str(read("greeting"))]);
  for (const [where, line] of spoken) {
    const said = nameInLine(line);
    if (avatarName && said && said.toLowerCase() !== avatarName.toLowerCase() && said !== "Here") {
      out.push({ level: "warn", text: `The ${where} introduces her as ${said}, but her name is ${avatarName}.` });
    }
  }

  // ---- Backup voice of a different gender ----
  const main = str(read("elevenLabsVoiceId"));
  const backup = str(read("voice"));
  const mainGender = ELEVEN_FEMALE.has(main) ? "female" : ELEVEN_MALE.has(main) ? "male" : null;
  const backupGender = DEEPGRAM_FEMALE.test(backup) ? "female" : DEEPGRAM_MALE.test(backup) ? "male" : null;
  if (mainGender && backupGender && mainGender !== backupGender) {
    out.push({
      level: "warn",
      text: `The main voice is ${mainGender} but the backup voice (${backup}) is ${backupGender}, so she would change voice if ElevenLabs fails. Pick a ${mainGender} backup on the Face & voice tab, e.g. ${mainGender === "female" ? "aura-2-thalia-en" : "aura-2-orpheus-en"}.`,
    });
  }

  // ---- Screen settings that cancel each other ----
  if (!scene) {
    const headline = str(read("screen.headline"));
    const accent = str(read("screen.accentText"));
    if (accent && headline && !accent.includes("{{") && !headline.includes(accent)) {
      out.push({ level: "warn", text: `The accent words "${accent}" are not in the headline "${headline}", so nothing is colored (Screen tab).` });
    }
  }
  // The IRS preset fills in its own picture, so only a different one is "your own".
  const sceneImage = str(read("screen.scene.image"));
  if (scene && sceneImage && sceneImage !== "/ava-scene-irs.jpg" && read("screen.scene.preset") === "irs-example") {
    out.push({
      level: "warn",
      text: "Your own scene picture is set while Scene is IRS example, so the bubbles and wave are placed for the IRS picture. Check them on the kiosk, or set Scene to Robot office if your picture is laid out like that one.",
    });
  }

  // ---- Two profiles with the same version number ----
  const version = read("version");
  if (typeof version === "number") {
    const same = others.filter((p) => p.name !== profile && p.version === version).map((p) => p.name);
    if (same.length) {
      out.push({
        level: "warn",
        text: `${same.join(" and ")} ${same.length === 1 ? "is" : "are"} also Version ${version}. Give each demo its own version number (Basics tab) so the list and change log stay clear.`,
      });
    }
  }
  return out;
}
