import { createFabricIqMcpConnectorClient, FabricIqMcpHttpError } from '@microsoft/rayfin-connector-fabric-iq-mcp';
import { describe, expect, it, vi } from 'vitest';

import { askFabricIq, describeIqError, IQ_MODELS, readIqResult, recentHistory } from './fabricIq';

const assistant = vi.hoisted(() => ({ ask: vi.fn(), close: vi.fn(async () => {}) }));

vi.mock('@microsoft/rayfin-connector-fabric-iq-mcp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@microsoft/rayfin-connector-fabric-iq-mcp')>()),
  createFabricIqMcpConnectorClient: vi.fn(() => assistant),
}));
vi.mock('@/services/rayfin/RayfinClientService', () => ({ getRayfinClient: () => ({ connectors: { fabriciq: {} } }) }));

describe('readIqResult', () => {
  it('joins the text parts and keeps CSV resources as tables', () => {
    const answer = readIqResult({
      content: [
        { type: 'text', text: 'Two suppliers are late.' },
        { type: 'resource', resource: { uri: 'res://1', text: 'Supplier,Late\nA,3', _meta: { title: 'Late lines' } } },
      ],
    });
    expect(answer).toEqual({ text: 'Two suppliers are late.', tables: [{ title: 'Late lines', csv: 'Supplier,Late\nA,3' }], raw: undefined });
  });

  it('falls back to the raw result when it has no text or table', () => {
    expect(readIqResult({ content: [], structuredContent: { dax: 'EVALUATE X' } }).raw).toBe('{"dax":"EVALUATE X"}');
  });
});

describe('recentHistory', () => {
  it('keeps the last two turns and drops context that is too long to send', () => {
    const turn = (n: number) =>
      [
        { role: 'user', content: `q${n}` },
        { role: 'assistant', content: `a${n}` },
      ] as const;
    expect(recentHistory([...turn(1), ...turn(2), ...turn(3)]).map((m) => m.content)).toEqual(['q2', 'a2', 'q3', 'a3']);
    expect(recentHistory([{ role: 'user', content: 'x'.repeat(40_000) }, { role: 'assistant', content: 'a' }])).toEqual([]);
  });
});

describe('describeIqError', () => {
  it('says a refused call runs as the signed-in user', () => {
    expect(describeIqError(new FabricIqMcpHttpError(403, {}))).toMatch(/runs as you/);
  });
});

describe('askFabricIq', () => {
  it('says where to set a model id that is still a placeholder', async () => {
    const calls = assistant.ask.mock.calls.length;
    await expect(askFabricIq('planning', 'Which three projects have the most hours booked in total?')).rejects.toThrow(/src\/lib\/fabricIq\.ts/);
    expect(assistant.ask).toHaveBeenCalledTimes(calls);
  });

  it('connects again after a failed question', async () => {
    IQ_MODELS.maintenance.id = '00000000-0000-4000-8000-000000000001';
    const question = 'Which installations had the most corrective work orders in 2026?';
    assistant.ask.mockRejectedValueOnce(new FabricIqMcpHttpError(401, {}));
    await expect(askFabricIq('maintenance', question)).rejects.toThrow(/HTTP 401/);
    assistant.ask.mockResolvedValueOnce({ result: { content: [{ type: 'text', text: 'Isgard B.' }] }, messages: [] });
    await expect(askFabricIq('maintenance', question)).resolves.toMatchObject({ text: 'Isgard B.' });
    expect(createFabricIqMcpConnectorClient).toHaveBeenCalledTimes(2);
    expect(assistant.close).toHaveBeenCalledTimes(1);
  });
});
