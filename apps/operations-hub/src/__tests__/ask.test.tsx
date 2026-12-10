import { describe, expect, it, vi } from 'vitest';

import { askAgent, getChat, type AgentReply } from '../ask/chat';
import { findRecording } from '../ask/recorded';

describe('askAgent', () => {
  it('keeps an answer that arrives after you left the page', async () => {
    let answer!: (reply: AgentReply) => void;
    const source = vi.fn(() => new Promise<AgentReply>((resolve) => (answer = resolve)));

    const asked = askAgent(source, 'foundry', 'Which three projects have the most hours booked in total?', 'maintenance');
    expect(source).toHaveBeenCalledWith('foundry', 'Which three projects have the most hours booked in total?', 'maintenance');
    expect(getChat().pending?.agent).toBe('foundry');

    // No page is mounted while the answer arrives; the conversation outside the page still records it.
    answer({ text: 'Project Rimfaxe has the most hours.', elapsedMs: 40_000 });
    await asked;
    expect(getChat().pending).toBeNull();
    expect(getChat().messages.at(-1)).toMatchObject({ role: 'agent', agent: 'foundry', text: 'Project Rimfaxe has the most hours.' });
    expect(sessionStorage.getItem('operations-hub.chat')).toContain('Project Rimfaxe has the most hours.');
  });
});

describe('findRecording', () => {
  it('answers the Live hand-off for a tag with the recording about that tag', () => {
    const handOff =
      'Tag 26-PM-1001 (Metering Pump) at Isgard B shows vibration up to 7.2 mm/s right now. What are its latest readings, and which work orders does it have?';
    expect(findRecording('maintenance', handOff)?.question).toContain('26-PM-1001');
    expect(findRecording('planning', handOff)).toBeUndefined();
  });
});
