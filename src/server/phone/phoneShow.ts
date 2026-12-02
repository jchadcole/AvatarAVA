import type { ShowConfig } from "../config.ts";

/** The phone line's own settings (show.json "phone"), minus what phoneShow folds into the show. */
export type PhoneSettings = Omit<ShowConfig["phone"], "greeting" | "cannedLines" | "idleResetSeconds">;

/**
 * The show as a phone call uses it: show.json with its "phone" overrides on top
 * (phone versions of lines that mention the screen, the phone greeting and idle
 * time). Brain, voice, guardrails and knowledge are the kiosk's own.
 */
export function phoneShow(show: ShowConfig): { show: ShowConfig; phone: PhoneSettings } {
  const { greeting, cannedLines, idleResetSeconds, ...phone } = show.phone;
  const lines = Object.fromEntries(Object.entries(cannedLines).filter(([, text]) => typeof text === "string" && text.trim()));
  return {
    show: {
      ...show,
      greeting: greeting || show.greeting,
      cannedLines: { ...show.cannedLines, ...lines },
      idleResetSeconds: idleResetSeconds ?? show.idleResetSeconds,
      // Nothing to tap on a phone call.
      suggestedQuestions: [],
    },
    phone,
  };
}
