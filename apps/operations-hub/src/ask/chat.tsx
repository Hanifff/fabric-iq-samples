import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';

import { askFabricIq, type IqModel } from '@/lib/fabricIq';
import { trackEvent } from '@/lib/telemetry';
import { getRayfinClient } from '@/services/rayfin/RayfinClientService';

export type AgentKey = 'planning' | 'maintenance' | 'procurement' | 'foundry' | 'fabriciq';

export interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  agent: AgentKey;
  text: string;
  tables?: { title: string; csv: string }[];
  /** Data agents (or web search) the Foundry agent used. */
  via?: string[];
  /** Semantic model a Fabric IQ question went to. */
  model?: IqModel;
  /** Who the function ran for (the Rayfin user id), as the function saw it. */
  caller?: string;
  /** A Fabric IQ result without text or tables, as JSON. */
  raw?: string;
  /** Set when the local preview replays a recorded answer: the question asked then, and when. */
  recorded?: { question: string; capturedAt: string };
  elapsedMs?: number;
  error?: boolean;
}

/** An answer before it becomes a chat message. */
export type AgentReply = Pick<ChatMessage, 'text' | 'tables' | 'via' | 'caller' | 'raw' | 'recorded'> & { elapsedMs: number };

/** Who answers: the app's functions and the Fabric IQ connector in Fabric, recorded answers in the local preview. */
export type AgentSource = (target: AgentKey, question: string, model: IqModel) => Promise<AgentReply>;

export const fabricAgents: AgentSource = async (target, question, model) => {
  if (target === 'fabriciq') {
    const reply = await askFabricIq(model, question);
    return { text: reply.text || '_Fabric IQ returned no text._', tables: reply.tables, raw: reply.raw, elapsedMs: reply.elapsedMs };
  }
  const functions = getRayfinClient().functions;
  const reply =
    target === 'foundry'
      ? await functions.askFoundryAgent.invoke({ question }, { timeoutMs: 245_000 })
      : await functions.askDataAgent.invoke({ agent: target, question }, { timeoutMs: 245_000 });
  return {
    text: reply.answer || '_The agent returned no text._',
    tables: 'tables' in reply ? reply.tables : undefined,
    via: 'usedTools' in reply ? reply.usedTools : undefined,
    caller: reply.caller,
    elapsedMs: reply.elapsedMs,
  };
};

interface AgentSourceValue {
  source: AgentSource;
  /** Replaces the suggested questions per agent: the local preview offers only the recorded ones. */
  suggestions?: (target: AgentKey) => string[];
}

const SourceContext = createContext<AgentSourceValue>({ source: fabricAgents });

export function AgentSourceProvider({ source, suggestions, children }: AgentSourceValue & { children: ReactNode }) {
  return <SourceContext.Provider value={{ source, suggestions }}>{children}</SourceContext.Provider>;
}

export const useAgentSource = () => useContext(SourceContext);

const STORAGE_KEY = 'operations-hub.chat';

export interface ChatState {
  messages: ChatMessage[];
  pending: { agent: AgentKey; model?: IqModel; started: number } | null;
}

function load(): ChatMessage[] {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]') as ChatMessage[];
  } catch {
    return [];
  }
}

// The conversation lives outside the page, so an answer that arrives after you left
// Ask the data (to watch Live or record a finding) is there when you come back.
let state: ChatState = { messages: load(), pending: null };
const listeners = new Set<() => void>();

function update(patch: Partial<ChatState>): void {
  state = { ...state, ...patch };
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state.messages.slice(-30)));
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getChat = (): ChatState => state;

export const useChat = (): ChatState => useSyncExternalStore(subscribe, getChat);

/** Sends one question and records the answer or the error; ignored while another question is pending. */
export async function askAgent(source: AgentSource, target: AgentKey, question: string, model: IqModel): Promise<void> {
  const q = question.trim();
  if (q.length < 3 || state.pending) return;
  const asked = target === 'fabriciq' ? model : undefined;
  update({
    messages: [...state.messages, { id: crypto.randomUUID(), role: 'user', agent: target, text: q, model: asked }],
    pending: { agent: target, model: asked, started: Date.now() },
  });
  try {
    const reply = await source(target, q, model);
    update({ messages: [...state.messages, { ...reply, id: crypto.randomUUID(), role: 'agent', agent: target, model: asked }] });
    trackEvent('ask.answered', { target, ...(asked ? { model: asked } : {}), elapsed_ms: reply.elapsedMs });
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    update({ messages: [...state.messages, { id: crypto.randomUUID(), role: 'agent', agent: target, model: asked, text, error: true }] });
    trackEvent('ask.failed', { target });
  } finally {
    update({ pending: null });
  }
}

export function clearChat(): void {
  update({ messages: [] });
}
