import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-mcp-versions-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('@rawi/core');
const { createMcpServer } = await import('../src/mcp.ts');

const client = new Client({ name: 'test', version: '1' });
const raw = async (name: string, args: Record<string, unknown>) => {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { error: Boolean(r.isError), text: r.content[0]?.text ?? '' };
};
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await raw(name, args);
  if (r.error) throw new Error(r.text);
  return JSON.parse(r.text);
};

beforeAll(async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createMcpServer().connect(a), client.connect(b)]);
  core.createProject({ name: 'Game' });
  core.upsertLines('Game', [{ key: 'a', text: 'old text' }]);
});
afterAll(async () => {
  await client.close();
  core.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

it('lets an agent checkpoint, replace, compare, undo and redo', async () => {
  const project = 'Game';
  const text = () => core.getLines(project)[0]?.text;
  await call('history', { project, action: 'checkpoint', checkpoint: 'c1' });
  expect(await call('find_replace', { project, find: 'old', replace: 'new' })).toMatchObject({ applied: false });
  expect(text()).toBe('old text');
  await call('find_replace', { project, find: 'old', replace: 'new', apply: true });
  expect(await call('history', { project, action: 'compare', checkpoint: 'c1' })).toMatchObject({ keys: ['a'] });
  expect((await call('history', { project, action: 'list' }))[0]).toMatchObject({ source: 'mcp', edited: 1 });
  expect(await call('history', { project, action: 'versions', key: 'a' })).toHaveLength(2);
  await call('history', { project, action: 'undo' });
  expect(text()).toBe('old text');
  await call('history', { project, action: 'redo' });
  expect(text()).toBe('new text');
});

it('estimates requests and cost, saves and opens project files without overwriting', async () => {
  expect(await call('estimate', { project: 'Game', batch: 'on', economy: true })).toMatchObject({ requests: 1 });
  const file = path.join(tmp, 'game.rawi');
  await call('project_file', { action: 'save', project: 'Game', path: file });
  expect((await raw('project_file', { action: 'save', project: 'Game', path: file })).error).toBe(true);
  expect(await call('project_file', { action: 'open', path: file })).toMatchObject({ project: { name: 'Game (2)' } });
});

it('keeps hidden projects out of history and usage', async () => {
  core.createProject({ name: 'Secret' });
  core.recordUsage({ provider: 'gemini', chars: 5, source: 'ui', projectId: core.getProject('Secret').id });
  core.updateProject('Secret', { mcpEnabled: false });
  expect((await raw('history', { project: 'Secret', action: 'list' })).error).toBe(true);
  expect((await raw('usage', {})).text).not.toContain('Secret');
});
