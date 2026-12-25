import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rawi-history-test-'));
process.env.RAWI_DATA_DIR = tmp;
process.env.RAWI_KEYSTORE = 'memory';
const core = await import('../src/index.ts');

const tone = () => {
  const pcm = Buffer.alloc(24000);
  for (let i = 0; i < 12000; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i * 2);
  return core.pcmToWav(pcm, 24000);
};
/** One user action. */
const act = <T>(action: string, fn: () => T, source: 'ui' | 'mcp' = 'ui') => core.withHistory({ source, action }, fn);

let n = 0;
let pid = '';
const line = (key: string) => core.getLines(pid, { keys: [key] })[0];
const text = (key: string) => line(key)?.text;

beforeEach(() => {
  pid = act('createProject', () => core.createProject({ name: `History ${++n}` })).id;
  act('upsertLines', () =>
    core.upsertLines(pid, [
      { key: 'a', text: 'one' },
      { key: 'b', text: 'two' },
    ]),
  );
});
afterAll(() => {
  core.closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('history', () => {
  it('records one revision per action with who did it and what changed', async () => {
    await act(
      'runTashkeel',
      async () => {
        core.upsertLines(pid, [{ key: 'a', text: 'ONE' }]);
        await new Promise((r) => setTimeout(r, 5));
        core.upsertLines(pid, [{ key: 'b', text: 'TWO' }]);
        core.updateProject(pid, { voicing: { voice: 'Kore' } });
      },
      'mcp',
    );
    const [last, first] = core.listRevisions(pid);
    expect(last).toMatchObject({
      source: 'mcp',
      action: 'runTashkeel',
      edited: 2,
      added: 0,
      settings: 1,
      keys: ['a', 'b'],
    });
    expect(first).toMatchObject({ source: 'ui', added: 2, edited: 0 });
    expect(core.revisionChanges(pid, last?.rev as string)).toMatchObject([
      { key: 'a', op: 'edit', fields: [{ field: 'text', before: 'one', after: 'ONE' }] },
      { key: 'b', op: 'edit' },
      { entity: 'project', fields: [{ field: 'voicing.voice', before: 'Leda', after: 'Kore' }] },
    ]);
    // Saving the same thing is not a change.
    act('upsertLines', () => core.upsertLines(pid, [{ key: 'a', text: 'ONE' }]));
    expect(core.listRevisions(pid)).toHaveLength(2);
    expect(core.listRevisions(pid, { key: 'a', limit: 1, before: last?.id })).toHaveLength(1);
  });

  it('undoes and redoes step by step; a new edit clears redo', () => {
    act('e1', () => core.upsertLines(pid, [{ key: 'a', text: 'v2' }]));
    act('e2', () => core.upsertLines(pid, [{ key: 'a', text: 'v3' }]));
    core.undoLast(pid);
    expect(text('a')).toBe('v2');
    core.undoLast(pid);
    expect(text('a')).toBe('one');
    expect(core.undoState(pid)).toEqual({ canUndo: true, canRedo: true });
    core.redoLast(pid);
    expect(text('a')).toBe('v2');
    core.redoLast(pid);
    expect(text('a')).toBe('v3');
    expect(core.redoLast(pid)).toBeNull();
    core.undoLast(pid);
    act('e3', () => core.upsertLines(pid, [{ key: 'b', text: 'new' }]));
    expect(core.undoState(pid).canRedo).toBe(false);
    while (core.undoLast(pid));
    expect(core.getLines(pid)).toHaveLength(0);
    expect(core.undoLast(pid)).toBeNull();
  });

  it('brings back a deleted line with its takes, approval and audio, also through undo and redo', async () => {
    const t = await act('addAudioTake', () =>
      core.addAudioTake(line('a')?.id as string, tone(), { ext: 'wav', approve: true }),
    );
    act('deleteLines', () => core.deleteLines(pid, ['a']));
    expect(line('a')).toBeUndefined();
    core.undoLast(pid);
    expect(line('a')).toMatchObject({ status: 'approved', approvedTakeId: t.id });
    expect(fs.existsSync(core.takeAudio(t.id).file)).toBe(true);
    // All the way back to nothing and forward again.
    while (core.undoLast(pid));
    while (core.redoLast(pid));
    expect(line('a')).toBeUndefined();
    core.undoLast(pid);
    expect(core.listTakes(line('a')?.id as string)).toHaveLength(1);
  });

  it('gives back the approval that an edit dropped', async () => {
    const t = await core.addAudioTake(line('a')?.id as string, tone(), { ext: 'wav', approve: true });
    act('upsertLines', () => core.upsertLines(pid, [{ key: 'a', text: 'oops' }]));
    expect(line('a')).toMatchObject({ status: 'draft', approvedTakeId: null });
    core.undoLast(pid);
    expect(line('a')).toMatchObject({ text: 'one', status: 'approved', approvedTakeId: t.id });
  });

  it('undoes an old revision and leaves lines edited since', () => {
    act('bulk', () =>
      core.upsertLines(pid, [
        { key: 'a', text: 'A2' },
        { key: 'b', text: 'B2' },
      ]),
    );
    const rev = core.listRevisions(pid)[0]?.rev as string;
    act('later', () => core.upsertLines(pid, [{ key: 'a', text: 'A3' }]));
    expect(core.undoRevision(pid, rev)).toMatchObject({ changed: 1, conflicts: [{ key: 'a' }] });
    expect([text('a'), text('b')]).toEqual(['A3', 'two']);
  });

  it('restores a version of one line', () => {
    act('e', () => core.upsertLines(pid, [{ key: 'a', text: 'v2', style: 'soft' }]));
    act('e', () => core.upsertLines(pid, [{ key: 'a', text: 'v3' }]));
    const id = line('a')?.id as string;
    const v = core.lineVersions(id);
    expect(v.map((x) => [x.text, x.current])).toEqual([
      ['v3', true],
      ['v2', false],
      ['one', false],
    ]);
    core.restoreLine(id, v[2]?.id as number);
    expect(line('a')).toMatchObject({ text: 'one', style: null });
    core.undoLast(pid);
    expect(line('a')).toMatchObject({ text: 'v3', style: 'soft' });
  });

  it('checkpoints: compare, list changed lines and go back', () => {
    act('lex', () => core.addLexiconEntry({ projectId: pid, word: 'x', replacement: 'y' }));
    const c = core.createCheckpoint(pid, 'v1.0');
    expect(c.changedSince).toBe(0);
    act('e', () => core.upsertLines(pid, [{ key: 'a', text: 'changed' }]));
    act('e', () => core.upsertLines(pid, [{ key: 'c', text: 'three' }]));
    act('e', () => core.deleteLines(pid, ['b']));
    act('e', () => core.updateProject(pid, { name: `Renamed ${n}`, mcpEnabled: false }));
    act('e', () => core.deleteLexiconEntry(core.listLexicon(pid)[0]?.id as string));
    expect(core.getCheckpoint(pid, 'V1.0').changedSince).toBe(5);
    expect(core.changedKeysSince(pid, c.historyId)).toEqual(['a', 'c']);
    core.restoreCheckpoint(pid, 'v1.0');
    expect(core.getLines(pid).map((l) => l.text)).toEqual(['one', 'two']);
    // The agent switch is the user's: going back does not turn it on again.
    expect(core.getProject(pid)).toMatchObject({ name: `History ${n}`, mcpEnabled: false });
    expect(core.listLexicon(pid)).toHaveLength(1);
    expect(core.getCheckpoint(pid, c.id).changedSince).toBe(0);
    core.undoLast(pid);
    expect(core.getLines(pid).map((l) => l.key)).toEqual(['a', 'c']);
  });

  it('deletes a project with its history', () => {
    core.createCheckpoint(pid, 'x');
    core.deleteProject(pid);
    expect(core.historyHead(pid)).toBe(0);
    expect(() => core.listRevisions(pid)).toThrow();
  });
});

describe('find and replace', () => {
  it('matches Arabic with or without diacritics, in text and tashkeel, as one revision', () => {
    act('lines', () =>
      core.upsertLines(pid, [
        { key: 'r1', text: 'ذهب الأرنب إلى البيت', tashkeel: 'ذَهَبَ الأَرْنَبُ إِلَى البَيْتِ' },
        { key: 'r2', text: 'الأرنبة نامت' },
        { key: 'q', text: 'الأرنب ٱللَّهِ' },
      ]),
    );
    const o = { find: 'الأرنب', replace: 'الثعلب', wholeWord: true };
    const plan = core.planReplace(pid, o);
    expect(plan).toMatchObject({ count: 2, lines: 1, quran: ['q'] });
    expect(line('r1')?.text).toContain('الأرنب');
    act('replace', () => core.replaceInLines(pid, o));
    expect(line('r1')).toMatchObject({
      text: 'ذهب الثعلب إلى البيت',
      tashkeel: 'ذَهَبَ الثعلب إِلَى البَيْتِ',
    });
    expect(line('r2')?.text).toBe('الأرنبة نامت');
    core.undoLast(pid);
    expect(line('r1')?.tashkeel).toContain('الأَرْنَبُ');
  });

  it('treats the search as plain text and "$" in the replacement literally', () => {
    act('l', () => core.upsertLines(pid, [{ key: 'p', text: 'Costs (5) Coins' }]));
    core.replaceInLines(pid, { find: '(5)', replace: '$&$1' });
    expect(text('p')).toBe('Costs $&$1 Coins');
    expect(core.planReplace(pid, { find: 'coins', replace: 'x', matchCase: true }).count).toBe(0);
    expect(() => core.planReplace(pid, { find: '', replace: 'x' })).toThrow();
  });
});

describe('bundles', () => {
  it('moves a project with its audio, without folders of this computer', async () => {
    const [a, b] = [line('a')?.id as string, line('b')?.id as string];
    await core.addAudioTake(a, tone(), { ext: 'wav' });
    const ok = await core.addAudioTake(a, tone(), { ext: 'wav', approve: true });
    await core.addAudioTake(b, tone(), { ext: 'wav' });
    core.updateProject(pid, { export: { dir: '/secret/place', format: 'wav' }, cast: { Fox: { voice: 'Puck' } } });
    core.addLexiconEntry({ projectId: pid, word: 'x', replacement: 'y' });
    const file = path.join(tmp, 'p.rawi');
    expect(core.exportBundle(pid, file)).toMatchObject({ lines: 2, takes: 2 });
    expect(fs.readFileSync(file).includes('secret')).toBe(false);

    const r = core.importBundle(file);
    expect(r).toMatchObject({ lines: 2, takes: 2 });
    expect(r.project.name).toBe(`History ${n} (2)`);
    expect(r.project.settings).toMatchObject({ cast: { Fox: { voice: 'Puck' } }, export: { format: 'wav' } });
    expect(r.project.settings.export.dir).toBeUndefined();
    const [l] = core.getLines(r.project.id);
    expect(l).toMatchObject({ key: 'a', text: 'one', status: 'approved' });
    expect(l?.approvedTakeId).not.toBe(ok.id);
    expect(core.takeAudio(l?.approvedTakeId as string).data.equals(core.takeAudio(ok.id).data)).toBe(true);
    expect(core.listLexicon(r.project.id)).toHaveLength(1);
    expect(core.undoState(r.project.id).canUndo).toBe(false);

    expect(core.exportBundle(pid, file, { takes: 'all' }).takes).toBe(3);
    expect(core.exportBundle(pid, file, { takes: 'none' }).takes).toBe(0);
    expect(core.importBundle(file, { name: 'Text only' }).project.name).toBe('Text only');
    fs.writeFileSync(file, 'nope');
    expect(() => core.importBundle(file)).toThrow(/not a Rawi project/);
  });
});
