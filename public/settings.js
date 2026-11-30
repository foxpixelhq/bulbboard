// @ts-check
// The settings dialog. It is built from the server's settings registry, so a new setting shows up
// here without page changes. The form is built when the dialog opens and is not redrawn by polls.

import { REPO_URL } from './brand.js';
import { disclosure } from './disclosure.js';
import { fill, h } from './dom.js';

/** @import { Child } from './dom.js' */
/** @import { SettingsReport, SpecView } from '../src/settings.ts' */
/** @import { PaceKey, PaceValues } from '../src/workPace.ts' */

/** @type {Record<SpecView['apply'], string | null>} */
const APPLY = {
  now: null,
  'new-sessions': 'New sessions',
  restart: 'After restart',
};

/** Settings' longer explanations: one section for each setting in docs/settings.md, the heading being the setting's label. */
export const SETTINGS_DOCS = `${REPO_URL}/blob/main/docs/settings.md`;

/** The anchor GitHub gives a heading: lower case, punctuation dropped, spaces as hyphens. */
export const docsAnchor = (/** @type {string} */ title) => title.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-');

/** The small "More" link after a help line, to the section of docs/settings.md that has the rest. */
export const moreLink = (/** @type {string} */ title) => h('a', { class: 'doc-link', href: `${SETTINGS_DOCS}#${docsAnchor(title)}`, target: '_blank', rel: 'noreferrer', dataset: { more: '' } }, 'More');

/** The select's value for a language that is not in the list: its two text fields are shown. */
const OTHER = '__other';

/**
 * The Preferred language: a list of common languages, and "Other" for free text (a BCP 47 tag and the
 * language's own name). Named `<key>`, `<key>-tag` and `<key>-name` for readForm.
 * @param {SpecView & { common?: ReadonlyArray<{ tag: string, name: string }> }} spec
 * @param {{ tag: string, name: string }} value
 * @param {Record<string, unknown>} common attributes every control has
 */
function languageControl(spec, value, common) {
  const list = spec.common ?? [];
  const known = list.some((l) => l.tag === value.tag && l.name === value.name);
  const free = h('div', { class: 'language-free', hidden: known }, [
    h('input', { id: `${common.id}-tag`, name: `${spec.key}-tag`, type: 'text', maxlength: 35, placeholder: 'Tag, such as sv', 'aria-label': 'Language tag', spellcheck: 'false', disabled: common.disabled, value: value.tag }),
    h('input', { id: `${common.id}-name`, name: `${spec.key}-name`, type: 'text', maxlength: 40, placeholder: 'Name, such as Svenska', 'aria-label': 'Language name', spellcheck: 'false', disabled: common.disabled, value: value.name }),
  ]);
  const select = h(
    'select',
    { ...common, onchange: () => (free.hidden = select.value !== OTHER) },
    [
      ...list.map((l) => h('option', { value: l.tag, selected: known && l.tag === value.tag }, l.name === l.tag ? l.name : `${l.name} (${l.tag})`)),
      h('option', { value: OTHER, selected: !known }, 'Other…'),
    ],
  );
  return h('div', { class: 'language-control' }, select, free);
}

/**
 * One setting's field, its notes, and whether the environment sets it.
 * @param {SpecView & { maxLength?: number, placeholder?: string, unit?: string, common?: ReadonlyArray<{ tag: string, name: string }> }} spec the fields one kind has are missing on the others
 * @param {SettingsReport['values'][SpecView['key']]} value what the setting holds now, of spec's kind
 * @param {boolean} locked
 * @param {Child} [beside] what stands beside the control (a button of the page)
 */
function field(spec, value, locked, beside) {
  const id = `setting-${spec.key}`;
  const common = { id, name: spec.key, disabled: locked, dataset: { key: id } };
  let control;
  if (spec.kind === 'choice') {
    control = h(
      'select',
      common,
      spec.options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)),
    );
  } else if (spec.kind === 'language') {
    control = languageControl(spec, /** @type {{ tag: string, name: string }} */ (value), common);
  } else if (spec.kind === 'paths') {
    const paths = /** @type {string[]} */ (value);
    control = h('textarea', { ...common, rows: Math.max(2, paths.length), spellcheck: 'false' });
    control.value = paths.join('\n');
  } else if (spec.kind === 'number') {
    control = h('input', {
      ...common,
      type: 'number',
      inputmode: 'numeric',
      min: spec.offAtZero ? 0 : spec.min,
      max: spec.max,
      step: spec.step,
      value: String(value),
    });
  } else {
    control = h('input', {
      ...common,
      type: 'text',
      maxlength: spec.maxLength ?? 400,
      placeholder: spec.placeholder ?? null,
      spellcheck: 'false',
      value,
    });
  }
  return h(
    'div',
    { class: 'setting', dataset: { locked: locked ? 'yes' : null } },
    // When a change takes effect is a small muted label beside the name, not a sentence of the help.
    h('div', { class: 'setting-head' }, h('label', { for: id }, spec.label, spec.unit ? h('span', { class: 'unit' }, ` (${spec.unit})`) : null), APPLY[spec.apply] ? h('span', { class: 'setting-when', dataset: { when: '' } }, APPLY[spec.apply]) : null),
    // A button the page puts beside a choice (renderSettings' `beside`) stands in the control's row; the setting keeps its one place.
    beside ? h('div', { class: 'setting-control' }, control, beside) : control,
    h('small', {}, h('span', { dataset: { help: '' } }, spec.help), ' ', moreLink(spec.label)),
    locked ? h('small', { class: 'locked' }, `Set by ${spec.env}. Change it there.`) : null,
  );
}

/** What a save answers: its message, and for the Settings dialog the level the saved values read as (src/workPace.ts). */
/** @typedef {{ ok: boolean, message?: string, level?: string }} SaveResult */

/**
 * @param {HTMLFormElement} form
 * @param {SettingsReport} report
 * @returns {Record<string, unknown>} the values to save, by setting
 */
function readForm(form, report) {
  /** @type {Record<string, unknown>} */
  const changes = {};
  for (const spec of report.specs) {
    if (report.sources[spec.key] === 'env') continue;
    // Each setting's field: an input, a textarea or a select, named after it (field above).
    if (spec.kind === 'language') {
      const select = /** @type {HTMLSelectElement | null} */ (form.elements.namedItem(spec.key));
      if (!select) continue;
      const input = (/** @type {string} */ part) => /** @type {HTMLInputElement} */ (form.elements.namedItem(`${spec.key}-${part}`)).value.trim();
      const chosen = (spec.common ?? []).find((l) => l.tag === select.value);
      changes[spec.key] = select.value === OTHER || !chosen ? { tag: input('tag'), name: input('name') } : { tag: chosen.tag, name: chosen.name };
      continue;
    }
    const el = /** @type {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null} */ (form.elements.namedItem(spec.key));
    if (!el) continue;
    const raw = el.value;
    if (spec.kind === 'number') changes[spec.key] = raw.trim() === '' ? NaN : Number(raw);
    else if (spec.kind === 'paths') changes[spec.key] = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    else changes[spec.key] = raw.trim();
  }
  return changes;
}

/** The knobs a Work pace level sets, in the order the page lists them; how each reads in a line. */
/** @type {Record<PaceKey, (value: number) => string>} */
const PACE_WORDS = {
  maxBackground: (v) => `${v} at once`,
  busyLoadPercent: (v) => `${v}%`,
  minFreeMemoryPercent: (v) => `${v}%`,
  heavyRunSlots: (v) => String(v),
  workerSubagents: (v) => (v === 0 ? 'not limited' : String(v)),
};

/**
 * Work pace: the level the saved values read as, as buttons (Enter or Space picks one; the arrow keys apply
 * nothing). The server works the level out and sends it (in the report, and in the answer to each save): the
 * page never derives it. Fields edited and not yet saved show Custom, the saved level when they are back as they
 * were. A level picked is saved at once through `setPace` and the five fields follow it; Custom saves nothing,
 * the server says what the values read as, and the focus moves to the fields.
 * @param {SettingsReport} report
 * @param {() => HTMLFormElement} getForm the form the knobs' fields are in, which is built after this
 * @param {((level: string) => Promise<SaveResult>) | undefined} setPace
 * @param {(values: PaceValues) => void} picked called once a level picked is saved and the fields follow it: those five are what is saved then, not unsaved changes
 * @returns {{ element: HTMLElement, wire: () => void, saved: (level: string) => void }} wire() follows the fields once the form exists; saved(level) is the server's level after a Save
 */
function paceControl(report, getForm, setPace, picked) {
  const pace = report.workPace;
  const keys = /** @type {PaceKey[]} */ (Object.keys(PACE_WORDS));
  const label = (/** @type {PaceKey} */ key) => report.specs.find((spec) => spec.key === key)?.label ?? key;
  const input = (/** @type {PaceKey} */ key) => /** @type {HTMLInputElement | null} */ (getForm().elements.namedItem(key));
  /** The knobs as the fields hold them now: NaN for one that is not a number. */
  const current = () => /** @type {PaceValues} */ (Object.fromEntries(keys.map((key) => [key, input(key)?.value.trim() ? Number(input(key)?.value) : Number.NaN])));
  /** What the server last said: the saved values, and the level they read as. */
  let savedValues = /** @type {PaceValues} */ (Object.fromEntries(keys.map((key) => [key, report.values[key]])));
  let savedLevel = String(pace.level);
  /** Fields that are not as they were saved. */
  const edited = () => {
    const values = current();
    return keys.some((key) => values[key] !== savedValues[key]);
  };
  /** @type {Map<string, { button: HTMLButtonElement, mark: HTMLElement, values: HTMLElement }>} */
  const options = new Map();
  const status = h('p', { class: 'pace-status', role: 'status' });

  const valuesLine = (/** @type {PaceValues} */ values) =>
    keys.map((key) => `${label(key)} ${PACE_WORDS[key](values[key])}`).join(' · ');

  const entries = [
    ...pace.levels.map((level) => ({ id: String(level.id), name: level.label, says: level.says, values: /** @type {PaceValues | null} */ (level.values) })),
    { id: 'custom', name: 'Custom', says: 'Your own values, as typed in the fields below.', values: null },
  ];
  const render = () => {
    const shown = edited() ? 'custom' : savedLevel;
    group.dataset.level = shown;
    for (const [id, o] of options) {
      o.button.setAttribute('aria-pressed', String(id === shown));
      o.mark.hidden = id !== shown;
      if (id === 'custom') o.values.textContent = valuesLine(current());
    }
  };
  const group = h(
    'div',
    { class: 'pace', role: 'group', 'aria-labelledby': 'pace-title' },
    h('div', { class: 'pace-head' }, h('span', { id: 'pace-title', class: 'pace-title' }, 'Work pace'), h('small', {}, h('span', { dataset: { help: '' } }, `How hard Bulbboard works this Mac (${pace.mac.cores} cores, ${pace.mac.memoryGiB} GB); a level sets the five values below.`), ' ', moreLink('Work pace'))),
    entries.map((entry) => {
      const mark = h('span', { class: 'pace-mark', hidden: true }, 'Current');
      const values = h('span', { class: 'pace-values' }, entry.values ? valuesLine(entry.values) : '');
      const button = h(
        'button',
        {
          type: 'button',
          class: 'pace-option',
          dataset: { level: entry.id },
          'aria-pressed': 'false',
          onclick: async () => {
            if (!setPace) return;
            status.textContent = 'Setting…';
            delete status.dataset.tone;
            const result = await setPace(entry.id);
            if (result.ok && entry.values) {
              for (const key of keys) {
                const el = input(key);
                if (el) el.value = String(entry.values[key]);
              }
              savedValues = entry.values;
              savedLevel = result.level ?? savedLevel;
              picked(entry.values);
            }
            if (result.ok && entry.id === 'custom') input('maxBackground')?.focus();
            render();
            status.textContent = result.message ?? (result.ok ? 'Saved.' : 'That did not work.');
            status.dataset.tone = result.ok ? 'ok' : 'bad';
          },
        },
        h('span', { class: 'pace-name' }, entry.name, ' ', mark),
        h('span', { class: 'pace-says' }, entry.says),
        values,
      );
      options.set(entry.id, { button, mark, values });
      return button;
    }),
    status,
  );
  // A hand edit shows Custom until it is saved; edited back to what was saved, the saved level shows again.
  const wire = () => {
    for (const key of keys) input(key)?.addEventListener('input', render);
    render();
  };
  /** After a Save: the fields are what was saved now, and the server says what they read as. */
  const saved = (/** @type {string} */ level) => {
    savedValues = current();
    savedLevel = level;
    render();
  };
  return { element: group, wire, saved };
}

/**
 * The dialog's sections, from the most important to the least: a group of settings is one by its key in the registry
 * (src/settings.ts), the others come from the page (`extras`). Theme is last. A section that is not listed here comes
 * before Theme, so a new group is never lost.
 */
export const SECTION_ORDER = ['limits', 'you', 'repos', 'sessions', 'orchestrator', 'review', 'cleanup', 'updates', 'app', 'server', 'modules', 'help', 'theme'];
/** The one section that is open when the dialog opens. */
const OPEN_AT_START = 'limits';

const byImportance = (/** @type {string} */ id) => {
  const at = SECTION_ORDER.indexOf(id);
  return at === -1 ? SECTION_ORDER.length - 1.5 : at;
};

/**
 * A section of the dialog that is not a group of settings: what the page brings (Updates, Modules, the theme). One with the
 * key of a group (Updates) is shown in that group's section, above its fields.
 * @typedef {{ id: string, title: string, summary: string, body: Child }} SettingsExtra
 */

/** The dialog that is open and what it needs to know before it closes: set by renderSettings, used by initSettingsDialog. */
/** @type {{ requestClose: (then?: () => void) => void, closing: () => boolean, cancelClosing: () => void } | null} */
let current = null;

/**
 * Closes the open dialog the way the X does, asking first when there are unsaved changes, and then runs `then`: what a
 * button inside Settings does that leaves Settings (Run the setup guide, Take the tour). If the person keeps editing,
 * `then` does not run.
 * @param {() => void} then
 */
export function closeSettings(then) {
  if (current) current.requestClose(then);
  else then();
}

/**
 * Wires the dialog's ways out once, when the page starts: the Escape key and a click outside it ask renderSettings' dialog
 * to close, which asks before it drops unsaved changes.
 * Closing from the X, Esc or outside gives focus back to `opener`, the Settings button.
 * @param {HTMLDialogElement} dialog
 * @param {HTMLElement} opener
 */
export function initSettingsDialog(dialog, opener) {
  /** Whether the press began outside the dialog: a drag that began in a field and ended outside closes nothing. */
  let pressedOutside = false;
  const outside = (/** @type {MouseEvent} */ event) => {
    if (event.target !== dialog) return false;
    const box = dialog.getBoundingClientRect();
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  };
  dialog.addEventListener('pointerdown', (event) => (pressedOutside = outside(event)));
  dialog.addEventListener('click', (event) => {
    if (pressedOutside && outside(event)) current?.requestClose();
    pressedOutside = false;
  });
  // Escape asks to close; while the question about unsaved changes is open, it answers it: keep editing. Handled on the key,
  // which stops the browser's own close (and its `cancel`), so that never skips the question.
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !current) return;
    event.preventDefault();
    if (current.closing()) current.cancelClosing();
    else current.requestClose();
  });
  // The X, Esc and a click outside end here: the dialog is closed by renderSettings' close, which gives focus back.
  dialog.addEventListener('settings:closed', () => opener.focus());
}

/**
 * Fills the dialog from a settings report. `save(changes)` resolves with the server's result, which is
 * shown in the dialog; on success the dialog stays open so the result can be read. Every group is a folded
 * section (src/settings.ts says what each holds), Limits open; `extras` are the sections the page adds.
 * The X at the top right, Esc and a click outside close it; unsaved changes ask first.
 * @param {HTMLDialogElement} dialog
 * @param {SettingsReport} report
 * @param {(changes: Record<string, unknown>) => Promise<SaveResult>} save
 * @param {(level: string) => Promise<SaveResult>} [setPace] saves a Work pace level (all its knobs at once)
 * @param {SettingsExtra[]} [extras]
 * @param {Partial<Record<string, Child>>} [beside] what stands beside the control of a setting, by its key (Send a test beside Notifications)
 */
export function renderSettings(dialog, report, save, setPace, extras = [], beside = {}) {
  const status = h('p', { class: 'settings-status', role: 'status' });
  /** @type {Array<() => void>} */
  const wires = [];
  /** @type {Array<(level: string) => void>} */
  const saves = [];
  /** What the fields held when they were last saved (or when the dialog opened): what "unsaved" is measured against. */
  /** @type {Record<string, unknown>} */
  let baseline = {};
  const unsaved = () => JSON.stringify(readForm(form, report)) !== JSON.stringify(baseline);

  // Closing. Unsaved changes are asked about, in the dialog (not a browser dialog), before they are dropped.
  /** What to do once the dialog is closed, when something inside it asked for the close (see closeSettings). */
  /** @type {(() => void) | null} */
  let afterClose = null;
  const closeNow = () => {
    const then = afterClose;
    afterClose = null;
    ask.hidden = true;
    dialog.close();
    dialog.dispatchEvent(new Event('settings:closed'));
    then?.();
  };
  const keepEditing = h('button', { type: 'button', class: 'quiet-button', onclick: () => cancelClosing() }, 'Keep editing');
  const ask = h(
    'div',
    { class: 'confirm settings-confirm', hidden: true, role: 'group', 'aria-label': 'Unsaved changes' },
    h('p', {}, 'You changed settings and did not save them. Close and lose the changes?'),
    h('div', { class: 'button-row' }, keepEditing, h('button', { type: 'button', class: 'quiet-button', dataset: { kind: 'danger' }, onclick: closeNow }, 'Discard and close')),
  );
  const cancelClosing = () => {
    ask.hidden = true;
    /** @type {HTMLElement | null} */ (form.querySelector('[type="submit"]'))?.focus();
  };
  /** @param {() => void} [then] what a button inside Settings asks to do once the dialog is closed */
  const requestClose = (then) => {
    afterClose = then ?? null;
    if (!unsaved()) return closeNow();
    ask.hidden = false;
    keepEditing.focus();
  };
  const actions = h('div', { class: 'settings-actions' }, ask, status, h('button', { type: 'submit', class: 'action-button' }, 'Save'));
  current = { requestClose, closing: () => !ask.hidden, cancelClosing };

  /** @type {HTMLFormElement} */
  const form = h(
    'form',
    {
      method: 'dialog',
      class: 'settings-form',
      // The server checks every value and says what is allowed, so the browser's own checks stay out of the way.
      novalidate: true,
      onsubmit: async (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        const submit = /** @type {HTMLButtonElement} */ (form.querySelector('[type="submit"]'));
        submit.disabled = true;
        status.textContent = 'Saving…';
        delete status.dataset.tone;
        const values = readForm(form, report);
        const result = await save(values);
        submit.disabled = false;
        if (result.ok) baseline = values;
        if (result.ok && result.level) for (const saved of saves) saved(result.level);
        status.textContent = result.message ?? (result.ok ? 'Saved.' : 'That did not work.');
        status.dataset.tone = result.ok ? 'ok' : 'bad';
      },
    },
    report.problems.length
      ? h('div', { class: 'settings-problems' }, h('p', {}, 'Ignored when Bulbboard read its settings:'), h('ul', {}, report.problems.map((p) => h('li', {}, p))))
      : null,
    sections(),
    actions,
  );
  for (const wire of wires) wire();
  baseline = readForm(form, report);
  fill(
    dialog,
    h(
      'header',
      { class: 'settings-head' },
      h('h2', { id: 'settings-title' }, 'Settings'),
      h('button', { type: 'button', class: 'quiet-button settings-close', 'aria-label': 'Close settings', onclick: () => requestClose() }, '×'),
      h('small', {}, 'Saved in ', h('code', {}, report.file), '. Environment variables override the file.'),
    ),
    form,
  );

  /** The groups of settings and the page's own sections, one folded section each, most important first. */
  function sections() {
    const groups = Object.entries(report.groups).flatMap(([group, title]) => {
      // A setting changed somewhere else has no field here (src/settings.ts: offDialog), so it has one place only.
      const specs = report.specs.filter((s) => s.group === group && !s.offDialog);
      if (specs.length === 0) return [];
      const fields = specs.map((spec) => field(spec, report.values[spec.key], report.sources[spec.key] === 'env', beside[spec.key] ?? null));
      const pace = group === 'limits' ? paceControl(report, () => form, setPace, (values) => (baseline = { ...baseline, ...values })) : null;
      if (pace) (wires.push(pace.wire), saves.push(pace.saved));
      return [{ id: group, title, summary: report.summaries[/** @type {keyof typeof report.summaries} */ (group)] ?? '', body: [pace?.element, fields] }];
    });
    // A page section with a group's key is that group's section: what the page shows first, then the group's fields (Updates).
    const merged = groups.map((g) => {
      const extra = extras.find((e) => e.id === g.id);
      return extra ? { ...g, body: [extra.body, g.body] } : g;
    });
    return [...merged, ...extras.filter((e) => !groups.some((g) => g.id === e.id))]
      .sort((a, b) => byImportance(a.id) - byImportance(b.id))
      .map((s) => disclosure({ id: `settings-${s.id}`, key: s.id, title: s.title, summary: s.summary, body: s.body, open: s.id === OPEN_AT_START }));
  }
}
