// An example module, only for the tests (not shipped): the page part of Tally. It shows the count its
// server part keeps (state.modules.tally) and asks its own server for the total through the relay.

export default function setup(bulbboard) {
  const { h, fill } = bulbboard;
  bulbboard.addSection({
    id: 'tally',
    name: 'Tally',
    badge: 'count',
    count: (state) => {
      const n = state?.modules?.tally?.state?.count ?? 0;
      return { n, tone: null, label: `${n} counted` };
    },
    render(el, state) {
      const n = state?.modules?.tally?.state?.count ?? 0;
      fill(el, h('p', {}, `${n} counted`));
    },
  });
  bulbboard.addPaletteGroup({
    name: 'Tally',
    items: () => [{ label: 'Ask the tally server for its total', run: () => bulbboard.fetch('https://tally.example.com/total') }],
  });
}
