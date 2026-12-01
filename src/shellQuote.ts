// Quoting for the shell commands Bulbboard writes outside the package (the login item, the bulbboard command,
// the status line, the guardrail line): one copy, so every place quotes alike.

/** `p` as it sits inside single quotes in a shell command. */
export const shellInner = (p: string): string => p.replaceAll("'", "'\\''");
