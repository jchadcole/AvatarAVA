# Version 3: visitors phone Ava from their own mobile

Version 3 is Version 2 (the robot scene) with one change: visitors don't use the
kiosk's microphone. They dial a Genesys Cloud number from their own phone and
talk to Ava there, and the kiosk screen shows the call: their words type into
the caller's bubble, Ava's into the robot's, and the robot's mouth and the sound
wave move as each side talks. The kiosk itself plays no sound, so Ava is never
heard twice and the booth noise stays out of the call.

Everything behind the call is the kiosk's own: the Genesys AVA writes the answers
(over the same "Ava Booth Kiosk" Web Messaging deployment as Version 2), Claude
answers if the AVA fails or is slow, the same guardrails screen every question
and answer, ElevenLabs is the voice (Deepgram if ElevenLabs fails), and Deepgram
listens.

Version 1 and Version 2 are unchanged. Version 3 is the `demo-phone` profile;
make it live on the admin page (or `SHOW=demo-phone` in `.env`). When another
version is live, calls are answered with a hang-up and Terminal says why.

## How a call flows

```
Visitor's mobile ──> Genesys Cloud number (GenesysSC12 org) ──> Architect inbound call flow
                                                                 └─ "Call Audio Connector" action
                                                                      │  WebSocket (AudioHook v2): caller audio in,
                                                                      │  Ava's audio out, PCMU 8 kHz
                                                                      ▼
                                                ngrok (public wss:// address) ──> npm start on your Mac (phone port 3101)
                                                                                     │
        Deepgram listens (one stream for the whole call; a 400 ms pause ends a sentence)
        Same Conversation as the kiosk: precheck, pattern screen, classifier, Genesys AVA
        (Claude backup), per-sentence output screen, canned lines, strikes
        ElevenLabs voices each sentence (Deepgram backup) and it goes down the line as it plays
        The kiosk page gets the same words and audio levels and shows them on the robot scene (muted)
```

- **The start screen** shows "Call {number} from your phone to talk to AVA" in place of the Start button. Set the number on the admin page (Phone calls tab, **Number visitors call**).
- **One call on screen at a time.** If a second person calls while the first is on, both talk to Ava, but the screen stays with the first call.
- **Talking over Ava** stops her mid-sentence (two words or more, so a cough doesn't), and she answers what the caller said.
- **Hanging up:** after 40 seconds of silence, 10 minutes on the line, or repeated abuse, Ava says goodbye and ends the call. Staff can also end the call shown on screen with the usual reset (tap the top-left corner three times).
- **Lines that mention the screen or the booth** ("tap one of the options") have phone wording under `"phone"` in `shows/demo-phone/show.json`.
- **Backstage screen, change log and rollback** work as for the other versions.
- **Logs** go to the same `logs/YYYY-MM-DD.jsonl`, marked `"kiosk": "phone …1234"` (last four digits of the caller's number only).

## What you need

| | What | Cost |
| --- | --- | --- |
| Genesys Cloud (GenesysSC12) | A phone number, the **Audio Connector** integration, and Architect access | Genesys bills Audio Connector by the minute while a call is connected to it; check your org's price sheet |
| ngrok | Free account with a free static domain, to give Genesys a public `wss://` address for your Mac | Free |
| Everything else | The keys you already use (Deepgram, ElevenLabs, Anthropic) | Same as the kiosk, per minute of talk |

Genesys only connects to a `wss://` address with a certificate from a public authority; ngrok's address has one.

## Mac Terminal steps

### 1. Get Version 3

```bash
cd ~/genesys-ava-sdd/AvatarAVA
git fetch origin
git checkout main && git pull    # once the PR is merged; until then: git checkout claude/project-thread-47iv1h
npm install
```

### 2. Make the key Genesys will use to connect

```bash
echo "AUDIO_CONNECTOR_API_KEY=$(openssl rand -hex 24)" >> .env
grep AUDIO_CONNECTOR_API_KEY .env
```

Copy the value after the `=`; you paste it into Genesys in step 5. (If you keep secrets in 1Password, store it there and put its `op://` reference in `.env` instead.)

### 3. Try a pretend call first (no Genesys needed)

Make Version 3 live (admin page **Make active**, or `SHOW=demo-phone` in `.env`), then in Terminal window 1:

```bash
op run --env-file=.env -- npm start
```

Open the kiosk at http://localhost:3100. Then in Terminal window 2:

```bash
op run --env-file=.env -- npm run phone:test-call
open "$(ls -t logs/phone-test-*.wav | head -1)"
```

The kiosk shows the pretend call while it runs. The test connects the way
Genesys does, asks "What is Genesys Cloud?" and then tries a prompt injection,
prints how long Ava took to start answering each one, and saves what Ava said
as a .wav file you can play. Ask your own questions with
`npm run phone:test-call -- "First question" "Second question"`.

(Not using 1Password? Drop the `op run --env-file=.env --` part.)

### 4. Give your Mac a public address with ngrok (one time)

1. Sign up at https://ngrok.com (free), then in the ngrok dashboard open **Domains** and claim your free static domain, something like `ava-chad.ngrok-free.app`.
2. In Terminal:

```bash
brew install ngrok
ngrok config add-authtoken PASTE_YOUR_NGROK_AUTHTOKEN
```

Each time you run Version 3, run this in its own Terminal window, next to the one running `npm start`:

```bash
caffeinate -i ngrok http --url=ava-chad.ngrok-free.app 3101
```

`caffeinate -i` stops the Mac from sleeping while the line is up. Calls come in
on their own port (3101, one above `PORT`), which answers nothing but the phone
line, so ngrok never exposes the kiosk or the admin page. Calls without the API
key are refused.

### 5. Genesys Cloud setup (one time, in the GenesysSC12 org at apps.mypurecloud.com)

1. **Admin > Integrations > + Integrations**, search for **Audio Connector**, and install it. Name it "Ava phone line".
2. **Configuration > Properties**: set **Base Connection URI** to `wss://ava-chad.ngrok-free.app/audio-connector` (your ngrok domain).
3. **Configuration > Credentials**: enter the API key from step 2. Leave the client secret empty. Save, then set the integration to **Active**.
4. **Architect**: create an **Inbound Call Flow** named "Ava phone line". In its starting task, add **Toolbox > Bot > Call Audio Connector**, pick the "Ava phone line" integration, and set **Connector ID** to `ava`. After it, add a **Disconnect** action. Publish the flow.
5. **Admin > Telephony > Phone Numbers**: get or pick a number, then in **Admin > Routing > Call Routing** send that number to the new flow.
6. Put the number on the admin page (Phone calls tab, **Number visitors call**) and call it.

Menu names can differ slightly between Genesys Cloud versions; the help
article "Audio Connector overview" has the current steps.

## Settings

`.env`:

| Variable | Purpose |
| --- | --- |
| `AUDIO_CONNECTOR_API_KEY` | Required for calls. The API key Genesys sends; any connection without it is refused |
| `PHONE_PORT` | Port for calls only (default one above `PORT`, so 3101 with `PORT=3100`). Point ngrok here |
| `PHONE_ALLOWED_CALLERS` | Optional comma-separated list of caller numbers that may reach Ava; others are hung up on |
| `PHONE_ALLOW_NO_KEY` | `true` accepts connections with no key. Local tests only |

`"phone"` in `shows/<profile>/show.json` (the main ones are on the admin page's Phone calls tab):

| Setting | Default | Purpose |
| --- | --- | --- |
| `enabled` | false | Turns the profile into a phone version: no Start or talk button, calls shown on the scene. Needs `"renderer": "image"` |
| `phoneNumber` | "" | The number on the start screen (`{{phoneNumber}}` in screen text) |
| `cannedLines` | show.json's | Phone wording for any canned line; the rest come from show.json |
| `greeting` | show.json's | Only used when the brain is Claude; the AVA greets callers itself |
| `idleResetSeconds` | show.json's | Silence before Ava says goodbye and hangs up |
| `maxCallMinutes` | 10 | Longest call, to cap cost |
| `bargeIn` | true | Whether talking over Ava stops her |
| `bargeInMinWords` | 2 | Words needed over Ava before she stops |
| `endpointingMs` | 400 | Pause that ends a caller's sentence. Lower answers sooner but can cut slow talkers off |

To make a phone version of another profile (your IRS one, say), use **New profile** on the admin page to copy it, then on the new profile's Face & voice tab set **Face** to Robot scene picture (`image`), and on its Phone calls tab turn **Phone calls** On.

**Claude backup.** If the AVA fails, is slow or sends nothing (for example after it has ended its own conversation), Claude answers that turn. Claude only knows the booth's knowledge files, so with an AVA that plays a scripted scenario (made-up account or refund details) it may contradict the AVA and say the details aren't real. To prevent that, set **Claude answers if the AVA doesn't** to Off on the Brain tab (`"genesys": {"claudeBackup": false}`); Ava then stays quiet for that turn.

## Not verified yet

The pretend call (step 3) has been run end to end, with the kiosk page showing
it. The Genesys side has not been connected yet: the message format follows
Genesys's AudioHook protocol (open, opened, ping, pong, close, closed,
disconnect, and a `barge_in` event to drop Ava's queued audio), taken from
Genesys's reference implementation and Pipecat's Genesys integration, not from a
live Genesys call. If the first real call fails, the Terminal running
`npm start` prints lines starting with `AUDIO CONNECTOR` or `PHONE:` that say why.

Genesys can also sign each connection with a client secret (HTTP message
signatures). This version checks the API key only, so leave the client secret
empty.
