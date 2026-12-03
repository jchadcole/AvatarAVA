# AvatarAva

A trade-show booth demo where visitors talk to a realistic human avatar. This is the **pilot**: a hosted LiveAvatar face driven by our own speech-to-text, Claude brain, guardrails and voice, so the brain carries over unchanged when we move to a local MetaHuman build later.

## Three demo versions

Each is a profile in `shows/`. Versions 1 and 2 use push-to-talk at the kiosk (hold the button or the spacebar); in Version 3 the visitor phones in from their own mobile:

| Profile | What the visitor sees | Start it with |
|---|---|---|
| `demo` | The original portrait kiosk: a talking human avatar (LiveAvatar) with the live transcript under it | `SHOW=demo npm start` |
| `demo-scene` | The split-screen scene: the AVA robot and the caller, with the words typing into speech bubbles | `SHOW=demo-scene npm start` |
| `demo-phone` | Version 3: the same split-screen scene, showing a phone call. Visitors dial a Genesys Cloud number from their own phone, Ava answers on the call, and the kiosk shows both sides' words and the robot's mouth with no sound of its own. Setup: [docs/PHONE.md](docs/PHONE.md) | `SHOW=demo-phone npm start` |

You can also switch between them with **Make active** on the admin page. An `AVA_RENDERER` line in `.env` overrides the profiles' look, so leave it out to use these.

## How it works

```
Kiosk browser                        Kiosk server (Node)                     Cloud
-------------                        -------------------                     -----
Hold-to-talk mic  --PCM 16 kHz-->    Deepgram STT session      ------->      Deepgram
                                     Conversation:
                                       1. local precheck (empty, gibberish, too long)
                                       2. Claude input classifier  --+   --> Claude
                                       3. Claude reply, streamed     |       (in parallel)
                                          sentence by sentence  <----+
                                       4. output screen per sentence
                                     Deepgram TTS (PCM 24 kHz) ------->      Deepgram
LiveAvatar web SDK <--say(audio)--   
  repeatAudio() ---------------------------------------------------->      LiveAvatar (LITE)
  <video> <-- lip-synced avatar stream (LiveKit) <-------------------
```

- **Face:** [LiveAvatar](https://www.liveavatar.com/) in LITE ("Avatar Only") mode. The server mints a session token with the API key; the browser only sees the token and uses `@heygen/liveavatar-web-sdk` to show the video and send our audio.
- **Brain:** Claude by default (or a Genesys AVA, see below), with the persona and booth knowledge in a cached system prompt (`shows/<show>/persona.md`, `knowledge.md`). Replies stream and are spoken sentence by sentence.
- **Guardrails:** a local precheck (empty, gibberish, too long) and an instant pattern screen for obvious rule-rewriting attempts; a Claude input classifier (`normal`, `off_topic`, `abusive`, `injection`) that starts with the reply, gets a short head start (800 ms), and can cut the avatar off mid-reply if it flags the input late; a per-sentence output screen (blocked terms, competitors, prices, prompt leaks); canned deflection lines; a strike limit that ends the visit; and server-side model fallback on refusals.
- **Visits:** a visitor taps Start, talks with push-to-talk (button or spacebar) or taps a suggested question. Memory is wiped when the visit ends on idle, on repeated abuse, or on a staff reset (tap the top-left corner three times).
- **Logs:** text-only transcripts with guardrail labels and first-sentence latency, one JSON line per event in `logs/YYYY-MM-DD.jsonl`. No audio or video is stored.

## Run it

Requires Node 20+ and Chrome on the kiosk.

```bash
npm install
cp .env.example .env   # then fill in the three API keys
npm start              # http://localhost:3000
```

| Variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude brain and input classifier. In a Claude cloud environment, name it `AVA_ANTHROPIC_API_KEY` instead. |
| `LIVEAVATAR_API_KEY` | Avatar sessions |
| `DEEPGRAM_API_KEY` | Speech-to-text, and the avatar's voice when ElevenLabs is off (or its backup when on) |
| `ELEVENLABS_API_KEY` | Optional premium voice. When set, the host speaks with ElevenLabs and Deepgram covers any line ElevenLabs fails on or takes more than 4 seconds for |
| `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL` | Optional overrides for the show's `elevenLabsVoiceId` and the model (default `eleven_flash_v2_5`, the fastest) |
| `LIVEAVATAR_SANDBOX` | `true` (default) uses free ~1 minute sessions with the sandbox avatar. Set `false` to use the show's own avatar. |
| `LIVEAVATAR_AVATAR_ID` | Optional override for the show's `avatarId` |
| `LIVEAVATAR_PREWARM` | `true` keeps an avatar session open between visits, so Start is instant and the idle avatar is on screen. It uses LiveAvatar credits the whole time the page is open, so turn it on for presenter-led demos, not all-day booths. Ignored in sandbox mode. |
| `DEEPGRAM_TTS_MODEL` | Optional override for the show's `voice` |
| `CLAUDE_MODEL`, `CLAUDE_EFFORT` | Defaults `claude-opus-5-5` at `low` effort for fast spoken replies |
| `CLAUDE_CLASSIFIER_MODEL` | Model for the input safety classifier (default `claude-haiku-4-5`, chosen for speed) |
| `SHOW` | Which folder under `shows/` to load (default `demo`) |

The kiosk server runs on the booth PC. Open it full screen in Chrome kiosk mode, for example `chrome --kiosk --autoplay-policy=no-user-gesture-required http://localhost:3000`.

### Hosted for remote visitors (Render)

`render.yaml` runs the same server on Render with one HTTPS address for the kiosk, admin page and Version 3 phone line, profiles on a persistent disk, an access code for visitors (`KIOSK_ACCESS_CODE`) and daily usage limits (`MAX_VISITS_PER_DAY`, `MAX_TURNS_PER_DAY`). Setup and the Genesys change are in [docs/RENDER.md](docs/RENDER.md).

## Backstage screen

Open `http://localhost:3000/backstage.html` on a second screen (or in a second Chrome window on the same PC) to show what happens under the hood while the avatar talks:

- each visitor question, the guardrail checks it went through (speech check, instant rule screen, safety classifier, answer screen, model safety) with their verdicts and timing, highlighted in red when a check changed what the avatar said;
- each answer, marked as either a fixed approved line or a generated answer, with the knowledge files it most closely matches and how long the first sentence took;
- running totals: questions, share of answers matching approved knowledge, guardrail interventions, and the median time to the first sentence.

The source match is a word-overlap estimate of which file an answer drew on, not proof. The screen only listens; it cannot change the kiosk. It shows the same text the transcript log keeps and nothing more.

## Admin page: switch Ava profiles and edit screen text live

Turn it on with a strong admin password kept in 1Password, the same way as the API keys:

1. In 1Password, create a **Password** item named `Ava admin` and let it generate the password (24+ characters, letters, digits and symbols).
2. In `.env`, point to it instead of typing the password: `ADMIN_PASSWORD=op://<your vault>/Ava admin/password` (right-click the field in 1Password, **Copy Secret Reference**).
3. Start with `op run --env-file=.env -- npm start`. Terminal says `Admin page on http://localhost:3000/admin`. If it says `Admin page off`, the line after it explains why.
4. Open `http://localhost:3000/admin` (from another device on the booth network, use the kiosk computer's address) and sign in; 1Password can fill it in.

- **Profiles.** Each folder in `shows/` is one Ava profile: her persona, knowledge, face, voice, brain and screen text. The sidebar lists them; one is **Live**. **New profile** copies an existing one (persona, knowledge, logo and all) so you can make, say, a CDC-show Ava next to the Genesys one. **Make active** switches every kiosk to the profile you are looking at. The pick is saved in `shows/.active`, so it survives a restart; delete that file to go back to `SHOW` in `.env`.
- **Editing.** Settings are grouped by what they change, most-used first: **Basics** (her name, name on screen, company, event, greeting, demo version), **Screen** (start screen, colors, robot scene, human-avatar header), **Scene layers**, **Face & voice**, **Brain**, **Phone calls**, **Safety** (blocked words, competitors, strikes, idle time), **Spoken lines**, **Persona**, **Knowledge**, **Change log** and the whole **show.json** for everything else. Rarely changed settings sit under **More settings** in their section. Every setting has a **?** beside its name: hover over it, or Tab to it, for a plain-language description of what it controls and what changing it does. A setting that does nothing for this profile (say the portrait headline when the face is the robot scene) is dimmed with the reason under it, and a section that is entirely unused folds up. **Save** checks the profile first and refuses anything the kiosk could not load, naming the problem.
- **Settings check.** Above the tabs, a yellow box lists settings in the profile that contradict each other, as you type: phone calls on without the robot scene, a Genesys brain with no deployment, a phone number typed into the start-screen line instead of `{{phoneNumber}}`, a backup voice of the other gender, accent words missing from the headline, a name on screen that differs from her name, two profiles with the same version number. It never changes anything itself.
- **Versions.** Each profile carries a demo version number and name in its `show.json` (`"version"`, `"versionName"`), set on the **Basics** tab. The human avatar (`demo`) is **Version 1**, the robot scene (`demo-scene`) is **Version 2** and the phone call (`demo-phone`) is **Version 3**. The sidebar lists each profile by its own name (e.g. MassMax, IRS) with its version underneath, and **New profile** gives a copy the next number.
- **Change log and rollback.** Every save is kept as a numbered revision on the version's **Change log** tab, with when it was saved, what changed, and the optional note typed next to **Save**. **Roll back to this** puts the version back the way it was at that revision in one click (show.json, persona and knowledge), goes live at once if the version is live, and is itself logged, so a rollback can be undone the same way. Revisions are kept in `shows/<profile>/.history/` on the kiosk computer (the last 100, not committed to git); hand edits to the files show up in the log at the next save.
- **Live updates.** Saving the live profile, or making another one live, pushes the change to every open kiosk page over its existing connection; nothing restarts or reloads. Text and colors change on screen at once. A kiosk with a visitor keeps its current face, voice and brain until the visitor leaves, then switches; a kiosk with nobody at it switches straight away. Hand edits to the live profile's files are picked up the same way within about two seconds.
- **What stays fixed.** The guardrail layers run the same for every profile. `.env` settings such as `AVA_RENDERER`, `LIVEAVATAR_AVATAR_ID` or `AVA_BRAIN` still win over a profile's own; the admin page lists any that are set. API keys stay in `.env` and are never shown on the page.

**Security.** The admin page stays off unless `ADMIN_PASSWORD` is set and strong: at least 16 characters with three of lowercase, uppercase, digits and symbols (or 24+ characters), not built on a common word, and not an `op://` reference left unfilled because the server was started without `op run`. Signing in starts a session held in an `HttpOnly`, `SameSite=Strict` cookie (also `Secure` when served over HTTPS); the page never stores the password. Every change also needs a per-session CSRF token and must come from the admin page's own origin. Sessions end after 30 minutes idle, 8 hours in all, on **Sign out**, or when the server restarts. Five wrong passwords lock that address out for a minute, doubling with each further miss up to an hour, and 50 misses within an hour from anywhere pause all sign-ins for 15 minutes; lockouts are logged in Terminal. The password is checked in constant time. The kiosk serves plain HTTP, so use the admin page on the booth's own network (or put HTTPS in front of it); don't expose port 3000 to the internet.

## Per-show content

Copy `shows/demo` to `shows/<your-show>` and edit:

- `show.json`: optionally `about`, one line on what the booth covers (the safety classifier uses it to tell on-topic from off-topic questions; default: the company, its products, demos and the event); the LiveAvatar `avatarId` (ignored in sandbox mode), the Deepgram `voice` (any [Aura-2 voice](https://developers.deepgram.com/docs/tts-models), default `aura-2-orpheus-en`), names, greeting, suggested questions, product keyterms for speech recognition, blocked terms, competitors, idle timeout, strike limit, and every canned line.
- `show.json` `"screen"`: what the kiosk shows above the avatar. `headline` (e.g. `"Meet AVA"`), `accentText` (the words drawn in `accentColor`), `logo` (an image in `shows/<your-show>/assets/`, e.g. `"logo.svg"`, or an https URL), `logoText` (shown when there is no logo image), `subtitle` (optional smaller line), `backgroundColor`, `waveColor` (the sound wave under the transcript) `videoFit` (`"cover"` fills the frame, `"contain"` shows the whole video) and `avaName` and `visitorName` (the names on each transcript line; default the avatar's name and "You"), `avatarShare` (how much of the height under the header the avatar gets, 0.3 to 0.8, default 0.6; the transcript gets the rest). Text may use `{{avatarName}}`, `{{company}}` and `{{eventName}}`. `startPrompt` and `startButton` are the line and button on the start screen. Edits to the active profile's files go live within a couple of seconds with no restart or page reload (see [Admin page](#admin-page-switch-ava-profiles-and-edit-screen-text-live)). The kiosk page is laid out for a portrait screen (e.g. 1080 x 1920, full screen); on a landscape screen it shows as a centered portrait column. The live transcript under the avatar shows the visitor's words as they are recognized and Ava's words as she says them.
- `persona.md`: how the host speaks and stays in character. `{{avatarName}}`, `{{company}}`, `{{eventName}}` and `{{competitors}}` are filled in from `show.json`.
- `knowledge.md` and the `knowledge/` folder: the only facts the avatar may answer from. Drop plain-text or Markdown files (`.md`, `.txt`) into `knowledge/`, one topic per file if you like; every file is loaded in name order when the server starts. Convert PDFs, slides and web pages to text first, and keep the total to what a booth host needs (the server warns above about 400,000 characters). If a visitor asks something the files don't cover, the avatar says it isn't sure and offers a booth teammate. The demo show uses a summary of the public genesys.com site (October 2026); each file names its source page.

## Genesys AVA as the brain (optional)

A show can take its answers from a Genesys Cloud Agentic Virtual Agent (AVA) instead of Claude. Everything else stays the same: Deepgram listens, our guardrails screen the question and every sentence of the answer, and ElevenLabs and LiveAvatar speak it.

- The server opens a guest chat on a Genesys **Web Messaging** deployment for each visitor and sends the screened question. The deployment's inbound message flow hands it to a digital bot flow that calls the AVA, and the AVA's reply comes back on the same chat. When the visit ends, the chat is dropped and the next visitor gets a new one.
- The visitor's chat opens when they tap Start, and each question goes to Genesys at once, while the safety classifier checks it. A flagged question is never answered aloud (Ava says her deflection line instead), but Genesys does see it. Set `"waitForScreening": true` to hold every question until the classifier passes it, so flagged questions never leave the booth; that adds 1-3 seconds per answer.
- **The AVA does the talking.** When the visitor taps Start, the app sends the bot a quiet "Hello" (`warmUpText`) and Ava speaks the AVA's whole welcome, word for word, as her greeting. The show's `greeting` and `suggestedQuestions` are not used. The buttons under the transcript are the AVA's own quick replies (and card buttons), updated after every answer, and hidden when the AVA sends none. So the avatar's name, greeting, questions and answers are all set in the AVA; `show.json` only sets the text on the screen. If the AVA sends no welcome, Ava stays quiet until the visitor speaks, and Terminal says so.
- Only safety lines are still the app's own: what Ava says when she didn't hear, when a question is deflected by the guardrails, or when an answer fails a check (`cannedLines`). They are kept neutral so they fit any AVA.
- If the AVA has not started answering within `replyTimeoutMs` (default 10 seconds), or Genesys errors, Claude answers that turn instead, from the show's `persona.md` and knowledge. The backstage screen shows which brain answered.
- The AVA's replies arrive as whole chat messages rather than word by word, so expect Ava to start talking later than with Claude.

To turn it on, set this in `shows/<show>/show.json` (or `AVA_BRAIN`, `GENESYS_REGION`, `GENESYS_DEPLOYMENT_ID` and `GENESYS_ORIGIN` in `.env`):

```json
"brain": "genesys",
"genesys": {
  "region": "mypurecloud.com",
  "deploymentId": "<Messenger deployment ID>",
  "origin": "",
  "replyTimeoutMs": 10000,
  "waitForScreening": false,
  "warmUpText": "Hello"
}
```

`region` is your org's domain (the part after `apps.` in the Genesys Cloud address you log in at, e.g. `usw2.pure.cloud`). `origin` is only needed if the deployment restricts domains: set it to one of the allowed domains, e.g. `https://booth.example.com`. Nothing here is a password; the deployment ID is the only key, so keep domain restriction or a short session lifetime on in Genesys.

Check the connection without the avatar: `npm run genesys:check -- "What is Genesys Cloud?"` prints the AVA's answer and how long it took.

## Using your own avatar

Sandbox mode only allows LiveAvatar's sample avatar. To show your own host:

1. In the LiveAvatar dashboard, create a custom avatar. An **image avatar** needs one photo of the person (no consent recording); a **video avatar** needs about two minutes of footage plus a consent recording from the person filmed. Use a photo or footage you have the rights to, and get branded clothing from your own brand team rather than generating logos.
2. Copy the new avatar's ID into `"avatarId"` in `shows/<show>/show.json`.
3. Set `LIVEAVATAR_SANDBOX=false` in `.env` and restart. The server log prints which avatar it is using.

The avatar's voice comes from ElevenLabs when `ELEVENLABS_API_KEY` is set (`"elevenLabsVoiceId"` in `show.json`, default "Brian"), otherwise from Deepgram (`"voice"`). Pick a voice that suits the person; any voice in your ElevenLabs voice library works, including a licensed clone of the presenter. On the admin page's Ava tab, **ElevenLabs voice** lists named female and male voices (or Other for any voice ID), and **Play** speaks a short sample in that voice before you save; set the Deepgram backup to a voice of the same gender. If ElevenLabs fails or is slow, that line is spoken with the Deepgram voice instead, and after three failures in a row the kiosk stays on Deepgram for a minute before trying again, so the avatar never goes silent.

## Comparing faces: LiveAvatar or Anam

The face is swappable. Both options only draw the avatar and lip-sync it to the audio we send, so the brain, guardrails and ElevenLabs voice stay exactly the same, and a side-by-side test compares the faces alone.

| | LiveAvatar (default) | Anam |
| --- | --- | --- |
| Mode | LITE ("Avatar Only") | Audio passthrough |
| Key | `LIVEAVATAR_API_KEY` | `ANAM_API_KEY` |
| Avatar | `"avatarId"` in `show.json` | `"anamAvatarId"` in `show.json` |

To try Anam:

1. In [Anam Lab](https://lab.anam.ai), create an API key and pick a stock avatar or create a custom one from footage you have the rights to. Copy its avatar ID.
2. Put the ID in `"anamAvatarId"` in `shows/<show>/show.json` and `ANAM_API_KEY` in `.env`.
3. Set `"renderer": "anam"` in `show.json`, or start with `AVA_RENDERER=anam npm start` for a quick comparison. The server log's `FACE:` line says which face is running.

For a fair test, run each face with the same questions and watch for three things: how natural the mouth and head look, how long the first words take after you let go of the button (the backstage screen shows it), and whether cutting in stops the avatar cleanly.

Anam has no "finished speaking" event for passthrough audio, so the kiosk estimates it from the audio length. LiveAvatar's prewarm and sandbox settings don't apply to Anam.

## Image scene: no face, the words type into speech bubbles

`AVA_RENDERER=image` (or `"renderer": "image"` in `show.json`) shows one landscape picture full screen instead of an avatar: the AVA virtual agent on the left, a contact-center agent in the middle and a caller on the right. The AVA's words type into the robot's speech bubble in time with its voice, and the visitor's words type into the caller's bubble as Deepgram hears them. Each new turn replaces the bubble's text, and long replies shrink to fit. Everything else is unchanged: the Genesys AVA (or Claude) answers, ElevenLabs speaks, the same guardrails apply. No LiveAvatar or Anam key is needed, and the kiosk page plays the voice itself.

```bash
AVA_RENDERER=image npm start
```

Use a landscape screen. The built-in picture is `public/ava-scene.jpg` (its bubbles are blank).

The bubbles' headings come from `show.json`, so each demo can name its own virtual agent. By default the robot's bubble says "AVA – Virtual Agent", built from the show's `"screen": { "avaName": ... }`, and the caller's says "Caller". To change them, set `"avaTitle"` and `"callerTitle"` under `"scene"`, for example:

```json
"screen": {
  "avaName": "Nova",
  "scene": { "avaTitle": "{{avaName}} – Virtual Agent", "callerTitle": "Caller" }
}
```

`{{avaName}}` is replaced with `screen.avaName` and `{{avatarName}}` with the show's `avatarName`. Long headings shrink to fit the bubble. For a separate demo, copy `shows/demo` to `shows/<name>`, edit its `show.json`, and start with `SHOW=<name>`. To use your own, put it in `shows/<show>/assets/` and set `"screen": { "scene": { "image": "my-scene.png" } }`. The bubbles' blank areas are set in percent of the picture under `"scene"` as `"avaBox"` and `"callerBox"` (`left`, `top`, `width`, `height`), with `"aspectRatio"` (width / height), `"fontSize"` (largest text, percent of the picture's width), `"avaColor"`, `"callerColor"` and `"idleText"` (what the AVA's bubble says before Start). Screen settings are re-read on every page load, so reload the page after an edit.

The glowing sound wave between the agent and the caller moves with the sound: it jumps with AVA's voice as it plays and with the visitor's microphone while they hold to talk, and rests calmly otherwise. The built-in picture has its own bars painted out so the animated ones replace them. With your own picture, set `"wave"` under `"scene"` (`left`, `top`, `width`, `height` in percent, resting `bars` heights, `spacing`, `barWidth`, `color`, `glowColor`), or `"wave": { "enabled": false }` to turn it off.

The robot has a mouth drawn over the picture: a recessed speaker slot with a row of light segments. It never changes shape; while AVA speaks, the segments blink with each syllable of the voice (louder sounds light more of them, from the center out), and at rest they glow faintly. Move or resize it with `"mouth"` under `"scene"` (`left`, `top`, `width`, `height` in percent, `size`, `color`, `glowColor`), or turn it off with `"mouth": { "enabled": false }`.

### Tailor the scene to an agency (Scene layers)

The admin page's **Scene layers** tab swaps parts of the scene for an agency's own, live on the kiosks:

| Layer | What it changes | Notes |
|---|---|---|
| Bot name on screen | The heading over AVA's bubble ("Buckeye – Virtual Agent") | Same setting as `screen.avaName`. Also on the Basics tab as **Name on screen**. The name AVA speaks is **Her name** on the Basics tab. |
| TV screen | The picture on the TV behind the agents | By default (`style` "own") the scene's big TV is painted out (`wall`, a gray wall patch with the heads left in front) and a smaller 16:9 TV with its own frame hangs at `ownBox`, where no head, plant or speech bubble overlaps any part of it; the Size, Wider, Left/right and Up/down sliders keep it there. Untick "Smaller TV that nothing overlaps" (`style` "scene") to put the picture on the scene's own big TV instead, where a scene-wide `matte` keeps the heads and bubbles in front. Any picture fits: one with plain edges (a logo on a banner) is shown whole on its own background color (`fit` contain, `color`), a photo fills the screen (`fit` cover); `zoom`, `x` and `y` size and move it, and `softness` blurs it to match the out-of-focus room. Best shape: 16:9, 1600 × 900 px; the card has a downloadable template. |
| Agent's headset logo | The logo on the live agent's ear cup | Painted on an ear-cup-colored disc so the old logo does not show around it. A square logo works best. |
| The bot | Replaces the orange robot, e.g. with an agency mascot | Use a PNG with a transparent background (the page warns if it has none). The robot is removed from the background and the mascot takes its place at its size, showing from about the middle up behind the laptop, mirrored if it faces left so it faces the agent ("Mirror it" and "Shows from the top" change this). The light mouth follows it (drag the Mouth box onto its face, or turn it off). |

Almost any picture works for the headset logo and the bot: when a picture has no real transparent background (a JPG, or a logo on white or on a painted checkerboard), the admin page removes the plain background in the browser before uploading, and trims the empty edges. Each card's **Best picture for this** lists sizes and formats. Upload a picture for a layer (or try the example), drag it into place on the preview and resize it from the corner (arrow keys nudge), then **Save**. A layer with no picture leaves the scene exactly as it was, so **Back to the robot** / **Back to the scene's own**, or a rollback in the Change log, returns the original scene. Both built-in scenes (`robot` and `irs-example`) support the layers in the same places.

Uploads go to `shows/<profile>/assets/uploads/`, named by their content, and are never overwritten or deleted, so rolling back always finds its pictures. That folder is not committed to git; copy it with the profile to move a tailored demo to another PC. In `show.json` the settings are under `"screen": { "scene": { "layers": { "tv", "headsetLogo", "bot" } } }`, each with an `image` (a file in assets/, a `/` path under public/, or an https link) and a `box` in percent of the picture.

The robot-free backgrounds, laptop cut-outs and TV masks in `public/scene-layers/` were made from the two built-in pictures by `scripts/scene-layers/build_layers.py` (LaMa inpainting); see that folder to rebuild them for a new scene.

## Licensing for shows

Use a paid ElevenLabs plan for any show or recorded demo. Audio made on the free plan has no commercial rights, even after upgrading, so the server prints a `PLAN CHECK` warning at startup when the key is on the free plan. For a cloned presenter voice, get the presenter's written consent and use ElevenLabs' professional voice cloning on a plan that includes it.

## Develop

```bash
npm test          # unit tests for chunking, guardrails and the conversation flow
npm run typecheck
npm run dev       # rebuilds the client, restarts the server on change
```

## Versions and releases

The version lives in `package.json` and each release is listed in [CHANGELOG.md](CHANGELOG.md). To see which build a kiosk is running, look at the first line in Terminal (`Ava v0.1.0 (a1b2c3d)`), the top bar of the admin page, or open `http://localhost:3000/api/version`. "modified" after the commit means the kiosk has local edits that are not committed.

To cut a release from an up-to-date `main`:

1. Move the notes under **Unreleased** in `CHANGELOG.md` to a new version heading and commit.
2. `npm version minor` (a new feature) or `npm version patch` (a fix). This bumps `package.json`, commits, and tags `vX.Y.Z`.
3. `git push --follow-tags`, then make a GitHub release from the tag if you want one.

If you copy the app to a kiosk without its `.git` folder, set `APP_COMMIT` in `.env` so the build still shows its commit.

## Known gaps in this pilot

- The Anam face is built from Anam's SDK types and docs but not yet tested against a live Anam account; the cloud test environment can't reach api.anam.ai.
- Not yet tested end to end against live LiveAvatar and Deepgram accounts. First thing to check: whether sentence-by-sentence `repeatAudio` calls queue cleanly on the avatar or need to be merged into one utterance.
- Push-to-talk only; hands-free voice detection and camera-based presence come later.
- No offline mode yet: if the network drops, the page shows a "taking a break" message.
- The first sentence takes about 2.5 seconds in a cloud test (October 2026): about 0.8 s classifier head start, about 1 s for Claude's first words, and the rest for text-to-speech. The first spoken chunk now ends at a clause break when the opening sentence is long, which roughly halved the wait. With ElevenLabs on, a line is voiced in about 0.4 to 0.7 s instead of Deepgram's 2 to 3 s, and the first sentence lands in about 1.6 to 3 s, most of it the classifier head start and Claude.
- No admin page or dashboard yet; content is edited in `shows/` and logs are JSONL files.
