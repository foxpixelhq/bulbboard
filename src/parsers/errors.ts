/**
 * Raised when CLI output does not have the shape a parser expects.
 * CLI output is not a stable API, so the dashboard shows "unknown" instead of guessing.
 */
export class ParseError extends Error {
  readonly command: string;

  constructor(command: string, message: string) {
    super(`${command}: ${message}`);
    this.name = 'ParseError';
    this.command = command;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
