# Hosting Ava on Render

This puts the kiosk, the admin page, the backstage screen and the Version 3 phone line on one HTTPS address, such as `https://avatar-ava.onrender.com`, so people who aren't at the booth can try Ava. It replaces running `npm start` on a Mac with ngrok and 1Password; a booth Mac can still run it the old way.

```
Remote visitor's browser ──HTTPS──> Render web service "avatar-ava" (one port)
                                     ├── /                 kiosk (asks for the access code first)
                                     ├── /backstage.html   backstage screen (same code)
                                     ├── /admin            admin page (its own password)
                                     ├── /ws               kiosk audio and captions
                                     └── /audio-connector  Version 3 calls from Genesys (X-API-KEY)
                                     Persistent disk /var/data: shows/, logs/, usage.json
```

## What it costs

| Item | Plan | Price |
| --- | --- | --- |
| Web service | **Starter** (512 MB, always on). The free plan can't have a disk and sleeps after 15 idle minutes, which would drop calls and wipe admin edits. | about $7 a month |
| Persistent disk | 1 GB | about $0.25 a month |

Claude, ElevenLabs, Deepgram (and LiveAvatar or Anam for Version 1) are billed by use, as at a show. The daily limits below cap that.

## One-time setup

1. Merge this branch to `main`.
2. In Render: **New > Blueprint**, pick the `jchadcole/avatarava` repository, branch `main`. Render reads `render.yaml` and shows the `avatar-ava` service with its disk.
3. Render asks for the secret values. Paste them from 1Password; they are stored only in Render, never in the repo.

   | Variable | Needed for | Notes |
   | --- | --- | --- |
   | `ANTHROPIC_API_KEY` | All versions | Claude brain and guardrails |
   | `DEEPGRAM_API_KEY` | All versions | Speech-to-text, backup voice |
   | `ELEVENLABS_API_KEY` | All versions | Main voice (paid plan for commercial rights) |
   | `ADMIN_PASSWORD` | Admin page | 16+ characters; empty keeps the admin page off |
   | `KIOSK_ACCESS_CODE` | Remote visitors | The code you give people, 8+ characters. Several codes can be comma separated (one per group), and changing them signs everyone out |
   | `AUDIO_CONNECTOR_API_KEY` | Version 3 | The same value as in the Genesys Audio Connector integration's credentials |
   | `LIVEAVATAR_API_KEY`, `ANAM_API_KEY` | Version 1 only | Leave blank for the robot scene |
   | `PHONE_ALLOWED_CALLERS` | Version 3, optional | Only these numbers reach Ava |

4. **Apply**. The first build takes a few minutes. When it's live, open `https://<your service>.onrender.com/api/health`; it shows the build and the active profile.

The non-secret settings (models, limits, time zone) are in `render.yaml` and can be changed in the service's **Environment** tab; a change there restarts the service.

## Using it

- **Kiosk:** `https://<your service>.onrender.com/`. Visitors type the access code once; the browser remembers it for 14 days (`KIOSK_ACCESS_DAYS`). The page is HTTPS, so the browser will ask for the microphone the first time they hold to talk.
- **Admin page:** `https://<your service>.onrender.com/admin`, with `ADMIN_PASSWORD`. Profile switches, Look and Scene layers edits, uploaded pictures and the change log are saved on the disk and survive deploys.
- **Backstage screen:** `/backstage.html`, same access code as the kiosk.

### Daily limits

`MAX_VISITS_PER_DAY` (default 100, kiosk visits plus phone calls) and `MAX_TURNS_PER_DAY` (default 600 questions) reset at midnight in `USAGE_TIME_ZONE`. Once one is reached the kiosk says "Ava has had a busy day and is resting now" and calls are hung up until the next day. `/api/health` shows today's counts. Remove a variable to drop that limit.

## Version 3: point Genesys at Render

In Genesys Cloud Admin > **Integrations > Audio Connector** ("Demo Booth AVA Phone Line"), **Configuration > Properties**: set **Base Connection URI** to

```
wss://<your service>.onrender.com/audio-connector
```

(The service log prints this line at startup.) Keep the same API key. Then make Version 3 (`demo-phone`) live on the admin page and call the number. ngrok is no longer needed; to go back to the Mac, set the URI to `wss://demo-booth-ava.ngrok.app/audio-connector` again.

Render's address is a real `wss://` with a public certificate, which Genesys requires.

## Profiles on the disk

On first start the profiles in the repo's `shows/` are copied to `/var/data/shows`. After that the disk copy is the one Ava uses, and a deploy never overwrites it, so admin edits are safe. Two things follow:

- A profile that exists only on your Mac (such as your local `IRS` profile) isn't on Render. Rebuild it on the admin page (copy `demo-phone` or `demo-scene`, then set its Look and re-upload any layer pictures), or ask for it to be added to the repo.
- If the code later changes a repo profile and you want that version on Render, delete the profile's folder in the service's **Shell** tab (`rm -r /var/data/shows/<name>`) and restart; it is copied in fresh.

## Good to know

- Render runs one instance with a disk, and a deploy restarts it, so a visit or call in progress when you deploy is cut off. Deploy between demos.
- The Genesys Messenger deployment is reached from Render's servers. If the deployment restricts domains, set `GENESYS_ORIGIN` to one of its allowed domains.
- Transcripts are written to `/var/data/logs` as at a show (text only, no audio).
