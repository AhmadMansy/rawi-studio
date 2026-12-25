import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-local-tools-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('@rawi/core');
const { createMcpServer } = await import('../src/mcp.ts');

const client = new Client({ name: 'test', version: '1' });
const call = async (name: string, args: Record<string, unknown>) => {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { error: Boolean(r.isError), text: r.content[0]?.text ?? '' };
};
const takes: Record<string, string> = {};

beforeAll(async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createMcpServer().connect(a), client.connect(b)]);
  const wav = core.pcmToWav(Buffer.alloc(24000), 24000);
  for (const name of ['Open', 'Hidden']) {
    const p = core.createProject({ name });
    core.upsertLines(p.id, [
      { key: 'hi', text: 'hello' },
      { key: 'fx', text: 'a door', kind: 'sfx' },
    ]);
    const line = core.getLines(p.id, { keys: ['hi'] })[0];
    takes[name] = (await core.addAudioTake(line?.id as string, wav, { ext: '.wav', provider: 'recorded' })).id;
  }
  core.updateProject('Hidden', { mcpEnabled: false });
});
afterAll(async () => {
  await client.close();
  core.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

it('never lets an agent accept a licence', async () => {
  const r = await call('local_models', { action: 'download', id: 'sfx' });
  expect(r.error).toBe(true);
  expect(r.text).toMatch(/person must accept/);
  expect(core.audioModels().find((m) => m.id === 'sfx')?.accepted).toBe(false);
});

it('keeps hidden projects out of every new tool', async () => {
  const project = 'Hidden';
  const take_id = takes.Hidden;
  for (const [tool, args] of [
    ['best_takes', { project }],
    ['improve_take', { take_id, action: 'clean' }],
    ['listen', { what: 'recitation', take_id }],
    ['listen', { what: 'watermark', take_id }],
    ['find_lines', { project, query: 'x' }],
    ['sounds', { action: 'suggest', project }],
    ['sounds', { action: 'add', project, ideas: [] }],
  ] as const) {
    const r = await call(tool, args);
    expect(r.error, tool).toBe(true);
    expect(r.text, tool).not.toMatch(/download/i);
  }
  // Nor as the voice to copy.
  const r = await call('improve_take', {
    take_id: takes.Open,
    action: 'convert',
    voice_take_id: take_id,
    consent: true,
  });
  expect(r.error).toBe(true);
  // Nor by file name.
  const file = core.getTake(takes.Hidden as string).file;
  expect((await call('sounds', { action: 'use', project: 'Open', key: 'fx', file })).error).toBe(true);
});

it('does not copy a voice without consent', async () => {
  const r = await call('improve_take', { take_id: takes.Open, action: 'convert', voice_take_id: takes.Open });
  expect(r.error).toBe(true);
  expect(r.text).toMatch(/consent|agreed/i);
});

it('adds sound ideas as lines', async () => {
  const idea = { key: 'sfx_door', after: 'hi', kind: 'sfx', prompt: 'door closes', seconds: 2 };
  expect((await call('sounds', { action: 'add', project: 'Open', ideas: [idea] })).error).toBe(false);
  expect(core.getLines('Open').map((l) => l.key)).toEqual(['hi', 'sfx_door', 'fx']);
});
