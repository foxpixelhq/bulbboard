// What Bulbboard types into a session for a message another session sent it (sessions.send from the CLI).
// The orchestrator steers its workers with these, so its message stays a command under the sender line.
// Any other session's message is text an agent wrote: it goes through fence() as data. In both, a line in
// the text made to look like the sender line is disarmed, so nobody can pose as another sender.
import { fence } from './fence.ts';
import { CLI, NAME } from './brand.ts';

/** A line that opens like the sender header, in any case, indented or not. */
const POSING = new RegExp(String.raw`^([ \t]*)\[(\s*Sent through ${NAME})`, 'gim');

export function relayed(message: string, o: { by: string; operator: string; orchestrator: boolean; at: number; budget: number }): string {
  const mark = `[Sent through Bulbboard by ${o.by}, not typed by ${o.operator}]`;
  const plain = message.replace(POSING, '$1($2');
  if (o.orchestrator) return `${mark}\n${plain}`;
  const block = fence(plain, { label: 'message from a session', writtenBy: o.by, source: `the ${CLI} CLI`, at: o.at, budget: o.budget - mark.length - 1 });
  return `${mark}\n${block}`;
}
