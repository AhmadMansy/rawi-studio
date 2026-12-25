import { looseKey } from './arabic.ts';

/* Word-by-word comparison of what was written and what was heard (QA, splicing, shared requests). */

const DIGITS = /[\u{0660}-\u{0669}\u{06F0}-\u{06F9}]/gu;
/** Same word for comparison: no marks, alef/hamza/ta marbuta folded, digits as 0-9, no case. */
export const compareKey = (w: string) =>
  looseKey(w)
    .replace(DIGITS, (d) => String((d.codePointAt(0) as number) & 0xf))
    .toLowerCase();

export type AlignOp =
  | { op: 'match' | 'sub'; s: number; h: number }
  | { op: 'del'; s: number }
  | { op: 'ins'; h: number };

/** Word-level edit alignment of the script against what was heard. */
export function alignWords(script: string[], heard: string[]): AlignOp[] {
  const a = script.map(compareKey);
  const b = heard.map(compareKey);
  const n = a.length;
  const m = b.length;
  const d: number[][] = Array.from({ length: n + 1 }, (_, i) =>
    Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const row = d[i] as number[];
      const up = d[i - 1] as number[];
      row[j] = Math.min(
        (up[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
        (up[j] as number) + 1,
        (row[j - 1] as number) + 1,
      );
    }
  const ops: AlignOp[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const cur = (d[i] as number[])[j] as number;
    if (i > 0 && j > 0 && cur === ((d[i - 1] as number[])[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      ops.push({ op: a[i - 1] === b[j - 1] ? 'match' : 'sub', s: i - 1, h: j - 1 });
      i--;
      j--;
    } else if (i > 0 && cur === ((d[i - 1] as number[])[j] as number) + 1) {
      ops.push({ op: 'del', s: --i });
    } else {
      ops.push({ op: 'ins', h: --j });
    }
  }
  return ops.reverse();
}
