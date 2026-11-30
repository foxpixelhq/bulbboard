import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { envVar } from './brand.ts';
import { writeAtomically } from './store.ts';

const VALID = /^[A-Za-z0-9_-]{32,128}$/;

/**
 * <prefix>TOKEN (src/brand.ts) wins; otherwise the token file, created (mode 600) on first start. Keeping it in a
 * file makes the page link and the CLI survive restarts. Any process running as this user can read the
 * file: the token keeps out other sites and other users, not your own programs.
 */
export async function loadToken(file: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const fromEnv = envVar(env, 'TOKEN');
  if (fromEnv) return fromEnv;
  try {
    const saved = (await readFile(file, 'utf8')).trim();
    if (VALID.test(saved)) return saved;
  } catch {
    // First start.
  }
  return rotateToken(file);
}

/**
 * Replaces the token in the file with a new one, atomically (a reader sees the old token or the new,
 * never half) and in the same mode and folder as when it was created. Returns the new token. Every link
 * made from the old one stops working once the server holds the new one (POST /api/token/rotate).
 */
export async function rotateToken(file: string): Promise<string> {
  const token = randomBytes(24).toString('base64url');
  await writeAtomically(file, `${token}\n`, 0o600);
  return token;
}
