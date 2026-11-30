import type { Cell, Matrix, MatrixRow } from './agentMatrix.ts';

/** What `bulbboard agents` and `bulbboard skills` print: the matrix as an aligned text table. */

export interface MatrixScanInfo {
  files: number;
  filesRead: number;
  bytesRead: number;
  windowDays: number;
  ms: number;
}

export interface FormatOptions {
  now: number;
  /** Add the model and tools columns. */
  details?: boolean;
  /** Leave out rows nobody used. */
  usedOnly?: boolean;
}

const NOT_AVAILABLE = '—';
const MAX_DESCRIPTION = 70;

/** Anything that reaches the terminal without control characters in it. */
const safe = (text: string) => text.replace(/[\x00-\x1f\x7f]+/g, ' ');

function cellText(cell: Cell): string {
  if (cell.uses > 0) return String(cell.uses);
  return cell.available ? '0' : NOT_AVAILABLE;
}

function ago(at: number | null, now: number): string {
  if (at === null) return 'never';
  const ms = Math.max(0, now - at);
  if (ms >= 86_400_000) return `${Math.floor(ms / 86_400_000)}d ago`;
  if (ms >= 3_600_000) return `${Math.floor(ms / 3_600_000)}h ago`;
  return 'just now';
}

function short(text: string): string {
  const one = safe(text);
  return one.length > MAX_DESCRIPTION ? `${one.slice(0, MAX_DESCRIPTION - 1).trimEnd()}…` : one;
}

/** Rows of cells as lines with the columns padded to line up (the last one is not padded). */
function align(rows: string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd((widths[i] ?? 0) + 2))).join('').trimEnd());
}

export function formatMatrix(matrix: Matrix, scan: MatrixScanInfo, options: FormatOptions): string {
  const title = matrix.kind === 'agents' ? 'Agents' : 'Skills';
  const first = `${title} used in the last ${scan.windowDays} days (uses per column; 0 defined there, not used; ${NOT_AVAILABLE} not available there)`;
  const megabytes = (scan.bytesRead / 1_000_000).toFixed(1);
  const footer = [`${scan.files} transcripts, ${scan.filesRead} read (${megabytes} MB) in ${scan.ms} ms.`];
  if (matrix.kind === 'skills') footer.push('Skills Claude Code bundles are not listed (they cannot be listed reliably); one that was used shows as "no definition on disk".');

  const rows: MatrixRow[] = options.usedOnly ? matrix.rows.filter((r) => r.total > 0) : matrix.rows;
  if (rows.length === 0) {
    return [first, '', options.usedOnly ? `Nothing used in the last ${scan.windowDays} days.` : 'Nothing defined or used.', '', ...footer].join('\n');
  }

  // A repo column nothing is available or used in says nothing, so it is left out.
  const shown = matrix.columns.map((_, i) => i).filter((i) => rows.some((r) => r.cells[i]?.available || (r.cells[i]?.uses ?? 0) > 0));
  const withElsewhere = rows.some((r) => r.elsewhere > 0);

  const header = [matrix.kind === 'agents' ? 'AGENT' : 'SKILL', 'FROM'];
  if (options.details) header.push('MODEL', 'TOOLS');
  header.push(...shown.map((i) => safe(matrix.columns[i]!.label)));
  if (withElsewhere) header.push('elsewhere');
  header.push('USES', 'LAST USED', 'RESPONSIBLE FOR');

  const body = rows.map((r) => {
    const line = [safe(r.name), safe(r.origin)];
    if (options.details) line.push(safe(r.model ?? NOT_AVAILABLE), safe(r.tools ?? NOT_AVAILABLE));
    line.push(...shown.map((i) => cellText(r.cells[i] ?? { uses: 0, available: false })));
    if (withElsewhere) line.push(r.elsewhere > 0 ? String(r.elsewhere) : NOT_AVAILABLE);
    line.push(String(r.total), ago(r.lastUsed, options.now), short(r.description));
    return line;
  });
  return [first, '', ...align([header, ...body]), '', ...footer].join('\n');
}
