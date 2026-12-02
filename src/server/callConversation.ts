import { randomUUID } from "node:crypto";
import type { ShowConfig } from "./config.ts";
import type { ServerMessage } from "./conversation.ts";
import { precheck, quickScreen, screenOutput, type InputLabel } from "./guardrails.ts";
import type { Insight } from "./insights.ts";
import type { LogEntry } from "./transcriptLog.ts";
import type { LiveStt, LiveTranscript, Stt, SttSession } from "./voice.ts";

export interface CallConversationDeps {
  show: ShowConfig;
  classifier: { classify(text: string, signal?: AbortSignal): Promise<InputLabel> };
  /** The visitor's push-to-talk speech, for the caller's bubble. */
  stt?: Stt;
  /** The AVA's side of the call, for the robot's bubble. */
  liveStt?: LiveStt;
  log: { write(entry: LogEntry): void };
  send(message: ServerMessage): void;
  kioskId: string;
  insight?(insight: Insight): void;
  sources?: { match(text: string): string[] };
}

/**
 * Version 3: the kiosk's browser is on a voice call with the Genesys AVA, so
 * the visitor's voice goes straight into the call and the AVA answers in its own
 * voice. This side only listens: it transcribes both ends for the speech
 * bubbles, logs the words, and runs the guardrails as observers for the
 * backstage screen. Nothing here can stop the AVA hearing or saying something,
 * so every check is reported as "acted: false".
 */
export class CallConversation {
  private visit = randomUUID();
  private listening: SttSession | null = null;
  private farEnd: LiveTranscript | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  /** The AVA's words since the visitor last spoke, shown together in the robot's bubble. */
  private reply: string[] = [];
  private replyStartedAt: number | null = null;
  private askedAt: number | null = null;
  private inCall = false;

  constructor(private readonly deps: CallConversationDeps) {}

  /** The visitor tapped Start; the browser is dialing. */
  prepareVisit(): void {}

  /** The call never connected. */
  cancelVisit(): void {
    this.closeFarEnd();
    this.inCall = false;
  }

  /** The call connected: the AVA greets the caller itself. */
  async greet(callMs?: number): Promise<void> {
    this.insight({ type: "visit", event: "start" });
    this.inCall = true;
    this.reply = [];
    this.askedAt = Date.now();
    if (callMs !== undefined) console.log(`TIMING (Start): call to the AVA connected ${(callMs / 1000).toFixed(1)} s after Start was tapped.`);
    this.openFarEnd();
    this.deps.send({ type: "suggestions", items: [] });
    this.deps.send({ type: "state", state: "thinking" });
    this.armIdleTimer();
  }

  /** Push-to-talk pressed: the browser unmutes the call mic; we transcribe the same speech. */
  startListening(): void {
    this.clearIdleTimer();
    this.listening?.close();
    const session: SttSession | null =
      this.deps.stt?.open(this.deps.show.keyterms, (text) => {
        if (this.listening === session) this.deps.send({ type: "caption_partial", role: "visitor", text });
      }) ?? null;
    this.listening = session;
    this.deps.send({ type: "state", state: "listening" });
  }

  /** Mic audio (the visitor), PCM16 16 kHz. */
  pushAudio(pcm: Buffer): void {
    this.listening?.write(pcm);
  }

  /** Call audio (the AVA), PCM16 16 kHz, streamed for the whole call. */
  pushCallAudio(pcm: Buffer): void {
    if (!this.inCall) return;
    if (!this.farEnd) this.openFarEnd();
    this.farEnd?.write(pcm);
  }

  /** Push-to-talk released. */
  async stopListening(): Promise<void> {
    const session = this.listening;
    this.listening = null;
    const text = session ? await session.finish() : "";
    await this.handleVisitor(text);
  }

  /** One thing the visitor said into the call. Tapped questions can't be spoken into a call, so they never come here. */
  async handleVisitor(rawText: string): Promise<void> {
    const text = rawText.trim();
    this.armIdleTimer();
    if (!text) {
      this.deps.send({ type: "state", state: "idle" });
      return;
    }
    // The AVA's next words start a new reply.
    this.reply = [];
    this.replyStartedAt = null;
    this.askedAt = Date.now();
    this.deps.send({ type: "caption", role: "visitor", text });
    this.deps.send({ type: "state", state: "thinking" });
    this.log({ role: "visitor", text });
    this.insight({ type: "visitor", text });

    const check = precheck(text, this.deps.show.maxVisitorChars);
    if (check !== "ok") {
      this.insight({ type: "guard", stage: "precheck", label: check, acted: false });
      if (check !== "too_long") return;
    }
    const quick = quickScreen(text);
    if (quick) {
      this.insight({ type: "guard", stage: "pattern", label: quick, acted: false, ms: 0 });
      this.log({ role: "system", text: "flagged (the AVA heard it anyway)", label: quick });
      return;
    }
    const started = Date.now();
    const visit = this.visit;
    try {
      const label = await this.deps.classifier.classify(text);
      if (visit !== this.visit) return;
      this.insight({ type: "guard", stage: "classifier", label, acted: false, ms: Date.now() - started });
      if (label !== "normal") this.log({ role: "system", text: "flagged (the AVA heard it anyway)", label });
    } catch {
      // a failed check changes nothing on a call
    }
  }

  endVisit(reason: "idle" | "strikes" | "staff"): void {
    this.finishReply();
    this.clearIdleTimer();
    this.listening?.close();
    this.listening = null;
    this.closeFarEnd();
    this.inCall = false;
    this.log({ role: "system", text: "visit ended (call hung up)", label: reason });
    this.insight({ type: "visit", event: "end", reason });
    this.visit = randomUUID();
    this.reply = [];
    this.deps.send({ type: "end_visit", reason });
  }

  /** The AVA's end hung up (or the call dropped): end the visit quietly. */
  callEnded(): void {
    if (!this.inCall) return;
    console.log("CALL: the Genesys end hung up.");
    this.endVisit("staff");
  }

  dispose(): void {
    this.clearIdleTimer();
    this.listening?.close();
    this.closeFarEnd();
  }

  private openFarEnd(): void {
    if (this.farEnd || !this.deps.liveStt) return;
    const visit = this.visit;
    this.farEnd = this.deps.liveStt.stream({
      keyterms: this.deps.show.keyterms,
      onPartial: (text) => {
        if (visit !== this.visit) return;
        this.replyStartedAt ??= Date.now();
        this.clearIdleTimer();
        this.deps.send({ type: "state", state: "speaking" });
        this.deps.send({ type: "caption_partial", role: "avatar", text: [...this.reply, text].join(" ") });
      },
      onUtterance: (text) => {
        if (visit !== this.visit) return;
        this.replyStartedAt ??= Date.now();
        this.reply.push(text);
        this.deps.send({ type: "caption", role: "avatar", text: this.reply.join(" ") });
        this.log({ role: "avatar", text, latencyMs: this.askedAt ? this.replyStartedAt - this.askedAt : undefined });
        const verdict = screenOutput(text, this.deps.show);
        if (!verdict.ok) this.insight({ type: "guard", stage: "output", label: verdict.reason, acted: false });
        this.finishReply();
        if (!this.listening) this.deps.send({ type: "state", state: "idle" });
        this.armIdleTimer();
      },
    });
  }

  /** Puts the AVA's latest words on the backstage screen as one answer. */
  private finishReply(): void {
    const text = this.reply.join(" ").trim();
    if (!text || this.replyStartedAt === null) return;
    const askedAt = this.askedAt ?? this.replyStartedAt;
    this.insight({
      type: "answer",
      text,
      canned: false,
      firstSentenceMs: this.replyStartedAt - askedAt,
      totalMs: Date.now() - askedAt,
      sources: this.deps.sources?.match(text) ?? [],
      voices: ["Genesys AVA (its own voice, on the call)"],
      brain: "Genesys AVA (voice call)",
    });
    // The next utterance in the same reply is reported on its own, timed from here.
    this.askedAt = Date.now();
    this.replyStartedAt = null;
  }

  private closeFarEnd(): void {
    this.farEnd?.close();
    this.farEnd = null;
  }

  private armIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => this.endVisit("idle"), this.deps.show.idleResetSeconds * 1000);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private insight(insight: Insight): void {
    this.deps.insight?.(insight);
  }

  private log(entry: Omit<LogEntry, "kiosk" | "visit">): void {
    this.deps.log.write({ kiosk: this.deps.kioskId, visit: this.visit, ...entry });
  }
}
