// An example module, only for the tests (not shipped): the server part of Tally. It uses each place
// docs/modules.md gives a server part, once: verbs (one the page only), a poller that asks its own server
// through the relay, its part of the state, a Needs-you item, a section in the orchestrator's brief, and
// its storage.

export default async function setup(bulbboard) {
  const saved = await bulbboard.storage.read();
  let items = Array.isArray(saved?.items) ? saved.items : [];
  const keep = () => bulbboard.storage.write({ items });

  bulbboard.addAction('add', {
    usage: '<text>  count one more item',
    run: async ({ args }) => {
      const text = Array.isArray(args) ? args.join(' ').trim() : '';
      if (!text) return { ok: false, message: 'Say what to count.' };
      items = [...items, text];
      await keep();
      return { message: `Counted ${text}.` };
    },
  });
  bulbboard.addAction('list', { usage: 'every item counted', run: () => ({ message: `${items.length} counted.`, lines: items }) });
  bulbboard.addAction('clear', {
    pageOnly: 'clear the tally',
    run: async () => {
      items = [];
      await keep();
      return { message: 'Cleared.' };
    },
  });
  bulbboard.addAction('sync', {
    usage: 'send the items to the tally server',
    run: async (_input, call) => {
      const answer = await call.fetch('https://tally.example.com/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }) });
      return answer.ok ? { message: `Sent ${items.length}.` } : { ok: false, message: answer.message };
    },
  });

  // The module-wide fetch in a verb, a moment later: refused for a session or the CLI as call.fetch is.
  bulbboard.addAction('push', {
    usage: 'send the items with the module-wide fetch',
    run: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      const answer = await bulbboard.fetch('https://tally.example.com/items', { method: 'PUT', body: JSON.stringify({ items }) });
      return answer.ok ? { message: `Pushed ${items.length}.` } : { ok: false, message: answer.message };
    },
  });

  const total = bulbboard.addPoller('total', {
    everySeconds: 60,
    run: async () => {
      const answer = await bulbboard.fetch('https://tally.example.com/total');
      if (!answer.ok) throw new Error(answer.message);
      return JSON.parse(answer.body);
    },
  });

  bulbboard.setState(() => ({ count: items.length, total: total.data() }));
  bulbboard.addNeeds(() =>
    items.length >= 3 ? [{ key: 'full', title: `${items.length} items counted`, detail: 'Clear the tally once you read it.', link: { label: 'Open the tally', url: 'https://tally.example.com/' } }] : [],
  );
  // Fixed instructions ({cli} and {operator} are filled in); what changes is data, which the brief fences.
  bulbboard.addBriefSection({
    text: 'Count an item with `{cli} tally add <text>`; `{cli} tally list` lists them, for {operator}.',
    data: () => (items.length ? `${items.length} items counted: ${items.join(', ')}` : null),
  });
}
