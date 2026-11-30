// The mutations scripts/mutation-check.ts applies, as data. Each one changes one place in one file;
// `find` must occur exactly once in that file (the runner refuses it otherwise, so a refactor that moves
// the code shows up as "invalid" instead of silently testing nothing). `tests` are the files that should
// notice the change, relative to the repo root.
export interface Mutation {
  /** Stable name, `<module>.<what>`. */
  id: string;
  file: string;
  description: string;
  find: string;
  replace: string;
  tests: string[];
}

/** [slug, description, find, replace] for one module. */
export type Row = [slug: string, description: string, find: string, replace: string];

export function forModule(file: string, tests: string[], rows: Row[]): Mutation[] {
  const name = file.replace(/^(src|public)\//, '').replace(/\.(ts|js)$/, '').replaceAll('/', '.');
  return rows.map(([slug, description, find, replace]) => ({ id: `${name}.${slug}`, file, description, find, replace, tests }));
}

