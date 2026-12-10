import type { AgentKey, AgentSource } from './chat';
import recordings from './recorded-answers.json';

/**
 * A real answer from a Contoso sample agent, captured on 22 November 2026. The Foundry
 * answer is shortened: one sentence and one tool referred to an agent that is not part
 * of this sample.
 */
export interface Recording {
  agent: AgentKey;
  question: string;
  answer: string;
  tables?: { title: string; csv: string }[];
  via?: string[];
  elapsedMs: number;
  capturedAt: string;
}

const RECORDINGS: Recording[] = recordings as Recording[];
const TAG = /\b\d{2}-[A-Z]{2}-\d{4}\b/;

/**
 * The recording for this exact question, or else one about the same tag for the same agent:
 * the question the Live page hands over includes the current reading, so its wording varies.
 */
export function findRecording(target: AgentKey, question: string, recorded: Recording[] = RECORDINGS): Recording | undefined {
  const forAgent = recorded.filter((r) => r.agent === target);
  const tag = question.match(TAG)?.[0];
  return forAgent.find((r) => r.question === question.trim()) ?? (tag ? forAgent.find((r) => r.question.includes(tag)) : undefined);
}

/** The questions the local preview can answer, per agent. */
export const recordedQuestions = (target: AgentKey) => RECORDINGS.filter((r) => r.agent === target).map((r) => r.question);

/** Replays recorded answers in the local preview, after a short pause; the chat labels them as recorded. */
export function recordedAgents(delayMs = 3000): AgentSource {
  return async (target, question) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    const rec = findRecording(target, question);
    if (!rec) {
      throw new Error('The local preview has no recorded answer for this question. Pick one of the suggested questions.');
    }
    return {
      text: rec.answer,
      tables: rec.tables,
      via: rec.via,
      elapsedMs: rec.elapsedMs,
      recorded: { question: rec.question, capturedAt: rec.capturedAt },
    };
  };
}
