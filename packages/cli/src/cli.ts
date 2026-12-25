#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '@rawi/core';

const HELP = `Rawi Studio CLI

  rawi mcp                                   run the MCP server on stdio (any MCP client)
  rawi serve [--port 3917]                   local HTTP API: REST, OpenAI-compatible /v1/audio/speech,
                                             MCP over HTTP at /mcp (token: rawi api token)
  rawi api token [--rotate]                  show (or replace) the local API token
  rawi connect [client] [--http] [--install|--uninstall]
                                             MCP setup for Claude Code/Desktop, Cursor, VS Code, Windsurf,
                                             Codex, Gemini CLI, Zed, LM Studio…: prints the config or writes it
  rawi projects                              list projects
  rawi create <name> [--lang ar]             create a project
  rawi import <project> <file> [--format csv|tsv|json|yaml|text|srt|markdown]
  rawi import-audio <project> <dir>          bring existing clips in as takes
  rawi lines <project> [--status draft,failed]
  rawi models [list | download <id> [--accept] | remove <id>]
                                             models on this computer, free and offline: transcription, noise
                                             removal, speakers, search, sound effects, music…
  rawi estimate <project> [--keys a,b] [--missing]
  rawi generate <project> [--keys a,b] [--missing] [--force] [--approve] [--batch auto|on|off] [--economy]
                [--variations 3]             several different takes of each line, to pick from
                                             --batch: lines with one voice share a request (auto: where the
                                             provider limits or charges for requests); --economy: the
                                             cheaper, slower tier where there is one (Gemini flex)
  rawi export <project> [--dir <folder>] [--watermark]
  rawi check <project> [--keys a,b] [--all] [--stt local|elevenlabs|openai] [--model m] [--force]
                                             QA: audio checks (free); --stt also hears takes back
                                             (local: free, on this computer; the others are paid)
  rawi best <project> [--keys a,b] [--approve]   takes from best to worst (after rawi check --all)
  rawi clean <take> [--strength 0.8]         new take without background noise
  rawi convert <project> <key> --voice <clone-id> [--take id | --file me.wav]   act a line in another voice;
                [--voice-take id --consent]  or copy the voice of a take, with its owner's consent
  rawi recite <project> [--keys a,b]         compare Quran takes with the verified text (words to recheck)
  rawi dialect <take>                        which Arabic a take sounds like (a hint)
  rawi watermark <file>                      whose Rawi watermark a file carries
  rawi find <project> "<meaning>"            lines by meaning, in any language
  rawi similar <project>                     lines that say nearly the same thing
  rawi sounds suggest <project> [--keys a,b] [--no-music] [--add]   sounds the script calls for
  rawi sounds search "<description>"         your own sounds that fit it
  rawi sounds use <project> <key> <file>     make a found sound a take of a line
  rawi sounds folder [add|remove <dir>]      folders of your own sounds
  rawi review <project> [--flagged|--unchecked]   lines waiting for a decision, doubtful first
  rawi tashkeel <project> [--engine claude|gemini|rawi-local|mishkal|tashkeel-endpoint] [--model id] [--keys a,b] [--missing] [--apply]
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
  rawi sidecar status | install <engine> | start | stop | remove | log
                                             local models in Rawi's own Python (chatterbox: Arabic +
                                             cloning, MIT; silma: Arabic + English, own tashkeel,
                                             cloning, Apache-2.0; kokoro: fast, Apache-2.0); free and offline
  rawi crowd link <project> --server <url> [--slug s] [--title "…"] [--description "…"]
                  [--source <project>] [--source-lang ar] [--approvals 3] [--closed|--open]
                                             where volunteers check this project (crowd page)
  rawi crowd publish <project> [--keys a,b]  send text + audio to the crowd page
  rawi crowd pull <project> [--approve]      read votes back; winning recordings become takes
  rawi crowd status <project>                last results, without calling the page
  rawi crowd apply <project> <key>           use the crowd's text fix for a line
  rawi crowd unlink <project>
  rawi translate <project> --to <lang> [--target name] [--engine claude|gemini] [--model m]
                 [--missing] [--context "…"] [--keys a,b]   paired project with the same keys
  rawi transcribe <project> <audio-or-video> [--engine local|elevenlabs|openai] [--language ar] [--pause 700]
                [--speakers [n]] [--remove-voices]   a character per speaker; keep only music and effects
                                             timed lines from a recording (first step of dubbing)
  rawi background <project> <audio-or-video>   dub over its music and effects, without its voices
  rawi assemble <project> [--mode sequence|timeline] [--format mp3|m4a|wav|ogg] [--out file]
                [--bed original.mp4] [--video original.mp4] [--gap 350]   one file: audiobook or dub track
  rawi import-book <project> <file.epub|file.md|file.txt>   long text → paragraph lines with chapters
  rawi speak <text> [--voice "library name"] [--out file]  say something with a saved voice
  rawi design <provider> "<description>" [--text "…"]       candidate voices from a description
  rawi design-save <provider> <previewId> <name> ["description"]
  rawi clone <provider> <name> <file…> --consent [--by "who confirmed"] [--denoise] [--clean] [--transcript "…"]
                                             only with the speaker's consent
  rawi takes <project> <key>                 takes of a line with their words (index:word)
  rawi splice <project> <key> <from> <to> [--base take] [--donor take] [--donor-range 2-3] [--approve]
                                             fix words of a take with the same words from another take
  rawi webhook list | add <url> [--events a,b] | remove <id> | test <id> | log <id>
  rawi history <project> [--key k] [--limit 20]    revisions, newest first
  rawi history show <project> <rev>          what a revision changed
  rawi undo <project> [rev] | redo <project>
  rawi checkpoint <project> [list | add <name> | compare <name> | restore <name> | delete <name>]
  rawi replace <project> <find> <with> [--fields text,tashkeel,notes] [--whole] [--case] [--apply]
                                             without --apply, shows what would change
  rawi bundle save <project> <file.rawi> [--takes approved|all|none]   project as one file
  rawi bundle open <file.rawi> [--name n]    as a new project
  rawi usage [--days 30]                     requests, characters and estimated cost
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
const costFlags = (args: string[]): Pick<core.SelectOptions, 'batch' | 'economy'> => {
  const batch = flag(args, 'batch');
  if (batch && !['auto', 'on', 'off'].includes(batch)) throw new Error('--batch is auto, on or off.');
  return {
    ...(batch ? { batch: batch as 'auto' | 'on' | 'off' } : {}),
    ...(has(args, 'economy') ? { economy: true } : {}),
  };
};
const undoText = (r: core.RestoreResult | null, none: string) =>
  r ? [`${r.changed} changed.`, ...r.conflicts.map((c) => `left alone: ${c.key} (${c.reason})`)].join('\n') : none;
const changeText = (list: core.Change[]) =>
  list
    .map((c) =>
      [
        `${{ add: '+', edit: '~', remove: '-' }[c.op]} ${c.entity === 'line' ? '' : `${c.entity} `}${c.key}`,
        ...c.fields.map((f) => `    ${f.field}: ${f.before ?? '∅'} → ${f.after ?? '∅'}`),
      ].join('\n'),
    )
    .join('\n');
const percent = (share: number) => {
  process.stderr.write(`\r${Math.round(share * 100)}%   `);
};
const print = (v: unknown) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main(argv: string[]) {
  const [cmd, ...args] = argv;
  const rest = args;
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
      const e = core.estimate(pos[0] ?? '', {
        keys: list(flag(args, 'keys')),
        onlyMissing: has(args, 'missing'),
        ...costFlags(args),
      });
      return print({
        toGenerate: e.toGenerate,
        cached: e.cached,
        chars: e.chars,
        requests: e.requests,
        costUsd: e.cost,
        byProvider: e.byProvider,
      });
    }
    case 'generate': {
      const { results } = await core.generate(pos[0] ?? '', {
        keys: list(flag(args, 'keys')),
        onlyMissing: has(args, 'missing'),
        force: has(args, 'force'),
        autoApprove: has(args, 'approve'),
        ...(flag(args, 'variations') ? { variations: Number(flag(args, 'variations')) } : {}),
        ...costFlags(args),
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
      const r = await core.exportProject(pos[0] ?? '', {
        ...(dir ? { dir } : {}),
        ...(has(args, 'watermark') ? { watermark: true } : {}),
      });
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
      if (!project)
        throw new Error('rawi tashkeel <project> [--engine claude|gemini|rawi-local|mishkal|tashkeel-endpoint]');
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
    case 'sidecar': {
      const [sub = 'status', engine] = pos;
      switch (sub) {
        case 'install': {
          if (!engine)
            throw new Error(
              `rawi sidecar install <engine>   (${core.SIDECAR_ENGINES.map((e) => `${e.id}: ${e.license}`).join('; ')})`,
            );
          await core.installSidecarEngine(engine, { onLine: (l) => process.stderr.write(`${l}\n`) });
          return print(
            `Installed. Use it with --provider sidecar --model ${engine}; the model downloads on first use.`,
          );
        }
        case 'start': {
          // Left running after the command ends; `rawi sidecar stop` ends it.
          const t = await core.startSidecar({ detached: true });
          return print(`Local models are running at ${t.url}.`);
        }
        case 'stop':
          return print((await core.stopSidecar()) ? 'Stopped.' : 'It was not running.');
        case 'remove':
          await core.removeSidecar();
          return print('Removed the Python environment and the downloaded models (cloned voices are kept).');
        case 'log':
          return print(core.sidecarLog(60) || '(empty)');
        default: {
          const st = await core.sidecarStatus({ disk: true, includeTest: true });
          return print({
            state: st.state,
            python: st.python,
            environment: st.environment,
            device: st.device,
            url: st.url,
            diskMB: st.diskBytes === undefined ? undefined : Math.round(st.diskBytes / 1e6),
            dir: st.dir,
            engines: st.engines.map((e) => ({
              id: e.id,
              installed: e.installed,
              loaded: e.loaded,
              arabic: e.arabic,
              clone: e.clone,
              license: e.license,
            })),
          });
        }
      }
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
    case 'serve': {
      const { startServer } = await import('./server.ts');
      const port = flag(rest, 'port') ? Number(flag(rest, 'port')) : undefined;
      const s = await startServer({ port, log: has(rest, 'quiet') ? undefined : (l) => console.error(l) });
      console.error(
        `Rawi Studio API on ${s.url}\n  REST      ${s.url}/v1  (OpenAPI: ${s.url}/openapi.json)\n  OpenAI    ${s.url}/v1/audio/speech\n  MCP       ${s.url}/mcp\n  Token     rawi api token\nCtrl+C to stop.`,
      );
      await new Promise<void>((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
      await s.close();
      return;
    }
    case 'api': {
      if (rest[0] !== 'token') throw new Error('rawi api token [--rotate]');
      return print(has(rest, 'rotate') ? core.rotateApiToken() : core.apiToken());
    }
    case 'connect':
      return connect(rest);
    case 'translate': {
      const [project] = rest;
      const to = flag(rest, 'to');
      if (!project || !to) throw new Error('rawi translate <project> --to <lang>');
      const r = await core.translateProject(project, {
        language: to,
        target: flag(rest, 'target'),
        engine: flag(rest, 'engine'),
        model: flag(rest, 'model'),
        keys: list(flag(rest, 'keys')),
        onlyMissing: has(rest, 'missing'),
        context: flag(rest, 'context'),
        source: 'cli',
        onProgress: (d, t) => process.stderr.write(`\r${d}/${t}`),
      });
      process.stderr.write('\n');
      return print({
        project: r.project.name,
        translated: r.translated,
        copied: r.copied,
        unchanged: r.unchanged,
        failed: r.failed,
      });
    }
    case 'transcribe': {
      const [project, file] = rest;
      if (!project || !file) throw new Error('rawi transcribe <project> <file>');
      return print(
        await core.transcribeToLines(project, path.resolve(file), {
          engine: flag(rest, 'engine'),
          model: flag(rest, 'model'),
          language: flag(rest, 'language'),
          pauseMs: flag(rest, 'pause') ? Number(flag(rest, 'pause')) : undefined,
          speakers: has(rest, 'speakers') ? Number(flag(rest, 'speakers')) || true : undefined,
          removeVoices: has(rest, 'remove-voices'),
          onProgress: (step, share) => process.stderr.write(`\r${step} ${Math.round(share * 100)}%   `),
          source: 'cli',
        }),
      );
    }
    case 'background': {
      const [project, file] = rest;
      if (!project || !file) throw new Error('rawi background <project> <audio-or-video>');
      return print(await core.useBackground(project, path.resolve(file), { onProgress: percent }));
    }
    case 'models': {
      const [action = 'list', id] = pos;
      if (action === 'list')
        return print(
          core
            .audioModels()
            .map(
              (m) =>
                `${m.ready ? '✓' : ' '} ${m.id.padEnd(16)} ${String(Math.round(m.bytes / 1e6)).padStart(5)} MB  ${m.label}  (${m.license})`,
            )
            .join('\n'),
        );
      if (!id) throw new Error('rawi models download <id> | remove <id>');
      if (action === 'remove') {
        await core.removeModel(id);
        return print('Removed.');
      }
      if (action !== 'download') throw new Error('rawi models [list | download <id> | remove <id>]');
      const m = core.audioModels().find((x) => x.id === id);
      if (m?.terms && !m.accepted) {
        if (!has(args, 'accept')) {
          print([`${m.label}: ${m.license}`, ...m.terms.points, ...m.terms.links.map((l) => l.url)].join('\n  '));
          throw new Error('Read the terms, then run the command again with --accept to agree to them.');
        }
        core.acceptModelTerms(id);
      }
      await core.downloadModel(id, { onProgress: (done, total) => percent(total ? done / total : 0) });
      return print(`\n${id} is ready.`);
    }
    case 'best':
      return print(
        core
          .rankTakes(pos[0] ?? '', { keys: list(flag(args, 'keys')), approve: has(args, 'approve') })
          .map((l) =>
            [
              `${l.key}${l.approved ? '  (approved the first)' : ''}`,
              ...l.takes.map(
                (t) =>
                  `  ${t.takeId}  ${t.score}${t.naturalness !== undefined ? `  natural ${t.naturalness}` : ''}${t.heard !== undefined ? `  heard ${Math.round(t.heard * 100)}%` : ''}${t.flags ? `  ${t.flags} flags` : ''}`,
              ),
            ].join('\n'),
          )
          .join('\n') || 'No checked takes. Run rawi check <project> --all first.',
      );
    case 'clean': {
      const strength = flag(args, 'strength');
      const t = await core.denoiseTake(pos[0] ?? '', {
        ...(strength ? { strength: Number(strength) } : {}),
        source: 'cli',
      });
      return print({ id: t.id, file: t.file });
    }
    case 'convert': {
      const [project, key] = pos;
      const line = key ? core.getLines(project ?? '', { keys: [key] })[0] : undefined;
      if (!line) throw new Error('rawi convert <project> <key> --voice <clone-id>');
      const file = flag(args, 'file');
      const t = await core.convertVoice({
        lineId: line.id,
        ...(file
          ? { audio: { data: fs.readFileSync(file), ext: path.extname(file) } }
          : { takeId: flag(args, 'take') ?? line.approvedTakeId ?? core.listTakes(line.id)[0]?.id }),
        voice: flag(args, 'voice'),
        voiceTakeId: flag(args, 'voice-take'),
        consent: has(args, 'consent'),
        source: 'cli',
      });
      return print({ id: t.id, file: t.file });
    }
    case 'recite': {
      const out: string[] = [];
      for (const l of core.getLines(pos[0] ?? '', { keys: list(flag(args, 'keys')) })) {
        const take = l.approvedTakeId ?? core.listTakes(l.id)[0]?.id;
        if (!take || !core.quranSpansOf(l.id).length) continue;
        const r = await core.checkRecitation(take);
        out.push(
          `${l.key}: ${r.doubts.length ? r.doubts.map((d) => `${d.word} (${d.heard ?? '—'})`).join('، ') : 'every word was heard'}`,
        );
      }
      return print(
        `${out.join('\n') || 'No takes of lines with a marked Quran passage.'}\nThis only finds words to listen to again; it does not judge tajweed.`,
      );
    }
    case 'dialect':
      return print(await core.guessDialect(pos[0] ?? ''));
    case 'watermark':
      return print(await core.whoseSound(path.resolve(pos[0] ?? '')));
    case 'find':
      return print(
        (await core.searchLines(pos[0] ?? '', pos[1] ?? ''))
          .map((l) => `${l.score.toFixed(2)}  ${l.key}\t${l.text}`)
          .join('\n'),
      );
    case 'similar':
      return print(
        (await core.similarLines(pos[0] ?? ''))
          .map((s) => `${s.score.toFixed(2)}  ${s.a.key}: ${s.a.text}\n      ${s.b.key}: ${s.b.text}`)
          .join('\n') || 'No lines that nearly repeat each other.',
      );
    case 'sounds': {
      const [action, a, b, c] = args.filter((x, i) => !x.startsWith('--') && args[i - 1] !== '--keys');
      if (action === 'suggest' && a) {
        const ideas = await core.suggestSounds(a, {
          keys: list(flag(args, 'keys')),
          music: !has(args, 'no-music'),
          source: 'cli',
        });
        const text = ideas.map((i) => `${i.after} → ${i.key} (${i.seconds} s${i.loop ? ', loop' : ''}): ${i.prompt}`);
        if (has(args, 'add')) text.push(`Added ${core.addSounds(a, ideas).added}.`);
        return print(text.join('\n') || 'Nothing to suggest.');
      }
      if (action === 'search' && a)
        return print(
          (await core.searchSounds(a, { source: 'cli', onProgress: (d, t) => percent(d / t) }))
            .map((s) => `${s.score.toFixed(2)}  ${s.file}`)
            .join('\n'),
        );
      if (action === 'use' && a && b && c) {
        const line = core.getLines(a, { keys: [b] })[0];
        if (!line) throw new Error(`No line "${b}"`);
        return print({ id: (await core.useSound(line.id, path.resolve(c), 'cli')).id });
      }
      if (action === 'folder') {
        const dirs = core.getAppSettings()['sounds.folders'];
        const dir = b ? path.resolve(b) : '';
        if (a === 'add' && dir) {
          if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Not a folder: ${dir}`);
          core.setAppSettings({ 'sounds.folders': [...new Set([...dirs, dir])] });
        }
        if (a === 'remove' && dir) core.setAppSettings({ 'sounds.folders': dirs.filter((d) => d !== dir) });
        return print(core.getAppSettings()['sounds.folders'].join('\n') || 'No folders yet.');
      }
      throw new Error('rawi sounds suggest <project> | search "<description>" | use <project> <key> <file> | folder');
    }
    case 'assemble': {
      const [project] = rest;
      if (!project) throw new Error('rawi assemble <project>');
      const r = await core.assembleProject(project, {
        ...(flag(rest, 'mode') ? { mode: flag(rest, 'mode') as 'sequence' | 'timeline' } : {}),
        ...(flag(rest, 'format') ? { format: flag(rest, 'format') as core.AudioFormat } : {}),
        ...(flag(rest, 'out') ? { out: path.resolve(flag(rest, 'out') as string) } : {}),
        ...(flag(rest, 'bed') ? { bedFile: path.resolve(flag(rest, 'bed') as string) } : {}),
        ...(flag(rest, 'gap') ? { gapMs: Number(flag(rest, 'gap')) } : {}),
        keys: list(flag(rest, 'keys')),
        source: 'cli',
      });
      const video = flag(rest, 'video');
      const muxed = video
        ? await core.muxVideo(path.resolve(video), r.file, r.file.replace(/\.[^.]+$/, '.dubbed.mp4'))
        : null;
      return print({ ...r, ...(muxed ? { video: muxed } : {}) });
    }
    case 'import-book': {
      const [project, file] = rest;
      if (!project || !file) throw new Error('rawi import-book <project> <file>');
      if (/\.epub$/i.test(file)) {
        const b = core.epubLines(fs.readFileSync(file));
        return print({ title: b.title, ...core.upsertLines(project, b.lines) });
      }
      const fmt = /\.(md|markdown)$/i.test(file) ? 'markdown' : 'book';
      return print(core.importScript(project, fs.readFileSync(file, 'utf8'), { format: fmt }));
    }
    case 'speak': {
      const text = rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--')).join(' ');
      const name = flag(rest, 'voice');
      const preset = name ? core.listPresets().find((p) => p.name.toLowerCase() === name.toLowerCase()) : undefined;
      if (name && !preset) throw new Error(`No saved voice "${name}" (rawi library).`);
      const v = preset?.voicing ?? core.listProjects()[0]?.settings.voicing ?? core.defaultProjectSettings().voicing;
      const r = await core.speak(v, text, { source: 'cli' });
      const out = flag(rest, 'out');
      if (out) fs.copyFileSync(r.file, out);
      return print(out ?? r.file);
    }
    case 'design': {
      const [prov, description] = rest;
      if (!prov || !description) throw new Error('rawi design <provider> "<description>"');
      return print(await core.designVoice(prov, { description, text: flag(rest, 'text') }, 'cli'));
    }
    case 'design-save': {
      const [prov, previewId, name, description] = rest;
      if (!prov || !previewId || !name) throw new Error('rawi design-save <provider> <previewId> <name>');
      return print(await core.saveDesignedVoice(prov, { previewId, name, description: description ?? '' }));
    }
    case 'clone': {
      const [prov, name, ...files] = rest.filter(
        (a, i) => !a.startsWith('--') && rest[i - 1] !== '--by' && rest[i - 1] !== '--transcript',
      );
      if (!prov || !name || !files.length) throw new Error('rawi clone <provider> <name> <file…> --consent');
      return print(
        await core.cloneVoice(
          prov,
          {
            name,
            files: files.map((f) => path.resolve(f)),
            consent: has(rest, 'consent'),
            consentBy: flag(rest, 'by'),
            removeNoise: has(rest, 'denoise'),
            cleanFirst: has(rest, 'clean'),
            transcript: flag(rest, 'transcript'),
          },
          'cli',
        ),
      );
    }
    case 'takes': {
      const [project, key] = rest;
      if (!project || !key) throw new Error('rawi takes <project> <key>');
      const line = core.getLines(core.getProject(project).id, { keys: [key] })[0];
      if (!line) throw new Error(`No line "${key}"`);
      return print(
        core.listTakes(line.id).map((t) => ({
          id: t.id,
          approved: t.id === line.approvedTakeId,
          provider: t.provider,
          voice: t.voice,
          durationMs: t.durationMs,
          words: t.timings?.map((w, i) => `${i}:${w.word}`).join(' ') ?? null,
          spliced: Boolean(t.settings.splice),
        })),
      );
    }
    case 'splice': {
      const [project, key, from, to] = rest;
      if (!project || !key || from === undefined || to === undefined)
        throw new Error('rawi splice <project> <key> <from> <to> [--base take] [--donor take]');
      const line = core.getLines(core.getProject(project).id, { keys: [key] })[0];
      if (!line) throw new Error(`No line "${key}"`);
      const takes = core.listTakes(line.id);
      const baseId = flag(rest, 'base') ?? line.approvedTakeId ?? takes[0]?.id;
      const donorId = flag(rest, 'donor') ?? takes.find((t) => t.id !== baseId && t.timings?.length)?.id;
      if (!baseId || !donorId) throw new Error('The line needs two takes with word timings (rawi check --stt …).');
      const range = flag(rest, 'donor-range')?.split('-').map(Number);
      return print(
        await core.spliceTakes({
          baseTakeId: baseId,
          from: Number(from),
          to: Number(to),
          donorTakeId: donorId,
          donorFrom: range?.[0],
          donorTo: range?.[1] ?? range?.[0],
          approve: has(rest, 'approve'),
          source: 'cli',
        }),
      );
    }
    case 'webhook': {
      const [sub, arg] = rest;
      switch (sub) {
        case 'add': {
          if (!arg) throw new Error('rawi webhook add <url> [--events a,b]');
          const r = core.addWebhook({ url: arg, events: list(flag(rest, 'events')) });
          return print(
            `Added ${r.webhook.id} for ${r.webhook.events.join(', ')}.\nSigning secret (shown once): ${r.secret}`,
          );
        }
        case 'remove':
          if (!arg) throw new Error('rawi webhook remove <id>');
          core.removeWebhook(arg);
          return print('Removed.');
        case 'test':
          if (!arg) throw new Error('rawi webhook test <id>');
          return print(await core.testWebhook(arg));
        case 'log':
          if (!arg) throw new Error('rawi webhook log <id>');
          return print(core.webhookDeliveries(arg));
        default:
          return print({ events: core.WEBHOOK_EVENTS, webhooks: core.listWebhooks() });
      }
    }
    case 'history': {
      if (pos[0] === 'show') return print(changeText(core.revisionChanges(pos[1] ?? '', pos[2] ?? '')));
      const revs = core.listRevisions(pos[0] ?? '', {
        key: flag(args, 'key'),
        limit: Number(flag(args, 'limit') ?? 20),
      });
      return print(
        revs
          .map((r) => {
            const what = [
              r.added && `+${r.added}`,
              r.edited && `~${r.edited}`,
              r.removed && `-${r.removed}`,
              r.settings && 'settings',
              r.lexicon && 'pronunciations',
            ].filter(Boolean);
            return `${r.rev}  ${new Date(r.at).toLocaleString()}  ${r.source.padEnd(3)}  ${what.join(' ')}  ${r.keys.join(', ')}${r.undone ? '  (undone)' : ''}`;
          })
          .join('\n') || 'No edits recorded yet.',
      );
    }
    case 'undo':
      return print(
        undoText(pos[1] ? core.undoRevision(pos[0] ?? '', pos[1]) : core.undoLast(pos[0] ?? ''), 'Nothing to undo.'),
      );
    case 'redo':
      return print(undoText(core.redoLast(pos[0] ?? ''), 'Nothing to redo.'));
    case 'checkpoint': {
      const [project = '', sub = 'list', name = ''] = pos;
      if (sub === 'add') return print(`Checkpoint "${core.createCheckpoint(project, name).name}" made.`);
      if (sub === 'compare') {
        const c = core.getCheckpoint(project, name);
        return print(changeText(core.changesSince(project, c.historyId)) || 'Nothing changed since.');
      }
      if (sub === 'restore') return print(undoText(core.restoreCheckpoint(project, name), ''));
      if (sub === 'delete') return core.deleteCheckpoint(project, name);
      return print(
        core
          .listCheckpoints(project)
          .map((c) => `${c.name}  ${new Date(c.at).toLocaleString()}  ${c.changedSince} changed since`)
          .join('\n') || 'No checkpoints yet.',
      );
    }
    case 'replace': {
      const [project = '', find = '', to = ''] = pos;
      const o = {
        find,
        replace: to,
        fields: list(flag(args, 'fields')) as core.ReplaceField[] | undefined,
        wholeWord: has(args, 'whole'),
        matchCase: has(args, 'case'),
      };
      const r = has(args, 'apply') ? core.replaceInLines(project, o) : core.planReplace(project, o);
      return print(
        [
          ...r.matches.map((m) => `${m.key} ${m.field}\n  - ${m.before}\n  + ${m.after}`),
          ...(r.quran.length ? [`Left alone (Quran): ${r.quran.join(', ')}`] : []),
          `${r.count} in ${r.lines} line(s)${has(args, 'apply') ? ' replaced.' : '. Add --apply to replace.'}`,
        ].join('\n'),
      );
    }
    case 'bundle': {
      const [sub, a = '', b = ''] = pos;
      if (sub === 'save')
        return print(
          core.exportBundle(a, b, { takes: flag(args, 'takes') as core.BundleOptions['takes'] | undefined }),
        );
      if (sub === 'open') {
        const r = core.importBundle(a, { name: flag(args, 'name') });
        return print(`Opened "${r.project.name}": ${r.lines} lines, ${r.takes} takes.`);
      }
      throw new Error('rawi bundle save <project> <file.rawi> | open <file.rawi>');
    }
    case 'usage':
      return print({ today: core.usageToday(), ...core.usageReport(Number(flag(args, 'days') ?? 30)) });
    default:
      return print(HELP);
  }
}

/* ---------------------------------------------------------------- connect */

/**
 * The node binary to write into client configs: a PATH entry (e.g. /opt/homebrew/bin/node) that points to
 * this same binary, so a Homebrew or nvm upgrade does not break the config; else this binary's path.
 */
function stableNode(): string {
  const real = fs.realpathSync(process.execPath);
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of process.platform === 'win32' ? ['node.exe'] : ['node']) {
      const p = path.join(dir, name);
      try {
        if (fs.realpathSync(p) === real) return p;
      } catch {
        /* not here */
      }
    }
  }
  return process.execPath;
}

async function connect(args: string[]) {
  const mc = await import('@rawi/core');
  const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cli.ts');
  const http = has(args, 'http');
  const port = core.getAppSettings()['api.port'];
  const server = {
    name: 'rawi-studio',
    stdio: { command: stableNode(), args: [cli, 'mcp'] },
    http: { url: `http://127.0.0.1:${port}/mcp`, token: http ? core.apiToken() : undefined },
  };
  const [client] = args.filter((a) => !a.startsWith('--'));
  if (!client) {
    const found = new Set(mc.detectMcpClients());
    return print(
      [
        'MCP clients (★ = found on this computer, ✓ = Rawi already added):',
        ...mc.MCP_CLIENTS.map(
          (c) =>
            `  ${found.has(c.id) ? '★' : ' '} ${mc.mcpInstalled(c.id, server.name) ? '✓' : ' '} ${c.id.padEnd(16)} ${c.label}${c.transports.includes('http') ? '' : '  (stdio only)'}`,
        ),
        '',
        'rawi connect <client>            print the config to paste',
        'rawi connect <client> --install  write it into the client (a .bak copy is kept)',
        'add --http to use the local API server (rawi serve / the app) instead of a process',
      ].join('\n'),
    );
  }
  const transport = http ? 'http' : 'stdio';
  if (has(args, 'uninstall')) return print(mc.uninstallMcp(client, server.name) ? 'Removed.' : 'Not there.');
  if (has(args, 'install'))
    return print(`Wrote ${mc.installMcp(client, server, transport)}. Restart the client to load Rawi Studio.`);
  const snip = mc.mcpSnippet(client, server, transport);
  return print(`${snip.path ? `# ${snip.path}\n` : ''}${snip.text}`);
}

main(process.argv.slice(2))
  .then(() => core.flushWebhooks())
  .catch(async (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    await core.flushWebhooks();
    process.exit(1);
  });
