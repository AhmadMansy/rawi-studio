import type { api } from './api.ts';
import { type Key, useI18n } from './i18n.ts';

type Change = Awaited<ReturnType<typeof api.revisionChanges>>[number];
type FieldChange = Change['fields'][number];

/** Words that stayed, went and came, by longest common subsequence. */
function wordDiff(a: string, b: string): { op: 'same' | 'del' | 'ins'; s: string }[] {
  const x = a.split(/(\s+)/).filter(Boolean);
  const y = b.split(/(\s+)/).filter(Boolean);
  // Very long texts are shown whole: the table below grows with the product of the lengths.
  if (x.length * y.length > 400_000)
    return [
      { op: 'del', s: a },
      { op: 'ins', s: b },
    ];
  const w = y.length + 1;
  const len = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      len[i * w + j] =
        x[i] === y[j]
          ? (len[(i + 1) * w + j + 1] as number) + 1
          : Math.max(len[(i + 1) * w + j] as number, len[i * w + j + 1] as number);
  const out: { op: 'same' | 'del' | 'ins'; s: string }[] = [];
  const push = (op: 'same' | 'del' | 'ins', s: string) => {
    const last = out.at(-1);
    if (last?.op === op) last.s += s;
    else out.push({ op, s });
  };
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      push('same', x[i++] as string);
      j++;
    } else if (i < x.length && (j >= y.length || (len[(i + 1) * w + j] as number) >= (len[i * w + j + 1] as number)))
      push('del', x[i++] as string);
    else push('ins', y[j++] as string);
  }
  return out;
}

const PROSE = new Set(['text', 'tashkeel', 'notes', 'style', 'voicing.style']);

export function FieldDiff({ f }: { f: FieldChange }) {
  const { t, lang } = useI18n();
  const known = `field_${f.field}`;
  // Settings are named by their path (voicing.voice); it is the same in both languages.
  const label = t(known as Key) ?? f.field;
  const show = (v: unknown) =>
    f.field === 'approved_take_id'
      ? t(v ? 'approvedSet' : 'approvedNone')
      : v === null || v === ''
        ? t('emptyValue')
        : String(v);
  return (
    <div className="field-diff">
      <span className="field-diff-name" lang={lang}>
        {label}
      </span>
      <span className="grow" dir="auto">
        {PROSE.has(f.field) && f.before && f.after ? (
          wordDiff(String(f.before), String(f.after)).map((p, i) =>
            p.op === 'same' ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed diff
              <span key={i}>{p.s}</span>
            ) : p.op === 'del' ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed diff
              <del key={i}>{p.s}</del>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed diff
              <ins key={i}>{p.s}</ins>
            ),
          )
        ) : (
          <>
            {f.before !== null && <del>{show(f.before)}</del>} <ins>{show(f.after)}</ins>
          </>
        )}
      </span>
    </div>
  );
}

const SIGN = { add: '+', edit: '~', remove: '−' } as const;

export function ChangeList({ changes, total }: { changes: Change[]; total?: number }) {
  const { t } = useI18n();
  const rest = (total ?? changes.length) - changes.length;
  return (
    <ul className="change-list">
      {changes.map((c) => (
        <li key={`${c.entity}-${c.id}`} className={c.op}>
          <div className="change-head">
            <span className="change-sign" aria-hidden>
              {SIGN[c.op]}
            </span>
            <span className="sr-only">
              {t(c.op === 'add' ? 'revAdded' : c.op === 'remove' ? 'revRemoved' : 'revEdited', { n: 1 })}
            </span>
            <bdi className="mono">{c.entity === 'project' ? t('revSettings') : c.key}</bdi>
          </div>
          {c.fields.map((f) => (
            <FieldDiff key={f.field} f={f} />
          ))}
        </li>
      ))}
      {rest > 0 && <li className="muted small">{t('moreChanges', { n: rest })}</li>}
    </ul>
  );
}
