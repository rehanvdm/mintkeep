// A `credential_process` call can't ask in the terminal (the AWS CLI owns it), so it waits here while the app shows the
// prompt. Concurrent asks for the same thing share one prompt.
import type { MfaAnswerResult, Prompt } from "../../shared/types";

export type PromptOutcome = { ok: true } | { ok: false; code: "cancelled" | "timeout"; message: string };

/** The prompt closes once it returns ok. */
export type PromptHandler = (answer: string) => Promise<MfaAnswerResult>;

/** So nothing hangs. The CLI client waits a little longer. */
export const PROMPT_TIMEOUT_MS = 60_000;
/**
 * An MFA code takes longer (find the phone, open the app), and an agent's request needs the user to come back to the
 * app, so both stay open 5 minutes.
 */
export const LONG_PROMPT_TIMEOUT_MS = 5 * 60_000;
/**
 * The longest a caller can wait on prompts in a row: an unlock for the agent rules, the agent's request, an
 * unlock for the keys, an MFA code.
 */
export const PROMPT_CHAIN_MS = 2 * PROMPT_TIMEOUT_MS + 2 * LONG_PROMPT_TIMEOUT_MS;
export const promptTimeoutMs = (kind: Prompt["kind"]) => (kind === "unlock" ? PROMPT_TIMEOUT_MS : LONG_PROMPT_TIMEOUT_MS);

interface Pending {
  prompt: Prompt;
  waiters: ((o: PromptOutcome) => void)[];
  handler?: PromptHandler;
  timer: ReturnType<typeof setTimeout>;
}

const cancelled: PromptOutcome = { ok: false, code: "cancelled", message: "Cancelled." };

/** `timeoutMs` is for tests. */
export function createPrompts({ onChange, timeoutMs }: { onChange: (attention: boolean) => void; timeoutMs?: number }) {
  const pending = new Map<string, Pending>();
  let seq = 0;

  /** One prompt per question. */
  const keyOf = (p: Pick<Prompt, "kind" | "profile" | "caller" | "chat" | "policy" | "tool">) =>
    p.kind === "unlock" ? "unlock" : p.tool ? `tool\n${p.tool.run}` : [p.kind, p.profile, p.caller, p.chat ?? "", p.policy ?? ""].join("\n");

  function settle(key: string, outcome: PromptOutcome) {
    const p = pending.get(key);
    if (!p) return;
    pending.delete(key);
    clearTimeout(p.timer);
    for (const w of p.waiters) w(outcome);
    onChange(false);
  }

  return {
    ask(req: Omit<Prompt, "id">, handler?: PromptHandler): Promise<PromptOutcome> {
      const key = keyOf(req);
      return new Promise((resolve) => {
        const existing = pending.get(key);
        if (existing) {
          existing.waiters.push(resolve);
          existing.handler ??= handler;
          return;
        }
        const timer = setTimeout(() => settle(key, { ok: false, code: "timeout", message: "Nobody answered in time." }), timeoutMs ?? promptTimeoutMs(req.kind));
        // Not unref'd: on Windows, Bun 1.2.16 then never fires it when nothing else is running (tests hung).
        pending.set(key, { prompt: { ...req, id: `p${++seq}` }, waiters: [resolve], handler, timer });
        onChange(true);
      });
    },
    list(): Prompt[] {
      return [...pending.values()].map((p) => p.prompt);
    },
    /** A failed answer leaves the prompt open for another try. */
    async answer(id: string, answer: string): Promise<MfaAnswerResult> {
      const entry = [...pending.entries()].find(([, p]) => p.prompt.id === id);
      if (!entry?.[1].handler) return { ok: false, code: "not_found", message: "That request is no longer waiting." };
      const r = await entry[1].handler(answer);
      if (r.ok) settle(entry[0], { ok: true });
      return r;
    },
    resolveKind(kind: Prompt["kind"]) {
      for (const [key, p] of [...pending]) if (p.prompt.kind === kind) settle(key, { ok: true });
    },
    /** Another answer covers them too. */
    resolveWhere(covered: (p: Prompt) => boolean) {
      for (const [key, p] of [...pending]) if (covered(p.prompt)) settle(key, { ok: true });
    },
    cancel(id: string) {
      for (const [key, p] of [...pending]) if (p.prompt.id === id) settle(key, cancelled);
    },
    cancelKind(kind?: Prompt["kind"]) {
      for (const [key, p] of [...pending]) if (!kind || p.prompt.kind === kind) settle(key, cancelled);
    },
  };
}

export type Prompts = ReturnType<typeof createPrompts>;
