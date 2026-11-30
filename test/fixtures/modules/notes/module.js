// An example module, only for the tests (not shipped): it adds what docs/modules.md says a module may
// add, one of each: a section, a line in the Now strip, a palette group and a task field.
// It also tries a second Now line and a second palette group, which Bulbboard refuses with a warning.

const NOTES = ['Rename the settings dialog', 'Read the node-pty changelog', 'Try the new palette keys'];

export default function setup(bulbboard) {
  const { h, fill } = bulbboard;

  bulbboard.addSection({
    id: 'notes-list',
    name: 'Notes',
    badge: 'count',
    count: () => ({ n: NOTES.length, tone: null, label: `${NOTES.length} notes` }),
    render(el) {
      fill(
        el,
        h(
          'ul',
          { class: 'notes-list' },
          NOTES.map((title) => h('li', { dataset: { note: title } }, title)),
        ),
      );
    },
  });

  bulbboard.addNowLine(() => ({ text: '2 notes pinned for today', open: { section: 'notes-list' } }));
  // Refused: one Now line per module.
  bulbboard.addNowLine(() => ({ text: 'A second line' }));

  bulbboard.addPaletteGroup({
    name: 'Notes',
    items: () => NOTES.map((title) => ({ label: `Open note: ${title}`, run: () => (location.hash = '#/notes-list') })),
  });
  // Refused: one palette group per module.
  bulbboard.addPaletteGroup({ name: 'Notes again', items: () => [] });

  bulbboard.addTaskField({ key: 'estimate', label: 'Estimate', placeholder: 'S, M or L' });
}
