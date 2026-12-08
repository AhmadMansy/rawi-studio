#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import * as core from '@rawi/core';

const HELP = `Rawi Studio CLI

  rawi mcp                                   run the MCP server on stdio (for Claude)
  rawi projects                              list projects
  rawi create <name> [--lang ar]             create a project
  rawi import <project> <file> [--format csv|tsv|json|yaml|text|srt|markdown]
  rawi import-audio <project> <dir>          bring existing clips in as takes
  rawi lines <project> [--status draft,failed]
  rawi estimate <project> [--keys a,b] [--missing]
  rawi generate <project> [--keys a,b] [--missing] [--force] [--approve]
  rawi export <project> [--dir <folder>]
  rawi check <project> [--keys a,b] [--all] [--stt elevenlabs|openai] [--model m] [--force]
                                             QA: audio checks (free); --stt also hears takes back (paid)
  rawi review <project> [--flagged|--unchecked]   lines waiting for a decision, doubtful first
  rawi tashkeel <project> [--engine claude|gemini] [--model id] [--keys a,b] [--missing] [--apply]
                [--context "a story for children"]   diacritize Arabic lines (candidates; --apply uses them)
  rawi tashkeel-show <project> <key>         word by word: chosen form, locks, Quran spans, candidates
  rawi tashkeel-model [status|download]      local engine (rawi-local): free, offline, ~5 MB model
  rawi quran download                        fetch the verified Uthmani text (once)
  rawi quran suggest <project> [--keys a,b]  Quran passages not yet marked as spans
  rawi quran set <project> <key> <from> <to> <ref>   e.g. ... greeting 2 7 1:2-3
  rawi quran text <ref>                      verified text of 2:255, 2:255-257 or 2:255:3-7
  rawi voices <provider> [search]
  rawi library [--provider id] [--tag t]     saved voices (they work as presets too)
  rawi library save <name> --provider id --voice v [--model m] [--style "…"] [--tags a,b] [--notes "…"]
  rawi library apply <name> <project> [--character Fox | --keys a,b]   (default: the project voice)
  rawi library delete <name>
  rawi switch-provider <project> <provider> [--model m] [--voice place=id …] [--apply]
                                             move a whole project; without --apply, shows the plan
  rawi lexicon [project]                     list entries (project + global)
  rawi lexicon add <word> [--replace "…"] [--ipa raːwiː] [--project p] [--note "…"]
  rawi lexicon remove <id>
  rawi key add <provider> [--label name]     add a key, read from stdin;
                                             several keys are tried in order when one is used up
  rawi key list [provider]                   keys, today's characters, which are resting
  rawi key test <provider> [key-id]
  rawi key remove <key-id>
  rawi local [voxarium] [status|start|download]   local engine: check, start, or fetch its installer
  rawi crowd link <project> --server <url> [--slug s] [--title "…"] [--description "…"]
                  [--source <project>] [--source-lang ar] [--approvals 3] [--closed|--open]
                                             where volunteers check this project (crowd page)
  rawi crowd publish <project> [--keys a,b]  send text + audio to the crowd page
  rawi crowd pull <project> [--approve]      read votes back; winning recordings become takes
  rawi crowd status <project>                last results, without calling the page
  rawi crowd apply <project> <key>           use the crowd's text fix for a line
  rawi crowd unlink <project>
  rawi usage
`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
const has = (args: string[], name: string) => args.includes(`--${name}`);
const list = (v?: string) =>
  v
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
const dropText = (d: Record<string, string[]>) =>
  Object.keys(d).length
    ? `\nDropped (not supported by the new provider):\n${Object.entries(d)
        .map(([k, v]) => `  ${k}: ${v.join(', ')}`)
        .join('\n')}`
    : '';
const print = (v: unknown) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main(argv: string[]) {
  const [cmd, ...args] = argv;
  const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1]?.startsWith('--')));
  switch (cmd) {
    case 'mcp': {
      const { runMcp } = await import('./mcp.ts');
      return runMcp();
    }
    case 'projects':
      return print(
        core
          .listProjects()
          .map((p) => `${p.name}  (${p.lineCount} lines, ${p.approvedCount} approved)  ${p.id}`)
          .join('\n') || 'No projects yet.',
      );
    case 'create':
      return print(core.createProject({ name: pos[0] ?? '', language: flag(args, 'lang') }));
    case 'import': {
      const [project, file] = pos;
      if (!project || !file) throw new Error('rawi import <project> <file>');
      return print(
        core.importScript(project, fs.readFileSync(file, 'utf8'), {
          format: flag(args, 'format') as core.ImportFormat | undefined,
          fileName: path.basename(file),
        }),
      );
    }
    case 'import-audio':
      return print(await core.importAudioFolder(pos[0] ?? '', pos[1] ?? ''));
    case 'lines':
      return print(
        core
          .getLines(pos[0] ?? '', { status: list(flag(args, 'status')) as core.LineStatus[] | undefined })
          .map((l) => `${l.status.padEnd(9)} ${l.key}\t${l.tashkeel || l.text}`)
          .join('\n'),
      );
    case 'estimate': {
      const e = core.estimate(pos[0] ?? '', { keys: list(flag(args, 'keys')), onlyMissing: has(args, 'missing') });
      return print({ toGenerate: e.toGenerate, cached: e.cached, chars: e.chars, byProvider: e.byProvider });
    }
    case 'generate': {
      const { results } = await core.generate(pos[0] ?? '', {
        keys: list(flag(args, 'keys')),
        onlyMissing: has(args, 'missing'),
        force: has(args, 'force'),
        autoApprove: has(args, 'approve'),
        source: 'cli',
        onProgress: (d, t, r) =>
          process.stderr.write(`[${d}/${t}] ${r.key} ${r.error ? `ERROR ${r.error}` : r.cached ? 'cached' : 'ok'}\n`),
      });
      const failed = results.filter((r) => r.error).length;
      print(`done: ${results.length - failed} ok, ${failed} failed`);
      if (failed) process.exitCode = 1;
      return;
    }
    case 'export': {
      const dir = flag(args, 'dir');
      const r = await core.exportProject(pos[0] ?? '', dir ? { dir } : {});
      return print({ dir: r.dir, written: r.written.length, skipped: r.skipped.length, manifest: r.manifest });
    }
    case 'check': {
      const stt = flag(args, 'stt');
      const r = await core.checkTakes(pos[0] ?? '', {
        keys: list(flag(args, 'keys')),
        which: has(args, 'all') ? 'all' : 'latest',
        stt: stt ? { engine: stt, model: flag(args, 'model') } : undefined,
        force: has(args, 'force'),
        source: 'cli',
        onProgress: (d, t) => process.stderr.write(`\r${d}/${t}`),
      });
      process.stderr.write('\n');
      const bad = r.filter((x) => x.flags.length || x.error);
      return print(
        [
          ...bad.map(
            (x) =>
              `${x.key}\t${x.error ?? x.flags.join(', ')}${x.score !== undefined ? `  (heard ${Math.round(x.score * 100)}%)` : ''}`,
          ),
          `${r.length} checked, ${bad.length} need a look.`,
        ].join('\n'),
      );
    }
    case 'review': {
      const filter = has(args, 'flagged') ? 'flagged' : has(args, 'unchecked') ? 'unchecked' : 'all';
      const q = core.reviewQueue(pos[0] ?? '', filter);
      return print(
        q
          .map((x) => {
            const heard = x.take.qa?.stt;
            return `${x.key.padEnd(20)} ${x.flags.length ? x.flags.join(', ') : x.checked ? 'ok' : 'not checked'}${heard ? `  heard: ${heard.text}` : ''}`;
          })
          .join('\n') || 'Nothing waiting for review.',
      );
    }
    case 'tashkeel': {
      const project = pos[0];
      if (!project) throw new Error('rawi tashkeel <project> [--engine claude|gemini]');
      const r = await core.runTashkeel(project, {
        engine: flag(args, 'engine') ?? 'claude',
        model: flag(args, 'model'),
        keys: list(flag(args, 'keys')),
        onlyMissing: has(args, 'missing'),
        apply: has(args, 'apply'),
        context: flag(args, 'context'),
        source: 'cli',
        onProgress: (d, t) => process.stderr.write(`\r${d}/${t}`),
      });
      process.stderr.write('\n');
      const quran = (x: core.TashkeelRunResult) =>
        x.quranUnmarked ? `; Quran left alone (${x.quranUnmarked}): mark it with "rawi quran suggest"` : '';
      return print(
        r.map((x) => `${x.key}\t${x.error ?? `${x.changed} changed, ${x.rejected} rejected${quran(x)}`}`).join('\n'),
      );
    }
    case 'tashkeel-model': {
      if (pos[0] === 'download')
        await core.downloadLocalModel((d, t) => process.stderr.write(`\r${Math.round((d / (t || 1)) * 100)}%`));
      process.stderr.write('\n');
      return print(core.localModelStatus());
    }
    case 'tashkeel-show': {
      const t = core.byKey.get(pos[0] ?? '', pos[1] ?? '');
      const out = [`${t.key}: ${t.tashkeel ?? t.text}${t.freeForm ? '  (typed by hand)' : ''}`];
      t.base.forEach((w, i) => {
        const q = t.quran.find((s) => s.from <= i && i <= s.to);
        const c = t.candidates.map((x) => `${x.engine}:${x.words[i]}${x.rejected.includes(i) ? '✗' : ''}`).join('  ');
        out.push(
          `${String(i).padStart(3)} ${w}\t→ ${q ? `[Quran ${q.ref}]` : t.chosen[i]}${t.locks.includes(i) ? ' (locked)' : ''}\t${c}`,
        );
      });
      return print(out.join('\n'));
    }
    case 'quran': {
      const [sub, a, b, c, d, e] = pos;
      if (sub === 'download') return print(await core.downloadQuran());
      if (sub === 'text') return print(core.quranText(a ?? ''));
      if (sub === 'suggest')
        return print(
          core
            .suggestQuranSpans(a ?? '', list(flag(args, 'keys')))
            .map(
              (m) => `${m.key}\t${m.from}-${m.to}\t${m.ref}${m.ambiguous ? ' (also elsewhere: check)' : ''}\t${m.text}`,
            )
            .join('\n') || 'No unmarked Quran passages.',
        );
      if (sub === 'set') {
        if (!a || !b || c === undefined || d === undefined || !e)
          throw new Error('rawi quran set <project> <key> <from> <to> <ref>');
        return print(core.byKey.quran(a, b, { from: Number(c), to: Number(d), ref: e }).tashkeel);
      }
      throw new Error('rawi quran download | suggest | set | text');
    }
    case 'library': {
      const [sub, a, b] = pos;
      if (!sub || sub === 'list') {
        const all = core.listPresets({ provider: flag(args, 'provider'), tag: flag(args, 'tag') });
        return print(
          all
            .map(
              (p) =>
                `${p.name}\t${p.voicing.provider}/${p.voicing.voice}${p.voicing.model ? ` (${p.voicing.model})` : ''}${p.tags.length ? `  [${p.tags.join(', ')}]` : ''}${p.notes ? `  ${p.notes}` : ''}`,
            )
            .join('\n') || 'No saved voices yet.',
        );
      }
      if (sub === 'save') {
        const style = flag(args, 'style');
        const p = core.savePreset({
          name: a ?? '',
          voicing: {
            provider: flag(args, 'provider') ?? '',
            model: flag(args, 'model') ?? '',
            voice: flag(args, 'voice') ?? '',
            ...(style ? { style } : {}),
          },
          tags: list(flag(args, 'tags')),
          notes: flag(args, 'notes'),
        });
        return print(`Saved "${p.name}".`);
      }
      if (sub === 'apply') {
        const ch = flag(args, 'character');
        const keys = list(flag(args, 'keys'));
        const target: core.PresetTarget = ch
          ? { to: 'character', name: ch }
          : keys
            ? { to: 'lines', keys }
            : { to: 'default' };
        core.applyPreset(b ?? '', a ?? '', target);
        return print(
          `Applied "${a}" to ${ch ? `character ${ch}` : keys ? `${keys.length} line(s)` : 'the project voice'}.`,
        );
      }
      if (sub === 'delete') {
        core.deletePreset(a ?? '');
        return print(`Deleted "${a}".`);
      }
      throw new Error('rawi library [list] | save | apply | delete');
    }
    case 'switch-provider': {
      const [project, prov] = pos;
      if (!project || !prov) throw new Error('rawi switch-provider <project> <provider> [--apply]');
      const voices: Record<string, string> = {};
      args.forEach((x, i) => {
        if (x !== '--voice') return;
        const [place, id] = (args[i + 1] ?? '').split('=');
        if (place && id) voices[place] = id;
      });
      const opts = { provider: prov, model: flag(args, 'model'), voices };
      if (has(args, 'apply')) {
        const r = await core.applyProviderSwitch(project, opts);
        return print(`Switched ${r.changed} place(s). Generate again to hear the new voices.${dropText(r.dropped)}`);
      }
      const plan = await core.planProviderSwitch(project, opts);
      const rows = plan.places.map(
        (p) =>
          `${p.id.padEnd(22)} ${p.from.provider}/${p.from.voice}${p.gender ? ` (${p.gender})` : ''}  →  ${voices[p.id] ?? p.voice}`,
      );
      return print(
        [
          `${plan.provider} · ${plan.model}`,
          ...(rows.length ? rows : ['Nothing to switch: the project already uses this provider.']),
          ...plan.warnings.map((w) => `! ${w.message}`),
          dropText(plan.dropped),
          rows.length ? '\nChange a voice with --voice <place>=<id>; add --apply to switch.' : '',
        ]
          .filter(Boolean)
          .join('\n'),
      );
    }
    case 'lexicon': {
      const [sub, a] = pos;
      if (sub === 'add') {
        const project = flag(args, 'project');
        core.addLexiconEntry({
          projectId: project ? core.getProject(project).id : null,
          word: a ?? '',
          replacement: flag(args, 'replace'),
          phoneme: flag(args, 'ipa'),
          note: flag(args, 'note'),
        });
        return print('Added.');
      }
      if (sub === 'remove') {
        core.deleteLexiconEntry(a ?? '');
        return print('Removed.');
      }
      const pid = sub ? core.getProject(sub).id : undefined;
      return print(
        core
          .listLexicon(pid)
          .map(
            (e) =>
              `${e.id}  ${e.word}${e.replacement ? ` → ${e.replacement}` : ''}${e.phoneme ? `  /${e.phoneme}/` : ''}${e.projectId ? '' : '  (global)'}${e.note ? `  ${e.note}` : ''}`,
          )
          .join('\n') || 'No lexicon entries.',
      );
    }
    case 'voices': {
      const id = pos[0] ?? 'gemini';
      const v = await core.provider(id).listVoices(core.getKey(id) ?? '', pos[1]);
      return print(v.map((x) => `${x.id}\t${x.name}\t${x.description ?? ''}`).join('\n'));
    }
    case 'key': {
      const sub = pos[0];
      if (sub === 'list' || sub === 'status') {
        const ids = pos[1] ? [pos[1]] : core.PROVIDERS.map((p) => p.id);
        const out: string[] = [];
        for (const id of ids) {
          const keys = core.keyStatus(id);
          const keyless = core.provider(id).needsKey === false;
          out.push(
            `${id}: ${keyless ? 'runs locally, no key needed' : keys.length ? `${keys.length} key(s)` : 'no key'}`,
          );
          for (const k of keys) {
            const rest = k.resting
              .map((r) => `resting${r.model ? ` for ${r.model}` : ''} until ${new Date(r.until).toLocaleTimeString()}`)
              .join(', ');
            out.push(
              `  ${k.id}  ${k.label} ${k.hint}${k.enabled ? '' : ' (off)'}  today ${k.charsToday} chars${rest ? `  ${rest}` : ''}`,
            );
          }
        }
        return print(out.join('\n'));
      }
      if ((sub === 'add' || sub === 'set') && pos[1]) {
        core.provider(pos[1]);
        if (process.stdin.isTTY)
          process.stderr.write(`Paste the ${pos[1]} key, then Enter and Ctrl+Z (Windows) / Ctrl+D:\n`);
        const value = await readStdin();
        const k = core.addKey(pos[1], value, flag(args, 'label'));
        return print(`Saved ${k.label} (${k.hint}) as ${k.id} in the system keychain.`);
      }
      if (sub === 'test' && pos[1]) {
        const ids = pos[2]
          ? [pos[2]]
          : core.provider(pos[1]).needsKey === false
            ? ['local']
            : core.listKeys(pos[1]).map((k) => k.id);
        for (const id of ids) {
          const r = await core.testKey(pos[1], id);
          print(`${id}: ${r.ok ? 'OK' : r.error}`);
        }
        return;
      }
      if (sub === 'remove' && pos[1]) {
        core.removeKey(pos[1]);
        return print(`Removed ${pos[1]}.`);
      }
      throw new Error('rawi key add <provider> | list [provider] | test <provider> [id] | remove <id>');
    }
    case 'local': {
      const SUBS = ['status', 'start', 'download'];
      const [id = 'voxarium', sub0] = SUBS.includes(pos[0] ?? '') ? ['voxarium', pos[0]] : [pos[0], pos[1]];
      const l = core.provider(id).local;
      if (!l) throw new Error(`${id} is not a local app.`);
      const sub = sub0 ?? 'status';
      if (sub === 'start') return print(l.launch() ? `Starting ${l.name}…` : `Don't know how to start ${l.name}.`);
      if (sub === 'download') {
        const inst = await l.latestInstaller();
        if (!inst) return print(`No installer for this system yet. Download page: ${l.downloadPage}`);
        const dir = flag(args, 'dir') ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? '.', 'Downloads');
        const file = await core.downloadInstaller(inst, dir, (d, t) =>
          process.stderr.write(`\r${Math.round((d / (t || 1)) * 100)}%`),
        );
        return print(
          `\n${file}${inst.sha256 ? ' (checksum verified)' : ''}. Run it to install ${l.name} ${inst.version}.`,
        );
      }
      const s = await l.status();
      return print({ ...s, downloadPage: s.state === 'missing' ? l.downloadPage : undefined });
    }
    case 'crowd': {
      const [sub, project = '', key] = pos;
      if (!project) throw new Error('rawi crowd link|publish|pull|status|apply|unlink <project>');
      switch (sub) {
        case 'link': {
          const open = has(args, 'closed') ? false : has(args, 'open') ? true : undefined;
          const approvals = flag(args, 'approvals');
          return print(
            core.setCrowdLink(project, {
              server: flag(args, 'server'),
              slug: flag(args, 'slug'),
              title: flag(args, 'title'),
              description: flag(args, 'description'),
              sourceProject: flag(args, 'source'),
              sourceLang: flag(args, 'source-lang'),
              approvals: approvals ? Number(approvals) : undefined,
              open,
            }),
          );
        }
        case 'publish':
          return print(await core.publishCrowd(project, { keys: list(flag(args, 'keys')) }));
        case 'pull': {
          const r = await core.pullCrowd(project, { approveVerified: has(args, 'approve') });
          return print({ url: r.url, totals: r.totals, imported: r.imported, approved: r.approved });
        }
        case 'status': {
          const s = core.crowdStatus(project);
          return print(
            [
              s.url ? `${s.url}` : 'Not published.',
              `items ${s.totals.items} · verified ${s.totals.verified} · needs a fix ${s.totals.disputed} · open ${s.totals.open}`,
              ...s.lines
                .filter((l) => l.textFix || l.audioFix || l.status === 'disputed')
                .map(
                  (l) =>
                    `${l.key.padEnd(20)} ${l.status}${l.textFix ? `  text fix (${l.textFix.score}${l.textFix.verified ? ', verified' : ''}): ${l.textFix.text}` : ''}${l.audioFix ? `  recording by ${l.audioFix.by ?? 'a volunteer'} (${l.audioFix.score})${l.audioFix.takeId ? ' imported' : ''}` : ''}`,
                ),
            ].join('\n'),
          );
        }
        case 'apply': {
          if (!key) throw new Error('rawi crowd apply <project> <key>');
          const l = core.applyCrowdText(project, key);
          return print(`${l.key}: ${l.text}`);
        }
        case 'unlink':
          core.removeCrowdLink(project);
          return print('Unlinked (nothing was removed from the crowd page).');
        default:
          throw new Error('rawi crowd link|publish|pull|status|apply|unlink <project>');
      }
    }
    case 'usage':
      return print({ today: core.usageToday(), last30Days: core.usageSummary(30) });
    default:
      return print(HELP);
  }
}

main(process.argv.slice(2)).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
