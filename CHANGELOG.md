# Changelog

What changed in each release of the Ava booth kiosk code. The build version lives in `package.json` and shows as "Build v0.1.0" in Terminal at startup, at `/api/version`, and on the admin page. It is separate from the demo versions (Version 1 human avatar, Version 2 robot scene), whose own edits are logged on the admin page's **Change log** tab.

Versions follow [semantic versioning](https://semver.org/): while we are on 0.x, a **minor** bump (0.2.0) is a new feature or profile change worth noting at a show, and a **patch** bump (0.1.1) is a fix.

## [Unreleased]

### Fixed
- Version 3: between calls, the area behind the IRIS bubble now shows the office from Chad's clean picture of it (`public/scene-layers/office-clean-ref.jpg`, lined up on the scene), instead of a frosted, blurred rectangle; behind the Taxpayer bubble the window and its leaves are the photo's own, sharp (`scripts/scene-layers/bubble_refill.py`).
- Version 3: the tan wall the TV hangs on now stands in front of the window glass on its left, with a crisp left edge and a soft shadow on the glass, instead of blurring into it (`scripts/scene-layers/tv_wall.py`).

### Changed
- Version 3 (and later) always shows the smaller framed TV, whether phone calls are on or off. With no TV picture set it shows the Genesys logo (`public/scene-layers/genesys-tv.jpg`, from Genesys's Spark design system); a picture set on the Scene layers tab still wins. Versions 1 and 2 are unchanged.

### Fixed
- Version 3: the painted-out AVA bubble between calls is no longer a dark smudge; it continues the bright glass wall (`scripts/scene-layers/bubble_refill.py`).
- Version 3: the painted-out bubbles between calls blend into the picture with no faint rectangle (the cover is evened out to meet the picture at its edge).
- The Taxpayer bubble stays whole: the TV wall leaves the painted bubble where it crosses the divider.
- The wall that paints out the scene's big TV no longer covers the glowing diagonal line, and now reaches the line so no blue edge of the old TV is left (`scripts/scene-layers/tv_wall.py`, `tv.wallBox` default widened).
- Version 3: the empty dark bar at the bottom of the scene no longer shows during a call (or on the start screen with the call box switched off).

### Added
- Version 3: the scene's speech bubbles show only during a call and fade out between calls (admin page, Ava tab: **Speech bubbles only during a call**, `phone.bubblesOnlyInCall`, on by default). The built-in robot and IRS pictures come with bubble covers (`public/scene-layers/*-bubble-cover.webp`, made with `scripts/scene-layers/bubble_cover.py`); a custom picture can set `screen.scene.bubbleCover`.
- Version 3: switch on the admin page's Ava tab (**Show the "Call … from your phone" box**, `phone.showCallBox`, on by default) hides or shows the start screen's phone-number box. Kiosks update when you save, also on Render; the change log records it and rollback restores it.
- Hosting on Render (`render.yaml`, docs/RENDER.md): one HTTPS address for the kiosk, admin page, backstage screen and Version 3 calls (`PHONE_PORT=same` takes calls on the kiosk's port). `SHOWS_DIR` keeps profiles, uploaded pictures and the change log on a persistent disk (repo profiles are copied in once, never overwritten). `KIOSK_ACCESS_CODE` asks remote visitors for a code before the kiosk or backstage page opens. `MAX_VISITS_PER_DAY` and `MAX_TURNS_PER_DAY` cap daily use; once reached the kiosk says Ava is resting and calls are hung up. None of these change a local booth run unless set.
- `genesys.claudeBackup` (admin page, Ava tab: **Claude answers if the AVA doesn't**). On by default, as before. Off: when the Genesys AVA fails, is slow or sends nothing, Ava stays quiet for that turn instead of Claude answering, so a scripted AVA demo (e.g. one with made-up account data) is never contradicted by Claude.
- Version 3, phone calls (`shows/demo-phone`): Version 2's robot scene, but visitors phone a Genesys Cloud number from their own mobile instead of using the kiosk's mic. The number's call flow hands the call to the app with the Audio Connector (on its own port, `PHONE_PORT`, default `PORT` + 1, for ngrok), Ava answers with the same AVA brain, Claude backup, guardrails and ElevenLabs voice, and the kiosk shows the call on the scene with no sound. Settings are under `"phone"` in show.json and on the admin page's Ava tab; Version 1 and 2 are unchanged. Setup in docs/PHONE.md; `npm run phone:test-call` makes a pretend call. This replaces the separate `npm run phone` line from the unmerged PR #7.
- Image scene presets: `screen.scene.preset` picks the original `robot` scene (still the default) or an `irs-example` scene for demos, with its bubbles, wave and mouth already placed. Switch it on the admin page's Look tab; switching back restores the robot scene.
- Sound wave styles for the image scene, `screen.scene.wave.style`: `bars` (as before), `line` (a call line between AVA and the caller that ripples toward the listener, tinted by who is talking) and `speakers` (a small wave in each bubble's heading for whoever is talking). Add `?previewWave=ava` or `?previewWave=caller` to the kiosk address to see a style without a visit.

- Scene layers for the image scene, on the admin page's new **Scene layers** tab: upload an agency's TV picture, the live agent's headset logo and a bot (e.g. a mascot with a transparent background, which stands behind the laptop with the light mouth following it), set the bot's name on screen, and drag each into place on a live preview. Saving puts it on the kiosks, the change log names each layer change, and rollback restores it. With no pictures set, both scenes are unchanged.

- The `speakers` sound wave now sits at the left of each bubble's heading, in place of the painted icon (AVA's bars, the caller's phone), at the size of AVA's icon. It rests in the icon's shape and moves while that side talks. Nothing is drawn to the right of the headings anymore.

- Scene layers: pictures without a real transparent background (a JPG, or a logo on white or on a painted checkerboard) get their plain background removed automatically on upload for the headset logo and the bot, with a "Remove its background" button for a picture already in use. Each layer card lists what makes a good picture, and the bot has Size, Left/right and Up/down sliders. A custom bot's light mouth is now off until it is placed, and sits behind the laptop like the bot.

- Scene layers: a custom bot now sits like the robot. Only its top part shows (from about the middle up, the rest behind the desk), sized to the robot, and a mascot that faces left is mirrored to face the agent. The bot card has "Mirror it" and "Shows from the top" to change either.

- Scene layers: any picture now fits the TV screen. On upload, a picture with plain edges (a logo on a solid banner) is shown whole and the rest of the screen is filled with its own background color; a photo fills the screen. The TV card has "Show all of it" / "Fill the screen", Size, Left/right and Up/down sliders that move the picture live on the preview, "Match the picture's background color", plain guidance on size and shape, and a downloadable 1600 × 800 template (`public/scene-layers/tv-template.png`, drawn by `scripts/scene-layers/tv_template.py`). A Mass. DOR banner is included as a sample.

- Scene layers: the TV can be made bigger or moved, and the agents' heads, the plant and the painted speech bubbles stay in front of it. Each built-in scene has a scene-wide TV matte (`screen.scene.layers.tv.matte`, `public/scene-layers/*-tv-matte.png`, drawn by `scripts/scene-layers/tv_matte.py`) that stays lined up with the scene wherever the box goes; before, the screen-sized mask stretched with the box and slid off the heads. The TV card has Size, Wider, Left/right and Up/down sliders for the screen and "Put it back on the TV", separate from the sliders for the picture on it.

- Scene layers: a TV picture now goes on a smaller 16:9 TV of its own that nothing overlaps (`screen.scene.layers.tv.style` "own", the default). The scene's big TV is painted out with a wall patch (`public/scene-layers/{robot,irs}-tv-wall.webp`, drawn by `scripts/scene-layers/tv_wall.py`) and the new TV, with a frame and a soft shadow, hangs at `ownBox`. The screen sliders keep it inside the clear part of the wall. Untick "Smaller TV that nothing overlaps" for the old behavior. The TV template is now 1600 × 900.

## [0.1.0] - 2026-11-30

First tagged release: everything merged to `main` from the pilot PRs.

### Added
- Booth kiosk with a hosted avatar face (HeyGen LiveAvatar by default, Anam as a second face), a Claude brain, and layered guardrails (#1, #4).
- ElevenLabs voice with a Deepgram fallback, and a check that warns when ElevenLabs is on the free plan (#4).
- Optional Genesys AVA brain with Claude as the backup, and `GENESYS_ORIGIN` for domain-restricted deployments (#4, #5).
- Backstage screen that shows what Ava is doing live (#4).
- Kiosk layout from the booth mockup: show header, avatar, and a chat-style transcript (#6).
- Image scene: a robot scene where the conversation types into speech bubbles instead of an avatar face (#9).
- Admin page to switch Ava profiles and edit screen text live, with hardened sign-in (#10).
- `demo-scene` profile next to the human-avatar `demo` profile (#11).
- Demo versions on the admin page: the human avatar is Version 1 and the robot scene is Version 2.
- A change log for each version on the admin page, with one-click rollback to any saved revision.
- Version shown at startup, at `/api/version` (also `/api/health`), and on the admin page.

### Changed
- The kiosk shows the HeyGen LiveAvatar face by default again (#8).

[Unreleased]: https://github.com/jchadcole/avatarava/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/jchadcole/avatarava/releases/tag/v0.1.0
