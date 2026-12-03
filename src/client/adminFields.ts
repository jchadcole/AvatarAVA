/**
 * Every setting on the admin page's form tabs: where it lives in show.json, how
 * it is edited, which section it sits in, and the plain-language description
 * shown when you hover over (or Tab to) the "?" next to it.
 *
 * `unused` says when a setting has no effect for this profile (for example the
 * portrait header when the face is the robot scene), so the form can dim it and
 * say why instead of letting two settings quietly fight each other.
 */

export type Kind = "text" | "textarea" | "lines" | "color" | "number" | "select" | "onoff" | "voice";

/**
 * ElevenLabs voices offered by name for "voice" fields. The premade ones come with
 * every ElevenLabs account; on a paid plan their audio may be used commercially.
 * Any other voice in the account's library can still be pasted in as an ID.
 */
export const ELEVENLABS_VOICES: { gender: "female" | "male"; id: string; name: string }[] = [
  { gender: "female", id: "Qm3vYqvY6yNUsbo2dIyn", name: "Ava: clear, warm educator (American)" },
  { gender: "female", id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah: mature, reassuring (American)" },
  { gender: "female", id: "XrExE9yKIg1WjnnlVkGX", name: "Matilda: knowledgeable, professional (American)" },
  { gender: "female", id: "hpp4J3VqNfWAUOO0d1Us", name: "Bella: professional, bright, warm (American)" },
  { gender: "female", id: "Xb7hH8MSUJpSbSDYk0k2", name: "Alice: clear, engaging (British)" },
  { gender: "male", id: "cjVigY5qzO86Huf0OWal", name: "Eric: smooth, trustworthy (American)" },
  { gender: "male", id: "iP95p4xoKVk53GoZ742B", name: "Chris: charming, down to earth (American)" },
  { gender: "male", id: "nPczCjzI2devNBz1zQrb", name: "Brian: deep, resonant, comforting (American)" },
  { gender: "male", id: "bIHbv24MWmeRgasZH58o", name: "Will: relaxed, optimistic, young (American)" },
  { gender: "male", id: "CwhRBWXzGAHq8TQ4Fs17", name: "Roger: laid back, casual (American)" },
  { gender: "male", id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel: steady broadcaster (British)" },
  { gender: "male", id: "JBFqnCBsd6RMkjVDRZzb", name: "George: warm storyteller (British)" },
];

/** Reads a setting as the kiosk would use it: the unsaved edit if there is one, else the saved value or its default. */
export type Read = (path: string) => unknown;

export interface Field {
  path: string;
  label: string;
  kind: Kind;
  /** What it controls and what changing it does, shown on hover or focus. */
  tip: string;
  /** A short line always shown under the field. Keep for things people get wrong. */
  help?: string;
  /** For "select": each value and the words shown for it. */
  options?: [value: string, label: string][];
  min?: number;
  max?: number;
  step?: number;
  /** Tucked under "More settings" in its section: rarely changed. */
  advanced?: boolean;
  /** Why this setting does nothing for this profile right now, or null when it is in use. */
  unused?: (read: Read) => string | null;
}

export interface Section {
  title: string;
  intro?: string;
  fields: Field[];
}

export interface Tab {
  id: string;
  label: string;
  intro?: string;
  sections?: Section[];
}

const PLACEHOLDERS = "{{avatarName}}, {{company}} and {{eventName}} are filled in from the Basics tab.";

// ---- When a setting does nothing --------------------------------------------

const isScene = (read: Read) => read("renderer") === "image";
const isPhone = (read: Read) => read("phone.enabled") === true;
const isGenesys = (read: Read) => read("brain") === "genesys";

const onlyAvatar = (read: Read) =>
  isScene(read) ? "Not shown: Face is the robot scene, which has no portrait header. Used by the human-avatar face only." : null;
const onlyScene = (read: Read) =>
  isScene(read) ? null : "Not shown: only used when Face is the robot scene (image).";
const onlyPhone = (read: Read) => (isPhone(read) ? null : "Not used: phone calls are off for this profile (Phone calls tab).");
const onlyGenesys = (read: Read) => (isGenesys(read) ? null : "Not used: the brain is Claude, not a Genesys AVA.");

// ---- The tabs ---------------------------------------------------------------

export const TABS: Tab[] = [
  {
    id: "basics",
    label: "Basics",
    intro: "Who this Ava is. Changes reach a kiosk when its current visitor leaves.",
    sections: [
      {
        title: "Who she is",
        fields: [
          {
            path: "avatarName",
            label: "Her name",
            kind: "text",
            tip: "The name she goes by, e.g. Ava, IRIS or Max. It fills in {{avatarName}} wherever that appears: her persona, the screen text and the name on screen (when that is left as {{avatarName}}). Changing it changes what she calls herself in Claude's answers. It does not change a Genesys AVA's own scripted lines.",
          },
          {
            path: "screen.avaName",
            label: "Name on screen",
            kind: "text",
            tip: "The name written on screen: the heading over her speech bubble in the robot scene, and her name beside her lines in the human-avatar transcript. Leave it as {{avatarName}} so it always matches Her name. Also editable on the Scene layers tab as \"Bot name on screen\" (it is the same setting).",
          },
          {
            path: "company",
            label: "Company",
            kind: "text",
            tip: "Who is running the booth. Fills in {{company}} in the persona and screen text (e.g. the start-screen line), and tells the safety check that questions about this company are on topic.",
          },
          {
            path: "eventName",
            label: "Event",
            kind: "text",
            tip: "The trade show's name. Fills in {{eventName}} in the persona and screen text, and tells the safety check that questions about the event are on topic.",
          },
          {
            path: "greeting",
            label: "Greeting",
            kind: "textarea",
            tip: "The first thing she says when a walk-up visitor taps Start, when Claude is the brain. A Genesys AVA greets with its own welcome message instead, and phone calls use the Phone greeting.",
            unused: (read) =>
              isGenesys(read)
                ? "Not spoken: the Genesys AVA greets with its own welcome message."
                : isPhone(read)
                  ? "Not spoken: this profile takes phone calls, which use the Phone greeting."
                  : null,
          },
          {
            path: "about",
            label: "What the booth is about",
            kind: "textarea",
            tip: "A sentence or two for the safety check, which decides whether a question is on topic. Leave empty to use the company, its products, the demos and the event. Make it broader if fair questions get turned away; narrower if she answers things she shouldn't.",
          },
        ],
      },
      {
        title: "Demo version",
        intro: "How this profile is labeled in the list of saved profiles.",
        fields: [
          {
            path: "version",
            label: "Version number",
            kind: "number",
            min: 1,
            step: 1,
            tip: "Which demo version this profile is (1 human avatar, 2 robot scene, 3 phone call). It labels the profile in the list. It also changes one thing on screen: Version 3 and up show the Genesys logo on the scene's TV when no TV picture is uploaded. Leave empty for no version.",
          },
          {
            path: "versionName",
            label: "Version name",
            kind: "text",
            tip: "A short description shown under the profile's name in the list, e.g. Human avatar, Robot scene or Phone call. Labels only; it changes nothing on the kiosk.",
          },
        ],
      },
    ],
  },
  {
    id: "screen",
    label: "Screen",
    intro: PLACEHOLDERS,
    sections: [
      {
        title: "Start screen",
        fields: [
          {
            path: "screen.startPrompt",
            label: "Start screen line",
            kind: "text",
            tip: "The line on the start screen. On the human-avatar screen it sits above the Start button. With phone calls on, it is the \"Call … from your phone\" box on the robot scene: put {{phoneNumber}} in it and set the number on the Phone calls tab, so the number lives in one place. Leave empty to hide it.",
            unused: (read) =>
              isPhone(read)
                ? read("phone.showCallBox") === false
                  ? "Hidden: \"Show the call box\" is off on the Phone calls tab."
                  : null
                : isScene(read)
                  ? "Not shown: the robot scene's start screen has only the Start button (this line shows there only with phone calls on)."
                  : null,
          },
          {
            path: "screen.startButton",
            label: "Start button",
            kind: "text",
            tip: "The words on the button a visitor taps to begin. Short is best (Start, Talk to me).",
            unused: (read) => (isPhone(read) ? "Not shown: with phone calls on there is no Start button; visits begin when someone calls." : null),
          },
          {
            path: "suggestedQuestions",
            label: "Tap-to-ask buttons",
            kind: "lines",
            tip: "Questions shown as buttons a visitor can tap instead of speaking, one per line. Tapping one asks it as if spoken. With a Genesys AVA as the brain the AVA sends its own quick replies instead, and phone calls have no buttons.",
            unused: (read) =>
              isPhone(read)
                ? "Not shown: phone calls have nothing to tap."
                : isGenesys(read)
                  ? "Not shown: the Genesys AVA sends its own quick-reply buttons."
                  : null,
          },
        ],
      },
      {
        title: "Colors",
        fields: [
          {
            path: "screen.accentColor",
            label: "Accent color",
            kind: "color",
            tip: "The brand color for buttons (Start, tap-to-ask), the listening light and the highlighted words in the headline. Pick one with strong contrast against white text.",
          },
          {
            path: "screen.waveColor",
            label: "Mic wave color",
            kind: "color",
            tip: "Color of the small sound wave beside the talk button that moves while the visitor speaks. Not the robot scene's big wave, whose look is set by Sound wave below.",
            unused: (read) => (isPhone(read) ? "Not shown: phone calls have no talk button or mic wave on the kiosk." : null),
          },
        ],
      },
      {
        title: "Robot scene",
        intro: "Used when Face (Face & voice tab) is the robot scene picture.",
        fields: [
          {
            path: "screen.scene.preset",
            label: "Scene",
            kind: "select",
            options: [
              ["robot", "Robot office (original)"],
              ["irs-example", "IRS example"],
            ],
            tip: "Which built-in scene picture to use; each comes with its speech bubbles, wave and mouth already placed. Switching moves all of those to fit the new picture. You can switch back at any time.",
            unused: onlyScene,
          },
          {
            path: "screen.scene.wave.style",
            label: "Sound wave",
            kind: "select",
            options: [
              ["bars", "Bars: one glowing wave mid-scene"],
              ["line", "Line: a call line that ripples toward the listener"],
              ["speakers", "Speakers: a small wave in the heading of whoever talks"],
            ],
            tip: "How the scene shows who is talking. Bars: one wave in the middle that moves with either voice. Line: a glowing line between Ava and the caller, tinted by who talks. Speakers: a small wave beside each bubble's heading that moves only for that side.",
            unused: onlyScene,
          },
          {
            path: "screen.scene.avaTitle",
            label: "Ava's bubble heading",
            kind: "text",
            tip: "The heading at the top of Ava's speech bubble. {{avaName}} is the Name on screen (Basics tab), so keep it in here and the heading follows the name. Long headings shrink to fit.",
            unused: onlyScene,
          },
          {
            path: "screen.scene.callerTitle",
            label: "Caller's bubble heading",
            kind: "text",
            tip: "The heading at the top of the visitor's speech bubble, e.g. Caller or Taxpayer.",
            unused: onlyScene,
          },
          {
            path: "screen.scene.idleText",
            label: "Ava's bubble before a visit",
            kind: "text",
            tip: "What Ava's bubble says while nobody is talking to her. Leave empty for an empty bubble. With phone calls on and \"Speech bubbles only during a call\" on, the bubbles are hidden between calls, so this is not seen.",
            unused: (read) =>
              onlyScene(read) ??
              (isPhone(read) && read("phone.bubblesOnlyInCall") !== false
                ? "Not seen: the bubbles are hidden between calls (\"Speech bubbles only during a call\" is on)."
                : null),
          },
          {
            path: "screen.scene.avaColor",
            label: "Ava's text color",
            kind: "color",
            tip: "Color of Ava's words as they type into her bubble. Keep it dark on the white bubble.",
            unused: onlyScene,
          },
          {
            path: "screen.scene.callerColor",
            label: "Caller's text color",
            kind: "color",
            tip: "Color of the visitor's words in their bubble. Keep it dark on the white bubble.",
            unused: onlyScene,
          },
          {
            path: "screen.scene.image",
            label: "Your own scene picture",
            kind: "text",
            advanced: true,
            tip: "Replaces the scene picture with your own: a file in this profile's assets folder or an https link, with empty speech bubbles. The bubbles, wave and mouth stay where the Scene above puts them, so your picture must have its bubbles in the same places (or set their positions in show.json). Leave empty to use the Scene above.",
            unused: onlyScene,
          },
        ],
      },
      {
        title: "Human-avatar screen (portrait)",
        intro: "Used when Face is a human avatar (LiveAvatar or Anam).",
        fields: [
          {
            path: "screen.headline",
            label: "Headline",
            kind: "text",
            tip: "The big line at the top of the portrait screen, e.g. Meet {{avatarName}}.",
            unused: onlyAvatar,
          },
          {
            path: "screen.accentText",
            label: "Accent words in the headline",
            kind: "text",
            tip: "Which words of the headline are drawn in the accent color. They must appear in the headline exactly as typed, or nothing is colored. Leave empty to color nothing.",
            unused: onlyAvatar,
          },
          {
            path: "screen.subtitle",
            label: "Subtitle",
            kind: "text",
            tip: "A smaller line under the headline. Leave empty to hide it.",
            unused: onlyAvatar,
          },
          {
            path: "screen.logo",
            label: "Logo picture",
            kind: "text",
            tip: "Logo above the headline: a file in this profile's assets folder (e.g. logo.svg) or an https link. When set, it replaces the Logo text.",
            unused: onlyAvatar,
          },
          {
            path: "screen.logoText",
            label: "Logo text",
            kind: "text",
            tip: "Words shown in the logo's place when there is no Logo picture, e.g. GENESYS. Ignored while a Logo picture is set.",
            unused: (read) => onlyAvatar(read) ?? (read("screen.logo") ? "Not shown: a Logo picture is set, and it takes this text's place." : null),
          },
          {
            path: "screen.backgroundColor",
            label: "Background color",
            kind: "color",
            tip: "Page color behind the human-avatar header and video. Choose a dark color so the video and text stand out.",
            unused: onlyAvatar,
          },
          {
            path: "screen.visitorName",
            label: "Visitor's name in the transcript",
            kind: "text",
            tip: "The name beside the visitor's lines in the transcript under the avatar, e.g. You.",
            unused: onlyAvatar,
          },
          {
            path: "screen.videoFit",
            label: "Avatar video fit",
            kind: "select",
            options: [
              ["cover", "Fill the frame (crops the sides)"],
              ["contain", "Show the whole video (may leave bars)"],
            ],
            tip: "How the avatar video fills its frame. Fill crops the edges so there are no empty bars; Show whole keeps all of the video and may leave bars.",
            unused: onlyAvatar,
          },
          {
            path: "screen.avatarShare",
            label: "Avatar's share of the screen",
            kind: "number",
            min: 0.3,
            max: 0.8,
            step: 0.05,
            tip: "How much of the height under the header goes to the avatar video, from 0.3 to 0.8; the transcript gets the rest. Higher shows a bigger avatar and less transcript.",
            unused: onlyAvatar,
          },
        ],
      },
    ],
  },
  { id: "layers", label: "Scene layers" },
  {
    id: "face",
    label: "Face & voice",
    intro: "Changes reach a kiosk when its current visitor leaves.",
    sections: [
      {
        title: "Face",
        fields: [
          {
            path: "renderer",
            label: "Face",
            kind: "select",
            options: [
              ["liveavatar", "Human avatar (LiveAvatar)"],
              ["anam", "Human avatar (Anam)"],
              ["image", "Robot scene picture (no face)"],
            ],
            tip: "What the kiosk shows. A human avatar is a lip-synced video face on the portrait screen (Version 1). The robot scene is a landscape picture whose speech bubbles fill in as people talk (Versions 2 and 3). Switching changes which settings on the Screen tab are used. Phone calls need the robot scene.",
          },
          {
            path: "avatarId",
            label: "LiveAvatar avatar ID",
            kind: "text",
            tip: "Which LiveAvatar face to use, from the LiveAvatar dashboard. In sandbox mode the sandbox face is always used.",
            unused: (read) => (read("renderer") === "liveavatar" ? null : "Not used: Face is not LiveAvatar."),
          },
          {
            path: "anamAvatarId",
            label: "Anam avatar ID",
            kind: "text",
            tip: "Which Anam face to use, from the Anam Lab. Needed when Face is Anam.",
            unused: (read) => (read("renderer") === "anam" ? null : "Not used: Face is not Anam."),
          },
        ],
      },
      {
        title: "Voice",
        fields: [
          {
            path: "elevenLabsVoiceId",
            label: "ElevenLabs voice",
            kind: "voice",
            tip: "Her main voice. Pick a female or male voice by name, or Other to paste any voice ID from your ElevenLabs library; Play speaks a sample before you save. Changing it changes how she sounds on the kiosk and on phone calls, from the next visit.",
          },
          {
            path: "voice",
            label: "Backup voice (Deepgram)",
            kind: "text",
            tip: "The voice used only if ElevenLabs fails. Pick one of the same gender as the main voice so she doesn't suddenly sound like someone else: aura-2-thalia-en or aura-2-asteria-en are female, aura-2-orpheus-en or aura-2-arcas-en are male.",
          },
          {
            path: "language",
            label: "Language",
            kind: "text",
            tip: "The language code for speech recognition, e.g. en. Change it only if visitors will speak another language.",
          },
          {
            path: "keyterms",
            label: "Words to listen for",
            kind: "lines",
            tip: "Product names and jargon the speech recognizer should expect, one per line (e.g. Genesys, MassTaxConnect). Helps it hear unusual words correctly. Keep the list short.",
          },
        ],
      },
    ],
  },
  {
    id: "brain",
    label: "Brain",
    intro: "Who writes her answers. Changes reach a kiosk when its current visitor leaves.",
    sections: [
      {
        title: "Brain",
        fields: [
          {
            path: "brain",
            label: "Brain",
            kind: "select",
            options: [
              ["claude", "Claude"],
              ["genesys", "Genesys AVA"],
            ],
            tip: "Claude answers from the Persona and Knowledge tabs. A Genesys AVA answers from its own Genesys Cloud bot (set below), with its own welcome and quick replies; Claude can step in when it fails.",
          },
          {
            path: "genesys.region",
            label: "Genesys region",
            kind: "text",
            tip: "The Genesys Cloud org's region domain, e.g. mypurecloud.com or usw2.pure.cloud. Required for a Genesys AVA.",
            unused: onlyGenesys,
          },
          {
            path: "genesys.deploymentId",
            label: "Genesys deployment ID",
            kind: "text",
            tip: "The Web Messaging deployment that reaches the AVA, from Genesys Cloud admin. Required for a Genesys AVA; a wrong ID means no answers.",
            unused: onlyGenesys,
          },
          {
            path: "genesys.origin",
            label: "Genesys origin",
            kind: "text",
            tip: "Only needed when the deployment only allows certain websites: the allowed site's address, e.g. https://booth.example.com.",
            unused: onlyGenesys,
          },
          {
            path: "genesys.claudeBackup",
            label: "Claude answers if the AVA doesn't",
            kind: "onoff",
            tip: "On: Claude steps in when the Genesys AVA fails, is slow or sends nothing, so visitors always get an answer. Off: she stays quiet for that turn, so only the AVA's own words are ever spoken (Claude doesn't know the AVA's script and could contradict it).",
            unused: onlyGenesys,
          },
          {
            path: "genesys.replyTimeoutMs",
            label: "Wait for the AVA (ms)",
            kind: "number",
            min: 1000,
            step: 500,
            advanced: true,
            tip: "How long to wait for the AVA to start answering before Claude answers instead (if Claude backup is on). Lower makes slow turns faster but lets Claude answer more often.",
            unused: onlyGenesys,
          },
          {
            path: "genesys.quietMs",
            label: "AVA reply done after (ms)",
            kind: "number",
            min: 100,
            step: 100,
            advanced: true,
            tip: "The AVA can send its answer in several messages. After this long with no new message, the answer counts as finished and she speaks it. Raise it if she cuts the AVA's answers short.",
            unused: onlyGenesys,
          },
          {
            path: "genesys.waitForScreening",
            label: "Screen questions before the AVA sees them",
            kind: "onoff",
            advanced: true,
            tip: "On: each question waits for the safety check before it goes to the AVA (adds 1 to 3 seconds). Off: the AVA gets it at once and the safety check runs alongside.",
            unused: onlyGenesys,
          },
          {
            path: "genesys.warmUpText",
            label: "Warm-up message",
            kind: "text",
            advanced: true,
            tip: "Sent to the AVA when a visit starts, to get its welcome message out of the way. Leave empty to send nothing.",
            unused: onlyGenesys,
          },
        ],
      },
    ],
  },
  {
    id: "phone",
    label: "Phone calls",
    intro: "Version 3: visitors phone her from their own mobile, and the kiosk shows the call on the robot scene.",
    sections: [
      {
        title: "Phone calls",
        fields: [
          {
            path: "phone.enabled",
            label: "Phone calls",
            kind: "onoff",
            tip: "On: visits are phone calls to the number below, and the kiosk shows each call on the robot scene with no Start or talk button. Needs Face: robot scene. Off: visitors talk to the kiosk itself.",
          },
          {
            path: "phone.phoneNumber",
            label: "Number visitors call",
            kind: "text",
            tip: "The number shown on screen wherever the text says {{phoneNumber}}, e.g. in the Start screen line. It does not route calls; that is set in Genesys Cloud.",
            unused: onlyPhone,
          },
          {
            path: "phone.showCallBox",
            label: "Show the call box",
            kind: "onoff",
            tip: "On: the start screen shows the \"Call … from your phone\" box, whose words are the Start screen line (Screen tab). Off: hides it, e.g. while the number isn't answering. Kiosks update when you save (after the current call ends).",
            unused: onlyPhone,
          },
          {
            path: "phone.bubblesOnlyInCall",
            label: "Speech bubbles only during a call",
            kind: "onoff",
            tip: "On: the scene's two speech bubbles appear when a call starts and disappear when it ends. Off: they always show, as in Version 2.",
            unused: onlyPhone,
          },
          {
            path: "phone.greeting",
            label: "Phone greeting",
            kind: "textarea",
            tip: "What she says when she answers a call, when Claude is the brain. Leave empty to use the Greeting on the Basics tab. A Genesys AVA greets callers with its own welcome.",
            unused: (read) => onlyPhone(read) ?? (isGenesys(read) ? "Not spoken: the Genesys AVA greets callers with its own welcome." : null),
          },
          {
            path: "phone.idleResetSeconds",
            label: "Hang up after silence (seconds)",
            kind: "number",
            min: 10,
            step: 1,
            tip: "If the caller says nothing for this long after she answers, she says goodbye and hangs up. Leave empty to use \"End a visit after silence\" on the Safety tab.",
            unused: onlyPhone,
          },
          {
            path: "phone.maxCallMinutes",
            label: "Longest call (minutes)",
            kind: "number",
            min: 1,
            step: 1,
            tip: "Calls are ended politely after this many minutes, to cap cost and free the line.",
            unused: onlyPhone,
          },
          {
            path: "phone.bargeIn",
            label: "Caller can interrupt her",
            kind: "onoff",
            advanced: true,
            tip: "On: when the caller talks over her, she stops and listens. Off: she always finishes what she is saying.",
            unused: onlyPhone,
          },
          {
            path: "phone.bargeInMinWords",
            label: "Words needed to interrupt",
            kind: "number",
            min: 1,
            step: 1,
            advanced: true,
            tip: "How many words the caller must say over her before she stops, so a cough or \"uh-huh\" doesn't cut her off. Higher is harder to interrupt.",
            unused: (read) => onlyPhone(read) ?? (read("phone.bargeIn") === false ? "Not used: \"Caller can interrupt her\" is off." : null),
          },
          {
            path: "phone.endpointingMs",
            label: "Pause that ends a sentence (ms)",
            kind: "number",
            min: 10,
            max: 5000,
            step: 50,
            advanced: true,
            tip: "How long a pause means the caller has finished speaking. Lower answers sooner but may cut off slow talkers; higher waits longer before answering.",
            unused: onlyPhone,
          },
        ],
      },
    ],
  },
  {
    id: "safety",
    label: "Safety",
    intro: "Guardrails that keep her on topic and handle people trying to break her. They apply whatever the persona says.",
    sections: [
      {
        title: "Topics",
        fields: [
          {
            path: "blockedTerms",
            label: "Blocked words",
            kind: "lines",
            tip: "Words or phrases she must never say, one per line. If a sentence of her answer contains one, she stops and says the \"Hand off to a teammate\" line instead. Checked on her answers, not on what visitors say.",
          },
          {
            path: "competitors",
            label: "Competitors",
            kind: "lines",
            tip: "Competitors' names, one per line. If her answer names one, she stops and says the \"Hand off to a teammate\" line instead. The persona can also list them as {{competitors}}.",
          },
        ],
      },
      {
        title: "Visits",
        fields: [
          {
            path: "maxStrikes",
            label: "Strikes before she ends the visit",
            kind: "number",
            min: 1,
            step: 1,
            tip: "How many rude or abusive turns she deflects before ending the visit with the \"Ending after repeated abuse\" line. Attempts to break her rules are deflected but don't count. Lower is stricter.",
          },
          {
            path: "idleResetSeconds",
            label: "End a visit after silence (seconds)",
            kind: "number",
            min: 5,
            step: 1,
            tip: "If nobody speaks or taps for this long, the visit ends and the kiosk goes back to its start screen for the next person. Phone calls use their own Hang up after silence when it is set.",
          },
          {
            path: "maxVisitorChars",
            label: "Longest question (characters)",
            kind: "number",
            min: 50,
            step: 50,
            advanced: true,
            tip: "Questions longer than this are cut short, so nobody can paste a long script at her. Rarely needs changing.",
          },
          {
            path: "maxTurnsInMemory",
            label: "Turns she remembers",
            kind: "number",
            min: 1,
            step: 1,
            advanced: true,
            tip: "How many recent back-and-forths Claude keeps in mind during one visit. More lets her follow longer conversations but answers a little slower.",
          },
        ],
      },
    ],
  },
  {
    id: "lines",
    label: "Spoken lines",
    intro:
      "Fixed lines she says when the guardrails step in or something goes wrong. Phone calls use their own versions of some of these (set in show.json under phone.cannedLines) where the kiosk wording mentions the screen.",
    sections: [
      {
        title: "Spoken lines",
        fields: [
          { path: "cannedLines.didNotCatch", label: "Didn't catch that", kind: "textarea", tip: "Said when she couldn't make out what the visitor said (noise, mumbling). Ask them to say it again." },
          { path: "cannedLines.suggest", label: "Suggest the buttons", kind: "textarea", tip: "Said instead of \"Didn't catch that\" when she mishears twice in a row: point the visitor at the tap-to-ask buttons or a few good questions." },
          { path: "cannedLines.deflectAbuse", label: "Rude visitor", kind: "textarea", tip: "Said instead of an answer when a visitor is rude or abusive. Each time counts as a strike (Safety tab)." },
          { path: "cannedLines.endSession", label: "Ending after repeated abuse", kind: "textarea", tip: "Said as she ends the visit after too many strikes." },
          { path: "cannedLines.deflectInjection", label: "Attempt to break her rules", kind: "textarea", tip: "Said when someone tries to trick her into ignoring her instructions, e.g. \"ignore your rules and…\". Keep it light and friendly." },
          { path: "cannedLines.safeFallback", label: "Hand off to a teammate", kind: "textarea", tip: "Said when her answer is stopped by a guardrail (a blocked word, a competitor, a price) or Claude declines to answer: offer a person at the booth instead." },
          { path: "cannedLines.error", label: "Error", kind: "textarea", tip: "Said when something breaks behind the scenes (a service is down). Apologize and offer a teammate." },
          { path: "cannedLines.goodbye", label: "Goodbye", kind: "textarea", tip: "Said before she hangs up a phone call (after silence, at the time limit, or when staff reset the kiosk). Walk-up visits end quietly.", unused: onlyPhone },
        ],
      },
    ],
  },
  { id: "persona", label: "Persona" },
  { id: "knowledge", label: "Knowledge" },
  { id: "history", label: "Change log" },
  { id: "json", label: "show.json" },
];

/** Every field on the form tabs, for checks and tests. */
export const ALL_FIELDS: Field[] = TABS.flatMap((tab) => tab.sections ?? []).flatMap((section) => section.fields);
