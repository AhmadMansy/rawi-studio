import { data } from 'react-router';
import { currentUser } from './auth.server';
import { adminEmails } from './db.server';

/** The signed-in admin, or a 404 for anyone else (the admin pages are not advertised). */
export async function requireAdmin(request: Request) {
  const user = await currentUser(request);
  if (!user || !adminEmails().includes(user.email.toLowerCase())) throw data(null, { status: 404 });
  return user;
}

type Cell = string | number | boolean | null | undefined;

/**
 * CSV for spreadsheets: a UTF-8 BOM so Excel reads Arabic correctly, CRLF line ends, and cells that start
 * with = + - @ are prefixed with ' so a volunteer's text can never run as a formula.
 */
export function csv(header: string[], rows: Cell[][], filename: string): Response {
  const cell = (v: Cell) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const body = [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  return new Response(`﻿${body}\r\n`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}

export const isoTime = (ms: number | null | undefined) =>
  ms ? new Date(ms).toISOString().slice(0, 19).replace('T', ' ') : '';
