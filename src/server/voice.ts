import WebSocket from "ws";

/** Text-to-speech that returns raw PCM 16-bit, 24 kHz, mono (what LiveAvatar expects). */
export interface Tts {
  synthesize(text: string, signal?: AbortSignal): Promise<Buffer>;
  /** Which voice produced this audio, when more than one may be in use. */
  voiceOf?(audio: Buffer): string | undefined;
}

/** One push-to-talk utterance streamed to speech-to-text. */
export interface SttSession {
  /** PCM 16-bit, 16 kHz, mono audio from the kiosk mic. */
  write(pcm: Buffer): void;
  /** Ends the utterance and resolves with the final transcript. */
  finish(): Promise<string>;
  close(): void;
}

export interface Stt {
  /** onPartial receives the transcript so far, while the visitor is still talking. */
  open(keyterms: string[], onPartial?: (text: string) => void): SttSession;
}

export class DeepgramTts implements Tts {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async synthesize(text: string, signal?: AbortSignal): Promise<Buffer> {
    const url = new URL("https://api.deepgram.com/v1/speak");
    url.searchParams.set("model", this.model);
    url.searchParams.set("encoding", "linear16");
    url.searchParams.set("sample_rate", "24000");
    url.searchParams.set("container", "none");
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Token ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal,
    });
    if (!res.ok) throw new Error(`Deepgram TTS failed: ${res.status} ${await res.text()}`);
    return Buffer.from(await res.arrayBuffer());
  }
}

/**
 * ElevenLabs voice, via the streaming endpoint so audio starts arriving as soon
 * as it is generated. Returns the same raw PCM 24 kHz the avatar expects.
 */
export class ElevenLabsTts implements Tts {
  constructor(
    private readonly apiKey: string,
    private readonly voiceId: string,
    private readonly model: string,
  ) {}

  async synthesize(text: string, signal?: AbortSignal): Promise<Buffer> {
    const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(this.voiceId)}/stream`);
    url.searchParams.set("output_format", "pcm_24000");
    const res = await fetch(url, {
      method: "POST",
      headers: { "xi-api-key": this.apiKey, "Content-Type": "application/json", Accept: "audio/pcm" },
      body: JSON.stringify({ text, model_id: this.model }),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`ElevenLabs TTS failed: ${res.status} ${await res.text()}`);
    const chunks: Buffer[] = [];
    for await (const chunk of res.body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  }
}

/**
 * Uses the premium voice and falls back to the backup voice whenever it fails
 * or is slow, so the avatar never goes silent. After repeated failures it skips
 * the premium voice for a while instead of paying the timeout on every line.
 */
export class FallbackTts implements Tts {
  private failures = 0;
  private skipUntil = 0;
  private readonly voices = new WeakMap<Buffer, string>();
  /** Why the premium voice last failed, for the startup check. */
  lastError: string | undefined;

  constructor(
    private readonly primary: Tts,
    private readonly backup: Tts,
    private readonly opts: {
      timeoutMs?: number;
      maxFailures?: number;
      cooldownMs?: number;
      now?: () => number;
      primaryName?: string;
      backupName?: string;
    } = {},
  ) {}

  voiceOf(audio: Buffer): string | undefined {
    return this.voices.get(audio);
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<Buffer> {
    const now = this.opts.now ?? Date.now;
    if (now() >= this.skipUntil) {
      const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? 4000);
      try {
        const audio = await this.primary.synthesize(text, signal ? AbortSignal.any([signal, timeout]) : timeout);
        this.failures = 0;
        this.voices.set(audio, this.opts.primaryName ?? "premium");
        return audio;
      } catch (err) {
        if (signal?.aborted) throw err;
        this.lastError = timeout.aborted ? `no audio within ${this.opts.timeoutMs ?? 4000} ms` : String(err);
        console.warn(`Premium voice failed (${this.lastError}); using the backup voice for this line.`);
        if (++this.failures >= (this.opts.maxFailures ?? 3)) {
          this.skipUntil = now() + (this.opts.cooldownMs ?? 60_000);
          this.failures = 0;
          console.warn("Premium voice keeps failing; using the backup voice for the next minute.");
        }
      }
    }
    const audio = await this.backup.synthesize(text, signal);
    this.voices.set(audio, `${this.opts.backupName ?? "backup"} (backup)`);
    return audio;
  }
}

export class DeepgramStt implements Stt {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly language: string,
  ) {}

  open(keyterms: string[], onPartial?: (text: string) => void): SttSession {
    const url = new URL("wss://api.deepgram.com/v1/listen");
    url.searchParams.set("model", this.model);
    url.searchParams.set("language", this.language);
    url.searchParams.set("encoding", "linear16");
    url.searchParams.set("sample_rate", "16000");
    url.searchParams.set("channels", "1");
    url.searchParams.set("smart_format", "true");
    // Interim results let the kiosk show words as they are recognized.
    url.searchParams.set("interim_results", onPartial ? "true" : "false");
    for (const term of keyterms) url.searchParams.append("keyterm", term);

    const socket = new WebSocket(url, { headers: { Authorization: `Token ${this.apiKey}` } });
    const finals: string[] = [];
    const pending: Buffer[] = [];
    let resolveDone: (() => void) | undefined;
    const done = new Promise<void>((resolve) => (resolveDone = resolve));

    socket.on("open", () => {
      for (const chunk of pending.splice(0)) socket.send(chunk);
    });
    socket.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== "Results") return;
      const text: string = msg.channel?.alternatives?.[0]?.transcript ?? "";
      if (msg.is_final && text) finals.push(text);
      if (onPartial && text) onPartial([...finals, msg.is_final ? "" : text].join(" ").trim());
      if (msg.from_finalize) resolveDone?.();
    });
    socket.on("close", () => resolveDone?.());
    socket.on("error", () => resolveDone?.());

    return {
      write(pcm) {
        if (socket.readyState === WebSocket.OPEN) socket.send(pcm);
        else if (socket.readyState === WebSocket.CONNECTING) pending.push(pcm);
      },
      async finish() {
        const send = () => socket.send(JSON.stringify({ type: "Finalize" }));
        if (socket.readyState === WebSocket.OPEN) send();
        else socket.once("open", send);
        // Never leave the visitor waiting on a slow or dropped connection.
        await Promise.race([done, new Promise((r) => setTimeout(r, 2500))]);
        this.close();
        return finals.join(" ").trim();
      },
      close() {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "CloseStream" }));
          socket.close();
        } else if (socket.readyState === WebSocket.CONNECTING) {
          socket.once("open", () => socket.close());
        }
      },
    };
  }
}

/** A continuous transcript of one audio stream, cut into utterances at pauses. */
export interface LiveTranscript {
  /** PCM 16-bit, 16 kHz, mono. */
  write(pcm: Buffer): void;
  close(): void;
}

export interface LiveStt {
  /**
   * onPartial gets the current utterance so far; onUtterance gets each finished
   * utterance once the speaker pauses.
   */
  stream(opts: { keyterms: string[]; onPartial(text: string): void; onUtterance(text: string): void }): LiveTranscript;
}

/**
 * Deepgram live transcription of a call's far end (the AVA's voice in Version 3),
 * open for the whole call. Pauses end an utterance (endpointing, plus
 * UtteranceEnd as a backstop when there is background noise).
 */
export class DeepgramLiveStt implements LiveStt {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly language: string,
    private readonly endpointingMs = 400,
  ) {}

  stream(opts: { keyterms: string[]; onPartial(text: string): void; onUtterance(text: string): void }): LiveTranscript {
    const url = new URL("wss://api.deepgram.com/v1/listen");
    url.searchParams.set("model", this.model);
    url.searchParams.set("language", this.language);
    url.searchParams.set("encoding", "linear16");
    url.searchParams.set("sample_rate", "16000");
    url.searchParams.set("channels", "1");
    url.searchParams.set("smart_format", "true");
    url.searchParams.set("interim_results", "true");
    url.searchParams.set("endpointing", String(this.endpointingMs));
    url.searchParams.set("utterance_end_ms", "1000");
    for (const term of opts.keyterms) url.searchParams.append("keyterm", term);

    const socket = new WebSocket(url, { headers: { Authorization: `Token ${this.apiKey}` } });
    const pending: Buffer[] = [];
    let finals: string[] = [];
    let lastAudio = Date.now();
    const endUtterance = () => {
      const text = finals.join(" ").trim();
      finals = [];
      if (text) opts.onUtterance(text);
    };
    // Deepgram closes a stream that hears nothing for 10 seconds.
    const keepAlive = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN && Date.now() - lastAudio > 4000) socket.send(JSON.stringify({ type: "KeepAlive" }));
    }, 4000);
    keepAlive.unref?.();

    socket.on("open", () => {
      for (const chunk of pending.splice(0)) socket.send(chunk);
    });
    socket.on("message", (data) => {
      let msg: { type?: string; is_final?: boolean; speech_final?: boolean; channel?: { alternatives?: { transcript?: string }[] } };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === "UtteranceEnd") {
        endUtterance();
        return;
      }
      if (msg.type !== "Results") return;
      const text = msg.channel?.alternatives?.[0]?.transcript ?? "";
      if (msg.is_final && text) finals.push(text);
      const sofar = [...finals, msg.is_final ? "" : text].join(" ").trim();
      if (sofar) opts.onPartial(sofar);
      if (msg.speech_final) endUtterance();
    });
    socket.on("error", (err) => console.warn(`CALL TRANSCRIPT: Deepgram error ${(err as Error).message}`));
    socket.on("close", () => {
      clearInterval(keepAlive);
      endUtterance();
    });

    return {
      write(pcm) {
        lastAudio = Date.now();
        if (socket.readyState === WebSocket.OPEN) socket.send(pcm);
        else if (socket.readyState === WebSocket.CONNECTING) pending.push(pcm);
      },
      close() {
        clearInterval(keepAlive);
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "CloseStream" }));
          socket.close();
        } else if (socket.readyState === WebSocket.CONNECTING) {
          socket.once("open", () => socket.close());
        }
      },
    };
  }
}

/**
 * Says whether the ElevenLabs account can be used at a show. Audio made on the
 * free plan carries no commercial rights (even after upgrading), so the booth
 * needs a paid plan. Returns a line for the startup log.
 */
export async function elevenLabsPlanCheck(apiKey: string): Promise<{ ok: boolean; message: string }> {
  let res: Response;
  try {
    res = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": apiKey } });
  } catch (err) {
    return { ok: false, message: `PLAN CHECK: could not reach ElevenLabs (${(err as Error).message}).` };
  }
  if (res.status === 401) {
    const body = await res.text();
    return /missing_permissions|permission/i.test(body)
      ? { ok: true, message: "PLAN CHECK: this ElevenLabs key may not read the plan (needs User read access); check the plan in the ElevenLabs dashboard." }
      : { ok: false, message: "PLAN CHECK FAILED: ElevenLabs rejected the API key. Create a new key and update ELEVENLABS_API_KEY." };
  }
  if (!res.ok) return { ok: false, message: `PLAN CHECK: ElevenLabs answered ${res.status}.` };
  const sub = (await res.json()) as { tier?: string; character_count?: number; character_limit?: number };
  const tier = sub.tier ?? "unknown";
  const used = sub.character_count != null && sub.character_limit ? ` (${sub.character_count} of ${sub.character_limit} characters used this cycle)` : "";
  if (tier === "free") {
    return {
      ok: false,
      message: `PLAN CHECK: ElevenLabs is on the FREE plan${used}. Free audio can't be used commercially, so upgrade to a paid plan before any show or recorded demo.`,
    };
  }
  return { ok: true, message: `PLAN CHECK: ElevenLabs plan "${tier}"${used}.` };
}
