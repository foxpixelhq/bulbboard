// A module that throws while it sets up, only for the tests: what it added before is taken out again,
// and Settings › Modules lists it as failed with the reason.
export default function setup(bulbboard) {
  bulbboard.addSection({ id: 'broken', name: 'Broken', render: (el) => bulbboard.fill(el, 'never shown') });
  bulbboard.addTaskField({ key: 'size', label: 'Size' });
  throw new Error('the notes store is not configured');
}
