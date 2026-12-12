/* ============================================================
   APP: UI controller -- state, rendering and event wiring.
   Depends on the other modules in js/ (loaded before this one).
   ============================================================ */

const $ = id => document.getElementById(id);
const STORAGE_KEY = 'xs-tap-hop:v2';

const state = {
  editingKey: null,        // key of the hypothesis being edited, if any
  hypotheses: [],          // { node, value, key }
  independentGroups: [],   // { names: [...] }
  mutexPairs: [],          // [nameA, nameB]
  partitions: [],          // [[names...], ...] -- several partitions may hold at once
  colorMap: new Map(),
  colorPalette: ['#7EB6D9', '#E38C7A', '#79C9A4', '#C9A6E0', '#E0B979', '#8FA9D9'],
};

// ---------------------------------------------------------------- helpers
function colorOf(name) {
  if (!state.colorMap.has(name)) state.colorMap.set(name, state.colorPalette[state.colorMap.size % state.colorPalette.length]);
  return state.colorMap.get(name);
}

function renderKatexTo(el, latex, displayMode) {
  try { katex.render(latex, el, { displayMode: !!displayMode, throwOnError: false }); }
  catch (e) { el.textContent = latex; }
}

// tiny element builder: h('div', {class:'x', onclick: fn}, child, 'text', ...)
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}

const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

function hypothesisLatex(node, value) {
  if (node.type === 'COND') {
    return `P\\left(${toLatex(node.arg, colorOf)} \\mid ${toLatex(node.given, colorOf)}\\right) = ${fmtNum(value)}`;
  }
  return `${toProbLatex(node, colorOf)} = ${fmtNum(value)}`;
}

function plainFact(hyp) {
  return (hyp.node.type === 'COND'
    ? `P(${exprToText(hyp.node.arg)} | ${exprToText(hyp.node.given)})`
    : `P(${exprToText(hyp.node)})`) + ` = ${fmtNum(hyp.value)}`;
}

// ---------------------------------------------------------------- toasts
function showToast(message, opts) {
  opts = opts || {};
  const region = $('toastRegion');
  const el = h('div', { class: 'toast' + (opts.kind ? ' toast-' + opts.kind : '') }, h('span', { class: 'toast-text', text: message }));
  let timer = null;
  const dismiss = () => { clearTimeout(timer); el.remove(); };
  if (opts.action) {
    el.append(h('button', { type: 'button', class: 'toast-action', text: opts.action.label, onclick: () => { dismiss(); opts.action.onClick(); } }));
  }
  el.append(h('button', { type: 'button', class: 'toast-close', 'aria-label': 'Đóng thông báo', text: '×', onclick: dismiss }));
  region.append(el);
  while (region.children.length > 3) region.firstChild.remove();
  timer = setTimeout(dismiss, opts.timeout || 6500);
}

// ---------------------------------------------------------------- tabs
const tabEls = () => [...document.querySelectorAll('.tabs [role="tab"]')];
function getActiveMode() {
  const t = tabEls().find(el => el.getAttribute('aria-selected') === 'true');
  return t ? t.dataset.mode : 'text';
}
function activateTab(mode, moveFocus) {
  tabEls().forEach(t => {
    const on = t.dataset.mode === mode;
    t.setAttribute('aria-selected', on ? 'true' : 'false');
    t.tabIndex = on ? 0 : -1;
    $('pane-' + t.dataset.mode).hidden = !on;
    if (on && moveFocus) t.focus();
  });
  saveState();
}
function getActiveInputText() {
  return getActiveMode() === 'latex' ? $('latexInput').value : $('exprInput').value;
}

// ---------------------------------------------------------------- persistence
function serializeState() {
  return {
    v: 2,
    mode: getActiveMode(),
    expr: $('exprInput').value,
    latex: $('latexInput').value,
    hyps: state.hypotheses.map(x => ({ t: exprToText(x.node), v: x.value })),
    indep: state.independentGroups.map(g => g.names),
    mutex: state.mutexPairs,
    partitions: state.partitions,
  };
}
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeState())); } catch (e) { /* storage unavailable: nothing to do */ } }, 150);
}
function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const d = raw ? JSON.parse(raw) : null;
    return d && d.v === 2 ? d : null;
  } catch (e) { return null; }
}
/**
 * Reads one saved hypothesis, or returns null when it is unusable. A saved
 * state may come from a link anybody can craft, so nothing in it is trusted.
 * @param {{t: string, v: number}} saved - one entry of the saved hypotheses
 * @returns {{node: object, value: number, key: string}|null} hypothesis
 */
function readSavedHypothesis(saved) {
  const isUsable = saved && typeof saved.t === 'string'
    && Number.isFinite(saved.v) && saved.v >= 0 && saved.v <= 1;
  if (!isUsable) {
    return null;
  }
  try {
    const node = flatten(parseQuery(saved.t).arg);
    return { node, value: saved.v, key: canonicalKey(node) };
  } catch {
    return null;
  }
}

/**
 * Keeps only well-formed event names, without repeats.
 * @param {*} names - what a saved state holds for one declaration
 * @returns {Array<string>} valid names, or an empty array
 */
function validEventNames(names) {
  if (!Array.isArray(names)) {
    return [];
  }
  return [...new Set(names.filter(isValidEventName))];
}

/**
 * Cleans a list of saved name groups, dropping groups left with fewer than
 * `minimum` valid names.
 * @param {*} groups - what a saved state holds for one kind of declaration
 * @param {number} minimum - fewest names a group needs
 * @returns {Array<Array<string>>} cleaned groups
 */
function validNameGroups(groups, minimum) {
  if (!Array.isArray(groups)) {
    return [];
  }
  return groups.map(validEventNames).filter((names) => names.length >= minimum);
}

function applySnapshot(d) {
  state.editingKey = null;
  state.hypotheses = (d.hyps || []).map(readSavedHypothesis).filter(Boolean);
  state.independentGroups = validNameGroups(d.indep, 2).map(names => ({ names }));
  state.mutexPairs = validNameGroups(d.mutex, 2).filter(pair => pair.length === 2);
  // older saves kept a single partition under `partition`
  state.partitions = validNameGroups(d.partitions || (d.partition ? [d.partition] : []), 2);
  if (typeof d.expr === 'string') $('exprInput').value = d.expr;
  if (typeof d.latex === 'string') $('latexInput').value = d.latex;
  activateTab(d.mode || 'text', false);
  renderHypothesesList();
  saveState();
}

// ---------------------------------------------------------------- context & validation
function buildContext(over) {
  const hyps = (over && over.hypotheses) || state.hypotheses;
  const groups = (over && over.independentGroups) || state.independentGroups;
  const mutex = (over && over.mutexPairs) || state.mutexPairs;
  const partitions = (over && over.partitions) || state.partitions;
  const knownProb = new Map();
  hyps.forEach(x => knownProb.set(x.key, x.value));
  return {
    knownProb,
    independentGroups: groups.map(g => new Set(g.names)),
    mutexPairs: new Set(mutex.map(p => pairKey(p[0], p[1]))),
    partitions,
    partition: partitions[0] || null,
  };
}
// A change is refused only if it is what makes the facts contradictory --
// data that was already contradictory is reported in the results instead of
// blocking every further edit.
function problemIntroducedBy(over) {
  const before = findContextProblem(buildContext());
  const after = findContextProblem(buildContext(over));
  return after && !before ? after : null;
}

function getAllKnownAtoms() {
  const set = new Set();
  try { collectAtoms(parseQuery(getActiveInputText()).arg, set); } catch (e) { /* ignore unparsed input */ }
  state.hypotheses.forEach(x => collectAtoms(x.node, set));
  state.independentGroups.forEach(g => g.names.forEach(n => set.add(n)));
  state.mutexPairs.forEach(p => p.forEach(n => set.add(n)));
  state.partitions.forEach(p => p.forEach(n => set.add(n)));
  return [...set].sort();
}

// ---------------------------------------------------------------- hypotheses
function showHypError(msg) {
  const el = $('hypError');
  el.textContent = msg || '';
  el.hidden = !msg;
}

// Adds (or updates) a known fact. Returns { ok, error, updated }.
function addFact(exprText, valueText) {
  const fail = error => ({ ok: false, error });
  exprText = (exprText || '').trim();
  valueText = valueText == null ? '' : String(valueText).trim();
  if (!exprText || !valueText) return fail('Nhập cả biểu thức và giá trị.');
  const value = parseValueInput(valueText);
  if (isNaN(value)) return fail('Giá trị phải là một số hoặc một phân số, vd 0.375 hoặc 3/8.');
  if (value < 0 || value > 1) return fail('Giá trị xác suất phải nằm trong đoạn [0, 1].');
  let node;
  try { node = flatten(parseQuery(exprText).arg); } catch (e) { return fail(e.message); }
  const key = canonicalKey(node);
  const idx = state.hypotheses.findIndex(x => x.key === key);
  const entry = { node, value, key };
  const next = state.hypotheses.slice();
  if (idx >= 0) next[idx] = entry; else next.push(entry);
  const problem = problemIntroducedBy({ hypotheses: next });
  if (problem) return fail('Giả thiết này làm các dữ kiện mâu thuẫn nhau. ' + problem);
  state.hypotheses = next;
  renderHypothesesList();
  saveState();
  return { ok: true, updated: idx >= 0, key };
}

function removeWithUndo(label, mutate) {
  const snap = serializeState();
  mutate();
  renderHypothesesList();
  saveState();
  showToast(label, { action: { label: 'Hoàn tác', onClick: () => { applySnapshot(snap); } } });
}

function renderHypothesesList() {
  const list = $('hypothesesList');
  list.innerHTML = '';
  const total = declarationCount() + state.hypotheses.length;
  $('hypCount').textContent = total ? `(${total})` : '';
  if (!total) { list.append(h('p', { class: 'hint empty-hint', text: 'Chưa có giả thiết nào. Thêm bên dưới hoặc nạp một ví dụ mẫu.' })); return; }

  const row = (latexOrText, isLatex, removeLabel, onRemove, onEdit) => {
    const eq = h('span', { class: 'hyp-eq' });
    if (isLatex) renderKatexTo(eq, latexOrText, false); else eq.textContent = latexOrText;
    const editButton = onEdit ? h('button', { type: 'button', class: 'hyp-edit', 'aria-label': removeLabel.replace('Xóa', 'Sửa'), title: 'Sửa', onclick: onEdit, text: '\u270E' }) : null;
    return h('div', { class: 'hyp-row', role: 'listitem' }, eq, editButton,
      h('button', { type: 'button', class: 'hyp-remove', 'aria-label': removeLabel, title: 'Xóa', onclick: onRemove, text: '×' }));
  };

  state.hypotheses.forEach((x, i) => list.append(row(hypothesisLatex(x.node, x.value), true, 'Xóa giả thiết ' + plainFact(x),
    () => removeWithUndo('Đã xóa giả thiết ' + plainFact(x), () => state.hypotheses.splice(i, 1)),
    () => startEditingHypothesis(x))));
  state.independentGroups.forEach((g, i) => list.append(row(`Độc lập: ${g.names.join(', ')}`, false, 'Xóa khai báo độc lập ' + g.names.join(', '),
    () => removeWithUndo('Đã xóa khai báo độc lập', () => state.independentGroups.splice(i, 1)))));
  state.mutexPairs.forEach((p, i) => list.append(row(`Xung khắc: ${p.join(', ')}`, false, 'Xóa khai báo xung khắc ' + p.join(', '),
    () => removeWithUndo('Đã xóa khai báo xung khắc', () => state.mutexPairs.splice(i, 1)))));
  state.partitions.forEach((p, i) => list.append(row(`Phân hoạch: ${p.join(', ')}`, false, 'Xóa khai báo phân hoạch ' + p.join(', '),
    () => removeWithUndo('Đã xóa khai báo phân hoạch', () => state.partitions.splice(i, 1)))));
}

// ---------------------------------------------------------------- dialog
let modalOpener = null, modalKeyHandler = null;
function closeModal() {
  const bd = $('modalBackdrop');
  bd.hidden = true;
  if (modalKeyHandler) { bd.removeEventListener('keydown', modalKeyHandler); modalKeyHandler = null; }
  if (modalOpener && modalOpener.focus) modalOpener.focus();
  modalOpener = null;
}

// A dialog is a title, a description, a body and Cancel / Confirm. The body
// is a set of choosable chips by default, or whatever `cfg.build` makes (a
// form, an exercise). `cfg.onConfirm(value)` may return an error string (the
// dialog stays open and shows it), { keepOpen, ok, message } to show feedback
// without closing, or nothing to close.
const EVENT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,11}$/;
const RESERVED_EVENT_NAMES = new Set(['U', 'u']);
const NEW_NAME_SEPARATORS = /[\s,;]+/;

/**
 * Tells whether a string can name an event: a letter then letters or digits.
 * "U" and "u" are the union operator and cannot be names.
 * @param {*} name - candidate name
 * @returns {boolean} true when the name is acceptable
 */
function isValidEventName(name) {
  return typeof name === 'string' && EVENT_NAME_PATTERN.test(name)
    && !RESERVED_EVENT_NAMES.has(name);
}

/**
 * Splits typed text such as "B1, B2 B3" into names.
 * @param {string} text - what was typed
 * @returns {Array<string>} the names, in order
 */
function splitNewNames(text) {
  return text.split(NEW_NAME_SEPARATORS).filter(Boolean);
}

/**
 * The picker of a declaration dialog: one toggle chip per known event, and a
 * field to type names of events that do not exist yet (so a partition can be
 * declared first, before any fact mentions B1, B2, B3).
 * @param {object} cfg - dialog settings: atoms (known events) and max
 * @param {Array<string>} selected - names chosen so far, modified in place
 * @param {Array<HTMLElement>} chips - chips shown, modified in place
 * @param {Function} refresh - redraws the dialog summary and button states
 * @returns {{element: HTMLElement, input: HTMLInputElement}} the picker
 */
function createChipPicker(cfg, selected, chips, refresh) {
  const grid = h('div', { class: 'chip-grid', role: 'group', 'aria-label': 'Chọn biến cố' });
  const known = new Set();
  const select = (name) => {
    const hasRoom = cfg.max === null || cfg.max === undefined || selected.length < cfg.max;
    if (!selected.includes(name) && hasRoom) {
      selected.push(name);
    }
  };
  const toggle = (name) => {
    const index = selected.indexOf(name);
    if (index >= 0) {
      selected.splice(index, 1);
    } else {
      select(name);
    }
    refresh();
  };
  const addChip = (name) => {
    const chip = h('button', {
      type: 'button', class: 'chip-option', 'data-name': name,
      'aria-pressed': 'false', text: name, onclick: () => toggle(name),
    });
    chip.style.setProperty('--chip-color', colorOf(name));
    known.add(name);
    chips.push(chip);
    grid.append(chip);
  };
  cfg.atoms.forEach(addChip);
  const message = h('p', { class: 'chip-new-error', role: 'alert', hidden: true });
  const input = h('input', {
    type: 'text', class: 'chip-new-input', 'aria-label': 'Tên biến cố mới',
    placeholder: 'Biến cố mới, vd B1, B2, B3', autocomplete: 'off', spellcheck: 'false',
  });
  const addTyped = () => {
    const names = splitNewNames(input.value);
    const invalid = names.filter((name) => !isValidEventName(name));
    message.hidden = invalid.length === 0;
    message.textContent = `Tên không hợp lệ: ${invalid.join(', ')}. Dùng chữ cái rồi chữ cái/chữ số, tối đa 12 ký tự (U và u dành cho phép hợp).`;
    names.filter(isValidEventName).forEach((name) => {
      if (!known.has(name)) {
        addChip(name);
      }
      select(name);
    });
    input.value = invalid.join(' ');
    refresh();
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      addTyped();
    }
  });
  const addButton = h('button', { type: 'button', class: 'btn btn-small', text: 'Thêm', 'aria-label': 'Thêm biến cố mới', onclick: addTyped });
  const element = h('div', { class: 'chip-picker' }, grid, h('div', { class: 'chip-new' }, input, addButton), message);
  return { element, input };
}

function openModal(cfg) {
  const bd = $('modalBackdrop'), box = $('modalContent');
  modalOpener = document.activeElement;
  const selected = [];
  box.innerHTML = '';
  const summary = h('p', { class: 'hint modal-summary', 'aria-live': 'polite' });
  const feedback = h('p', { class: 'field-error', role: 'alert', hidden: true });
  const confirmBtn = h('button', { type: 'button', class: 'btn-primary btn-compact', text: cfg.confirmLabel || 'Xác nhận', disabled: true });
  const chips = [];
  let custom = null;
  let newNameInput = null;

  const refresh = () => {
    if (custom) {
      summary.textContent = custom.summary ? custom.summary() : '';
      confirmBtn.disabled = !custom.ready();
    } else {
      summary.textContent = selected.length ? 'Đã chọn: ' + selected.join(', ') : 'Chưa chọn biến cố nào.';
      const full = cfg.max != null && selected.length >= cfg.max;
      chips.forEach(c => {
        const on = selected.includes(c.dataset.name);
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
        c.classList.toggle('selected', on);
        const blocked = full && !on;
        c.disabled = blocked;
        c.classList.toggle('disabled', blocked);
      });
      confirmBtn.disabled = selected.length < cfg.min;
    }
    feedback.hidden = true;
  };

  box.append(h('h3', { id: 'modalTitle', text: cfg.title }), h('p', { class: 'hint', text: cfg.description }));
  if (cfg.build) {
    custom = cfg.build(box, refresh, closeModal);
  } else {
    const picker = createChipPicker(cfg, selected, chips, refresh);
    newNameInput = picker.input;
    box.append(picker.element);
  }
  confirmBtn.addEventListener('click', () => {
    const res = cfg.onConfirm(custom ? custom.value() : selected.slice());
    if (typeof res === 'string' && res) { feedback.textContent = res; feedback.classList.remove('field-ok'); feedback.hidden = false; return; }
    if (res && res.keepOpen) { feedback.textContent = res.message; feedback.classList.toggle('field-ok', !!res.ok); feedback.hidden = false; return; }
    closeModal();
  });
  box.append(summary, feedback, h('div', { class: 'modal-actions' },
    h('button', { type: 'button', class: 'btn btn-small', text: cfg.cancelLabel || 'Hủy', onclick: closeModal }), confirmBtn));

  bd.hidden = false;
  refresh();
  modalKeyHandler = e => {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
    if (e.key === 'Enter' && custom && e.target.tagName === 'INPUT' && !confirmBtn.disabled) { e.preventDefault(); confirmBtn.click(); return; }
    if (e.key !== 'Tab') return;
    const f = [...box.querySelectorAll('button:not([disabled]), input:not([disabled])')];
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  bd.addEventListener('keydown', modalKeyHandler);
  ((custom && custom.focus) || chips[0] || newNameInput || box.querySelector('button')).focus();
}

function declarationCount() {
  return state.independentGroups.length + state.mutexPairs.length + state.partitions.length;
}

// Adds a declaration, after checking that it does not make the facts
// contradictory. Returns an error message, or null when accepted.
function declare(kind, names) {
  let problem = null, change = null;
  if (kind === 'indep') {
    const next = state.independentGroups.concat([{ names }]);
    problem = problemIntroducedBy({ independentGroups: next });
    change = () => { state.independentGroups = next; };
  } else if (kind === 'mutex') {
    // "pairwise exclusive" for k sets means each of the k(k-1)/2 pairs
    const have = new Set(state.mutexPairs.map(p => pairKey(p[0], p[1])));
    const fresh = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      if (!have.has(pairKey(names[i], names[j]))) fresh.push([names[i], names[j]]);
    }
    const next = state.mutexPairs.concat(fresh);
    problem = problemIntroducedBy({ mutexPairs: next });
    change = () => { state.mutexPairs = next; };
  } else {
    const next = state.partitions.concat([names]);
    problem = problemIntroducedBy({ partitions: next });
    change = () => { state.partitions = next; };
    if (problem) problem = 'Phân hoạch này không khớp với các giả thiết hiện có. ' + problem;
    else problem = null;
    if (problem) return problem;
  }
  if (problem) return 'Khai báo này làm các dữ kiện mâu thuẫn nhau. ' + problem;
  change();
  renderHypothesesList();
  saveState();
  return null;
}

// ---------------------------------------------------------------- image input
function renderImageReview(lines, canvas) {
  const area = $('imgReviewArea');
  area.innerHTML = '';
  if (!lines.length) return;
  const rows = [];
  const allBtn = h('button', { type: 'button', class: 'btn btn-small', hidden: true });

  const refreshAll = () => {
    const n = rows.filter(r => r.hyp() && !r.added).length;
    allBtn.hidden = rows.filter(r => r.hyp()).length < 2;
    allBtn.textContent = `+ Thêm tất cả ${n} dòng làm giả thiết`;
    allBtn.disabled = n === 0;
  };

  lines.forEach((line, i) => {
    const inputId = 'imgLine' + i;
    const input = h('input', { type: 'text', id: inputId, class: 'line-text mono', value: line.text, spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off' });
    input.value = line.text;
    const tag = h('span', { class: 'line-tag', text: 'dạng giả thiết', hidden: true });
    const addBtn = h('button', { type: 'button', class: 'btn btn-small', text: '+ Thêm giả thiết', hidden: true });
    const useBtn = h('button', { type: 'button', class: 'btn btn-small', text: 'Dùng làm biểu thức' });
    const r = { added: false, hyp: () => tryLineAsHypothesis(input.value) };
    rows.push(r);
    const sync = () => {
      const hyp = r.hyp();
      tag.hidden = !hyp; addBtn.hidden = !hyp;
      addBtn.disabled = r.added; addBtn.textContent = r.added ? 'Đã thêm ✓' : '+ Thêm giả thiết';
      refreshAll();
    };
    input.addEventListener('input', () => { r.added = false; sync(); });
    addBtn.addEventListener('click', () => {
      const hyp = r.hyp(); if (!hyp) return;
      const res = addFact(hyp.exprPart, String(hyp.value));
      if (!res.ok) { showHypError(res.error); showToast(`Dòng ${i + 1}: ${res.error}`, { kind: 'error' }); return; }
      showHypError(''); r.added = true; sync();
    });
    useBtn.addEventListener('click', () => {
      $('exprInput').value = input.value;
      activateTab('text', false);
      $('exprInput').focus();
      showToast('Đã đưa dòng này vào ô biểu thức.');
    });
    area.append(h('div', { class: 'review-row' },
      h('img', { class: 'review-thumb', alt: `Dòng ${i + 1} trong ảnh`, src: bandThumb(canvas, line.top, line.bottom) }),
      h('div', { class: 'review-main' },
        h('label', { class: 'sr-only', for: inputId, text: `Chữ nhận diện được ở dòng ${i + 1}, có thể sửa` }), input, tag),
      h('div', { class: 'review-actions' }, addBtn, useBtn)));
    sync();
  });

  allBtn.addEventListener('click', () => {
    let added = 0;
    rows.forEach((r, i) => {
      const hyp = r.hyp();
      if (!hyp || r.added) return;
      const res = addFact(hyp.exprPart, String(hyp.value));
      if (res.ok) { r.added = true; added++; } else showToast(`Dòng ${i + 1}: ${res.error}`, { kind: 'error' });
    });
    area.querySelectorAll('.review-row').forEach((el, i) => {
      const b = el.querySelector('.review-actions .btn'); if (rows[i].added && b) { b.disabled = true; b.textContent = 'Đã thêm ✓'; }
    });
    refreshAll();
    if (added) showToast(`Đã thêm ${added} giả thiết.`);
  });
  area.append(h('div', { class: 'review-footer' }, allBtn));
  refreshAll();
}

function bandThumb(canvas, top, bottom) {
  const pad = 4, y0 = Math.max(0, top - pad), y1 = Math.min(canvas.height - 1, bottom + pad), hh = y1 - y0 + 1;
  const scale = Math.min(1, 44 / hh);
  const w = Math.max(1, Math.round(canvas.width * scale)), th = Math.max(1, Math.round(hh * scale));
  const c = makeCanvasEl(w, th);
  c.getContext('2d').drawImage(canvas, 0, y0, canvas.width, hh, 0, 0, w, th);
  return c.toDataURL('image/png');
}

function setImgStatus(msg) { $('imgStatus').textContent = msg || ''; }

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const WIDE_IMAGE_LIMIT = 1000;
const SMALL_IMAGE_LIMIT = 400;
const SMALL_IMAGE_TARGET = 640;
const MAX_UPSCALE = 2;

/**
 * Scales an image for recognition: wide images down, small ones up a little so
 * thin strokes survive thresholding.
 * @param {HTMLImageElement} img - the loaded image
 * @returns {HTMLCanvasElement} canvas with a white background and the image
 */
function canvasForRecognition(img) {
  let scale = 1;
  if (img.width > WIDE_IMAGE_LIMIT) {
    scale = WIDE_IMAGE_LIMIT / img.width;
  } else if (img.width < SMALL_IMAGE_LIMIT) {
    scale = Math.min(MAX_UPSCALE, SMALL_IMAGE_TARGET / img.width);
  }
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));
  const canvas = makeCanvasEl(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(img, 0, 0, width, height);
  return canvas;
}

/**
 * Shows what was read from an image: one expression goes straight into the
 * expression box, several lines open the review list.
 * @param {Array<{text: string}>} lines - recognised lines
 * @param {HTMLCanvasElement} canvas - the image they came from
 * @returns {void}
 */
function showRecognizedLines(lines, canvas) {
  if (lines.length === 0) {
    setImgStatus('Không tìm thấy chữ nào trong ảnh. Thử ảnh rõ nét và cắt sát phần chữ hơn.');
    return;
  }
  if (lines.length === 1 && !lines[0].text.includes('=')) {
    $('exprInput').value = lines[0].text;
    activateTab('text', false);
    setImgStatus(`Đã nhận diện: “${lines[0].text}” — kiểm tra và sửa lại nếu cần trước khi bấm Giải.`);
    showToast('Đã đưa kết quả nhận diện vào ô biểu thức. Hãy kiểm tra lại trước khi giải.');
    saveState();
    return;
  }
  setImgStatus(`Đã nhận diện ${lines.length} dòng — kiểm tra, sửa chữ nếu sai, rồi chọn cách dùng cho từng dòng.`);
  renderImageReview(lines, canvas);
}

/**
 * Recognises a loaded image, reporting progress and keeping the page responsive.
 * @param {HTMLImageElement} img - the loaded image
 * @param {string} dataUrl - the image as a data URL, for the preview
 * @returns {Promise<void>} resolves when the result is on screen
 */
async function recognizeImage(img, dataUrl) {
  $('imgPreview').src = dataUrl;
  $('imgPreviewWrap').hidden = false;
  const canvas = canvasForRecognition(img);
  setImgStatus('Đang chuẩn bị bộ mẫu chữ…');
  await yieldToBrowser();
  try {
    const templates = getImgTemplates();
    const report = (index, count) => setImgStatus(`Đang nhận diện dòng ${index + 1}/${count}…`);
    const lines = await recognizeLinesProgressively(canvas, templates, makeCanvasEl, report);
    showRecognizedLines(lines.filter((line) => line.text.trim()), canvas);
  } catch (error) {
    setImgStatus(`Không xử lý được ảnh này: ${error.message}`);
  }
}

/**
 * Entry point for a chosen, dropped or pasted image file.
 * @param {File|null} file - the file, if any
 * @returns {void}
 */
function handleImageFile(file) {
  if (!file) {
    return;
  }
  if (!/^image\//.test(file.type)) {
    setImgStatus('Tệp này không phải ảnh.');
    return;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    setImgStatus('Ảnh quá lớn (tối đa 20 MB).');
    return;
  }
  setImgStatus('Đang xử lý ảnh…');
  $('imgReviewArea').innerHTML = '';
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => recognizeImage(img, reader.result);
    img.onerror = () => setImgStatus('Không đọc được ảnh này.');
    img.src = reader.result;
  };
  reader.onerror = () => setImgStatus('Không đọc được tệp ảnh.');
  reader.readAsDataURL(file);
}

function copyLatexSolution(steps, queryLatex, finalResult, btn) {
  const tex = buildLatexSnippet(steps, queryLatex, finalResult);
  const done = () => {
    const old = btn.textContent; btn.textContent = 'Đã sao chép ✓'; setTimeout(() => { btn.textContent = old; }, 1600);
    showToast('Đã sao chép mã LaTeX thuần (không kèm màu). Cần gói amsmath khi dán vào tài liệu của bạn.');
  };
  const fallback = () => showToast('Trình duyệt chặn sao chép tự động. Hãy dùng nút “Tải .tex” thay thế.', { kind: 'error' });
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(tex).then(done).catch(fallback);
  else fallback();
}
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = h('a', { download: name, href: url });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function downloadLatexFile(steps, queryLatex, finalResult) {
  const givens = state.hypotheses.map(x => ({ latex: hypothesisLatex(x.node, x.value) }))
    .concat(state.independentGroups.map(g => ({ text: 'Độc lập: ' + g.names.join(', ') })))
    .concat(state.mutexPairs.map(p => ({ text: 'Xung khắc: ' + p.join(', ') })))
    .concat(state.partitions.map(p => ({ text: 'Phân hoạch: ' + p.join(', ') })));
  downloadBlob(new Blob([buildLatexDocument(steps, queryLatex, finalResult, givens)], { type: 'text/x-tex;charset=utf-8' }), 'loi-giai.tex');
}
function downloadResultsPng(el) {
  if (typeof html2canvas === 'undefined') { showToast('Không tải được thư viện tạo ảnh (cần mạng).', { kind: 'error' }); return; }
  html2canvas(el, { backgroundColor: '#1F2926', scale: 2 }).then(canvas => {
    const link = h('a', { download: 'loi-giai.png', href: canvas.toDataURL('image/png') });
    document.body.append(link); link.click(); link.remove();
  }).catch(() => showToast('Không tạo được ảnh để tải về.', { kind: 'error' }));
}

// ---------------------------------------------------------------- solving
/**
 * Short note on how a solution was derived, appended to the percentage.
 * @param {string} via - 'rule', 'linear' or 'hybrid'
 * @returns {string} text, or an empty string for a purely rule-based solution
 */
function methodNote(via) {
  if (via === 'linear') {
    return ' · suy ngược bằng hệ phương trình tuyến tính';
  }
  if (via === 'hybrid') {
    return ' · kết hợp quy tắc và hệ phương trình tuyến tính';
  }
  return '';
}

/**
 * The exact range a probability can take given the facts, as a sentence.
 * @param {object|null} model - linear model, or null
 * @param {object} queryNode - the query expression
 * @returns {string} sentence, or an empty string when no range is known
 */
function rangeSentence(model, queryNode) {
  const range = model && !model.problem ? model.bounds(queryNode) : null;
  if (!range) {
    return '';
  }
  return ` Với các giả thiết hiện có, giá trị này có thể nằm trong khoảng từ ${fmtNum(range.min)} đến ${fmtNum(range.max)}.`;
}

/**
 * Explains why a query has no number: undefined, or not enough facts.
 * @param {object} out - the engine's answer
 * @param {object} queryNode - the query expression
 * @returns {string} message for the result card
 */
function unresolvedNote(out, queryNode) {
  if (out.undefinedReason) {
    return out.undefinedReason;
  }
  const missing = out.missing && out.missing.size
    ? ` Còn thiếu giá trị cho: ${[...out.missing].join(', ')}.`
    : '';
  const advice = ' Thử thêm giả thiết hoặc khai báo độc lập / xung khắc / phân hoạch nếu đề bài có nói.';
  return `Chưa đủ giả thiết để tính ra số.${missing}${rangeSentence(out.model, queryNode)}${advice}`;
}

/**
 * One equation of a step, shown under the step's main formula.
 * @param {string} latex - the equation
 * @returns {HTMLElement} element
 */
function renderConstraintLine(latex) {
  const line = h('div', { class: 'step-eq step-constraint' });
  renderKatexTo(line, latex, false);
  return line;
}

/**
 * One step of the worked solution.
 * @param {{rule: string, eq: string, note: (string|undefined), lines: (Array|undefined)}} step
 * @returns {HTMLElement} list item
 */
function renderStep(step) {
  const equation = h('div', { class: 'step-eq' });
  renderKatexTo(equation, step.eq, true);
  const note = step.note ? h('p', { class: 'step-note', text: step.note }) : null;
  const lines = (step.lines || []).map(renderConstraintLine);
  return h('li', { class: 'step' }, h('div', { class: 'step-rule', text: step.rule }), equation, note, ...lines);
}

function runSolve() {
  const body = $('resultsBody');
  body.innerHTML = '';
  const note = (text, kind) => { body.append(h('p', { class: kind === 'error' ? 'result-error' : 'hint', role: kind === 'error' ? 'alert' : null, text })); return null; };

  const text = getActiveInputText();
  if (!text.trim()) { note('Hãy nhập một biểu thức trước.'); return; }
  let query;
  try { query = parseQuery(text); } catch (e) { note('Không đọc được biểu thức: ' + e.message, 'error'); return; }
  // the query as typed (tidied, not simplified): the engine states any
  // simplification it makes as a step instead of changing the question silently
  const queryNode = flattenBasic(query.arg);
  const ctx = buildContext();
  let out;
  try { out = solveQuery(queryNode, ctx, colorOf); } catch (e) { note('Có lỗi khi giải biểu thức này: ' + e.message, 'error'); return; }

  const queryLatex = toProbLatex(queryNode, colorOf);
  const finalResult = { numeric: out.numeric, latex: out.latex };
  const venn = out.atoms.length ? computeMinterms(out.atoms, ctx, out.model) : null;

  // --- warnings: contradictory facts first, else any out-of-range result
  const warnings = [];
  if (out.model && out.model.problem) warnings.push(out.model.problem.text);
  else if (venn) consistencyWarnings(venn.names, venn.regions, out.numeric).forEach(w => warnings.push(w.text));
  if (warnings.length) {
    body.append(h('div', { class: 'banner banner-danger', role: 'alert' },
      h('strong', { text: 'Các giả thiết có vẻ mâu thuẫn. ' }), warnings.join(' ')));
  }

  // --- result card
  const toolbar = h('div', { class: 'result-tools' });
  const copyBtn = h('button', { type: 'button', class: 'btn btn-small', text: 'Sao chép LaTeX' });
  copyBtn.addEventListener('click', () => copyLatexSolution(out.steps, queryLatex, finalResult, copyBtn));
  toolbar.append(copyBtn,
    h('button', { type: 'button', class: 'btn btn-small', text: 'Tải .tex', onclick: () => downloadLatexFile(out.steps, queryLatex, finalResult) }),
    h('button', { type: 'button', class: 'btn btn-small', text: 'Tải ảnh PNG', onclick: () => downloadResultsPng(body) }));

  const ans = h('div', { class: 'result-answer' });
  let spoken;
  if (out.numeric != null) {
    const fr = bestFraction(out.numeric);
    let tex = `${queryLatex} = ${fmtNum(out.numeric)}`;
    if (fr && fr.q > 1) tex += (fr.exact ? ' = ' : ' \\approx ') + `\\dfrac{${fr.p}}{${fr.q}}`;
    renderKatexTo(ans, tex, true);
    spoken = `Kết quả: ${fmtNum(out.numeric)}` + (fr && fr.q > 1 ? `, tức ${fr.p} phần ${fr.q}` : '');
  } else {
    renderKatexTo(ans, `${queryLatex} = ${out.latex}`, true);
    spoken = 'Chưa đủ giả thiết để tính ra số.';
  }
  const card = h('section', { class: 'result-card' + (out.numeric == null ? ' unresolved' : ''), 'aria-labelledby': 'resLabel' },
    h('div', { class: 'result-head' }, h('h3', { id: 'resLabel', class: 'result-label', text: 'Kết quả' }), toolbar), ans);
  if (out.numeric != null) {
    card.append(h('p', { class: 'result-aux', text: `≈ ${fmtNum(out.numeric * 100)}%${methodNote(out.via)}` }));
  } else {
    card.append(h('p', { class: 'missing-note', text: unresolvedNote(out, queryNode) }));
  }
  body.append(card);

  // --- steps
  body.append(h('h3', { class: 'section-title', text: 'Các bước giải' }));
  if (!out.steps.length) {
    const text = out.numeric === null
      ? 'Chưa có bước giải vì chưa tính ra được kết quả.'
      : 'Biểu thức này trùng khớp trực tiếp với một giả thiết đã biết, không cần khai triển thêm.';
    body.append(h('p', { class: 'hint', text }));
  } else {
    const ol = h('ol', { class: 'steps' });
    out.steps.forEach(step => ol.append(renderStep(step)));
    body.append(ol);
  }

  // --- Venn
  if (venn) {
    const diagram = renderVennDiagram(venn.names, venn.regions, colorOf);
    if (diagram) {
      body.append(h('h3', { class: 'section-title', text: 'Biểu đồ Venn' }));
      if (diagram.svg) {
        const wrap = h('div', { id: 'vennSvgContainer', class: 'venn-wrap', role: 'img', 'aria-label': 'Biểu đồ Venn của ' + venn.names.join(', ') + '; bảng số liệu các vùng nằm bên dưới' });
        wrap.innerHTML = diagram.svg;
        body.append(wrap);
        const copyTikz = h('button', { type: 'button', class: 'btn btn-small', text: 'Sao chép mã TikZ' });
        copyTikz.addEventListener('click', () => {
          const code = renderVennTikz(venn.names, venn.regions, colorOf);
          const ok = () => showToast('Đã sao chép mã TikZ của biểu đồ Venn (cần \\usepackage{tikz}).');
          const bad = () => showToast('Trình duyệt chặn sao chép tự động. Hãy dùng nút “Tải TikZ (.tex)”.', { kind: 'error' });
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(ok).catch(bad); else bad();
        });
        body.append(h('div', { class: 'result-tools venn-tools' }, copyTikz,
          h('button', { type: 'button', class: 'btn btn-small', text: 'Tải TikZ (.tex)', onclick: () => downloadBlob(new Blob([renderVennTikzDocument(venn.names, venn.regions, colorOf)], { type: 'text/x-tex;charset=utf-8' }), 'venn.tex') })));
        const tbl = renderVennTable(venn.names, venn.regions, colorOf);
        const det = h('details', { class: 'venn-data' }, h('summary', { text: 'Xem bảng số liệu các vùng' }));
        const tw = h('div', { class: 'table-wrap' }); tw.innerHTML = tbl.html; det.append(tw);
        body.append(det);
      } else if (diagram.isTable) {
        const tw = h('div', { id: 'vennTableWrap', class: 'table-wrap' }); tw.innerHTML = diagram.html;
        body.append(tw, h('p', { class: 'hint', text: `Từ 5 tập hợp trở lên không thể vẽ Venn bằng đường cong lồi mà vẫn đủ mọi vùng giao, nên hiển thị dạng bảng liệt kê cả ${Math.pow(2, venn.names.length)} vùng.` }));
      }
    }
  }

  $('liveStatus').textContent = 'Đã giải xong. ' + spoken;
  if (window.matchMedia && window.matchMedia('(max-width: 899px)').matches && $('resultsPanel').scrollIntoView) {
    $('resultsPanel').scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }
}

// ---------------------------------------------------------------- 2x2 table
// Four joint probabilities (or three, with the last implied) become the four
// hypotheses P(A∩B), P(A∩B'), P(A'∩B), P(A'∩B') at once.
function addContingency(v) {
  const nameOk = n => /^[A-TV-Z][A-Za-z0-9]{0,3}$/.test(n);
  if (!nameOk(v.a) || !nameOk(v.b) || v.a === v.b) return 'Tên hai biến cố phải khác nhau, bắt đầu bằng một chữ cái hoa (trừ U), ví dụ A và B.';
  const vals = v.cells.map(t => (t.trim() === '' ? null : parseValueInput(t)));
  const blanks = vals.filter(x => x === null).length;
  if (vals.some(x => x !== null && (isNaN(x) || x < 0 || x > 1))) return 'Mỗi ô phải là một số (hoặc phân số) trong đoạn [0, 1].';
  if (blanks > 1) return 'Chỉ được để trống nhiều nhất một ô (ô còn lại tự suy ra từ tổng bằng 1).';
  if (blanks === 1) {
    const rest = 1 - vals.reduce((s, x) => s + (x || 0), 0);
    if (rest < -1e-9 || rest > 1 + 1e-9) return 'Ba ô đã nhập có tổng vượt quá 1, không còn chỗ cho ô trống.';
    vals[vals.indexOf(null)] = Math.max(0, rest);
  } else if (Math.abs(vals.reduce((s, x) => s + x, 0) - 1) > 1e-6) {
    return 'Bốn ô phải có tổng bằng 1 (hiện là ' + fmtNum(vals.reduce((s, x) => s + x, 0)) + ').';
  }
  const exprs = [`${v.a} n ${v.b}`, `${v.a} n ${v.b}'`, `${v.a}' n ${v.b}`, `${v.a}' n ${v.b}'`];
  const next = state.hypotheses.slice();
  exprs.forEach((e, i) => {
    const node = flatten(parseQuery(e).arg), key = canonicalKey(node);
    const entry = { node, value: vals[i], key }, at = next.findIndex(x => x.key === key);
    if (at >= 0) next[at] = entry; else next.push(entry);
  });
  const problem = problemIntroducedBy({ hypotheses: next });
  if (problem) return 'Bảng này mâu thuẫn với các giả thiết đã có. ' + problem;
  state.hypotheses = next;
  renderHypothesesList();
  saveState();
  showToast('Đã thêm 4 giả thiết từ bảng 2×2.');
  return null;
}

function openContingencyDialog() {
  openModal({
    title: 'Nhập bảng 2×2', confirmLabel: 'Thêm vào giả thiết',
    description: 'Điền xác suất của từng ô (số thập phân hoặc phân số). Có thể để trống một ô, ô đó sẽ tự suy ra từ tổng bằng 1.',
    build: (box, refresh) => {
      const field = (cls, label, value, mode) => h('input', { type: 'text', class: cls, 'aria-label': label, value, inputmode: mode || 'decimal', spellcheck: 'false', autocomplete: 'off', oninput: refresh });
      const nameA = field('tbl-name', 'Tên biến cố thứ nhất', 'A', 'text'), nameB = field('tbl-name', 'Tên biến cố thứ hai', 'B', 'text');
      nameA.value = 'A'; nameB.value = 'B';
      nameA.maxLength = nameB.maxLength = 4;
      const cells = ['P(A ∩ B)', "P(A ∩ B')", "P(A' ∩ B)", "P(A' ∩ B')"].map(l => field('tbl-cell', 'Xác suất ' + l, '', 'decimal'));
      // the row and column headings follow the names being typed
      const colB = h('th', { scope: 'col' }), colNotB = h('th', { scope: 'col' });
      const rowA = h('th', { scope: 'row' }), rowNotA = h('th', { scope: 'row' });
      const relabel = () => {
        const a = nameA.value.trim() || 'A', b = nameB.value.trim() || 'B';
        colB.textContent = 'trong ' + b; colNotB.textContent = 'không trong ' + b;
        rowA.textContent = 'trong ' + a; rowNotA.textContent = 'không trong ' + a;
      };
      nameA.addEventListener('input', relabel); nameB.addEventListener('input', relabel); relabel();
      const table = h('table', { class: 'tbl22' },
        h('thead', null, h('tr', null, h('td'), colB, colNotB)),
        h('tbody', null,
          h('tr', null, rowA, h('td', null, cells[0]), h('td', null, cells[1])),
          h('tr', null, rowNotA, h('td', null, cells[2]), h('td', null, cells[3]))));
      box.append(h('div', { class: 'tbl-names' }, h('label', null, 'Biến cố 1', nameA), h('label', null, 'Biến cố 2', nameB)), table);
      const total = () => cells.reduce((s, c) => s + (c.value.trim() === '' ? 0 : (parseValueInput(c.value) || 0)), 0);
      return {
        ready: () => cells.filter(c => c.value.trim() !== '').length >= 3,
        summary: () => 'Tổng các ô đã nhập: ' + fmtNum(total()),
        value: () => ({ a: nameA.value.trim(), b: nameB.value.trim(), cells: cells.map(c => c.value) }),
        focus: cells[0],
      };
    },
    onConfirm: v => addContingency(v),
  });
}

// ---------------------------------------------------------------- practice
function loadExerciseIntoTool(ex) {
  state.hypotheses = ex.facts.map(([e, val]) => { const node = flatten(parseQuery(e).arg); return { node, value: parseValueInput(val), key: canonicalKey(node) }; });
  state.independentGroups = ex.indep.map(names => ({ names: names.slice() }));
  state.mutexPairs = [];
  ex.mutex.forEach(g => { for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) state.mutexPairs.push([g[i], g[j]]); });
  state.partitions = ex.partitions.map(p => p.slice());
  $('exprInput').value = ex.question;
  activateTab('text', false);
  showHypError('');
  renderHypothesesList();
  saveState();
  runSolve();
}

const PRACTICE_MESSAGES = {
  precision: 'Giá trị làm tròn đúng nhưng chưa đủ chính xác: đáp án là một số dài, hãy ghi dưới dạng phân số hoặc làm tròn ít nhất 3 chữ số thập phân.',
  truncated: 'Gần đúng, nhưng bạn đã cắt bớt chữ số thay vì làm tròn — chữ số cuối cần làm tròn lên.',
  close: 'Gần đúng nhưng chưa chính xác: đáp án không khớp từng chữ số. Hãy kiểm tra lại phép tính (ghi phân số sẽ tránh được sai số làm tròn).',
  wrong: 'Chưa đúng, thử lại nhé (hoặc bấm “Gợi ý”).',
  invalid: 'Không đọc được đáp án. Hãy nhập số thập phân (0.35), phân số (7/20) hoặc phần trăm (35%).',
};

function openPracticeDialog() {
  let seed = (Date.now() % 1000003) | 0;
  let ex = makeExercise(seed);
  let view = 'story';
  openModal({
    title: 'Luyện tập', confirmLabel: 'Kiểm tra', cancelLabel: 'Đóng',
    description: 'Đề ngẫu nhiên, luôn có đáp án. Đáp án được chấm chính xác: viết phân số, hoặc số thập phân làm tròn đúng (từ 3 chữ số thập phân với số dài).',
    build: (box, refresh, close) => {
      const storyEl = h('div', { class: 'practice-story' });
      const factsEl = h('ul', { class: 'practice-facts' });
      const questionEl = h('p', { class: 'practice-question' });
      const hintEl = h('p', { class: 'hint', hidden: true });
      const revealEl = h('p', { class: 'hint', hidden: true });
      const answer = h('input', { type: 'text', class: 'practice-answer', 'aria-label': 'Đáp án của bạn (số thập phân, phân số hoặc phần trăm)', placeholder: 'Đáp án: 0.35 hoặc 7/20', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off', oninput: refresh });
      const toggle = h('button', { type: 'button', class: 'btn btn-small', onclick: () => { view = view === 'story' ? 'formal' : 'story'; render(); } });
      const render = () => {
        const asStory = view === 'story' && ex.story;
        storyEl.hidden = !asStory; factsEl.hidden = !!asStory; questionEl.hidden = !!asStory;
        toggle.textContent = asStory ? 'Xem dạng ký hiệu' : 'Xem dạng lời văn'; toggle.hidden = !ex.story;
        storyEl.innerHTML = '';
        if (ex.story) {
          ex.story.lines.forEach(l => storyEl.append(h('p', { text: l })));
          const ev = h('p', { class: 'practice-events' }, 'Gọi ');
          ex.story.events.forEach(([name, desc], i) => {
            const nm = h('strong', { text: name }); nm.style.color = colorOf(name);
            ev.append(nm, ` là biến cố “${desc}”` + (i < ex.story.events.length - 1 ? '; ' : '.'));
          });
          storyEl.append(ev, h('p', { class: 'practice-question', text: ex.story.ask }));
        }
        factsEl.innerHTML = '';
        ex.facts.forEach(([e, val]) => { const li = h('li'); const node = flatten(parseQuery(e).arg); renderKatexTo(li, hypothesisLatex(node, parseValueInput(val)), false); factsEl.append(li); });
        ex.indep.forEach(g => factsEl.append(h('li', { text: g.join(', ') + ' độc lập với nhau' })));
        ex.mutex.forEach(g => factsEl.append(h('li', { text: g.join(', ') + ' đôi một xung khắc' })));
        ex.partitions.forEach(p => factsEl.append(h('li', { text: p.join(', ') + ' là một phân hoạch' })));
        questionEl.textContent = 'Tính ';
        const q = h('span'); renderKatexTo(q, toProbLatex(flatten(parseQuery(ex.question).arg), colorOf), false); questionEl.append(q);
        hintEl.textContent = 'Gợi ý: ' + ex.hint; hintEl.hidden = true;
        revealEl.hidden = true;
        answer.value = '';
        refresh();
      };
      box.append(storyEl, factsEl, questionEl, answer, hintEl, revealEl, h('div', { class: 'practice-actions' },
        toggle,
        h('button', { type: 'button', class: 'btn btn-small', text: 'Gợi ý', onclick: () => { hintEl.hidden = !hintEl.hidden; } }),
        h('button', { type: 'button', class: 'btn btn-small', text: 'Xem đáp án', onclick: () => { revealEl.textContent = 'Đáp án: ' + describeAnswer(ex); revealEl.hidden = false; } }),
        h('button', { type: 'button', class: 'btn btn-small', text: 'Đề khác', onclick: () => { seed += 7919; ex = makeExercise(seed); render(); answer.focus(); } }),
        h('button', { type: 'button', class: 'btn btn-small', text: 'Xem lời giải trong công cụ', onclick: () => { const cur = ex; close(); loadExerciseIntoTool(cur); } })));
      render();
      return { ready: () => answer.value.trim() !== '', value: () => answer.value, focus: answer, summary: () => '' };
    },
    onConfirm: text => {
      const { verdict } = gradeAnswer(ex, text);
      if (verdict === 'correct') return { keepOpen: true, ok: true, message: `Chính xác! Đáp án là ${describeAnswer(ex)}. Bấm “Đề khác” để làm tiếp.` };
      return { keepOpen: true, ok: false, message: PRACTICE_MESSAGES[verdict] };
    },
  });
}

// ---------------------------------------------------------------- share
function shareUrl() {
  const base = location.href.split('#')[0];
  return base + '#s=' + encodeShareState(serializeState());
}
function shareLink() {
  const url = shareUrl();
  const done = () => showToast(location.protocol === 'file:'
    ? 'Đã sao chép liên kết, nhưng trang đang mở từ máy bạn nên người khác chưa mở được. Hãy đưa trang lên web (GitHub Pages) hoặc gửi tệp .html kèm liên kết.'
    : 'Đã sao chép liên kết. Ai mở liên kết sẽ thấy đúng bài toán này (dữ liệu nằm trong liên kết, không gửi lên máy chủ).');
  const fail = () => { try { history.replaceState(null, '', url); } catch (e) { /* ignore */ } showToast('Không sao chép tự động được; liên kết đã nằm trên thanh địa chỉ — hãy sao chép từ đó.', { kind: 'error' }); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(fail); else fail();
}
function loadFromHash() {
  const m = location.hash.match(/^#s=([A-Za-z0-9_-]+)$/);
  const d = m && decodeShareState(m[1]);
  if (!d) return false;
  applySnapshot(d);
  showToast('Đã nạp bài toán từ liên kết.');
  runSolve();
  return true;
}

// ---------------------------------------------------------------- examples
const EXAMPLES = [
  { id: 'pie2', label: 'Bù trừ — 2 biến cố', expr: 'P(A U B)', facts: [['A', 0.5], ['B', 0.3], ['A n B', 0.1]] },
  { id: 'pie3', label: 'Bù trừ — 3 biến cố', expr: 'P(A U B U C)', facts: [['A', 0.3], ['B', 0.4], ['C', 0.5], ['A n B', 0.1], ['A n C', 0.15], ['B n C', 0.2], ['A n B n C', 0.05]] },
  { id: 'indep', label: 'Hai biến cố độc lập', expr: 'P(A U B)', facts: [['A', 0.5], ['B', 0.4]], indep: [['A', 'B']] },
  { id: 'mutex', label: 'Hai biến cố xung khắc', expr: 'P(A U B)', facts: [['A', 0.3], ['B', 0.2]], mutex: [['A', 'B']] },
  { id: 'cond', label: 'Xác suất có điều kiện', expr: 'P(B|A)', facts: [['A', 0.5], ['AB', 0.2]] },
  { id: 'inverse', label: 'Suy ngược: tìm P(A∩B) từ P(A∪B)', expr: 'P(A n B)', facts: [['A', 0.5], ['B', 0.6], ['A U B', 0.8]] },
  { id: 'bayes', label: 'Bayes & xác suất toàn phần', expr: 'P(B1|A)', facts: [['B1', 0.3], ['B2', 0.5], ['B3', 0.2], ['A|B1', 0.1], ['A|B2', 0.2], ['A|B3', 0.05]], partitions: [['B1', 'B2', 'B3']] },
  { id: 'four', label: '4 biến cố, dữ kiện điều kiện ẩn', expr: 'P(A U B U C U D)', facts: [['A', 0.3], ['B', 0.3], ['C', 0.4], ['D', 0.4], ['A n B', 0.1], ['A n C', 0.1], ['A n D', 0.1], ['B n C', 0.1], ['B n D', 0.1], ['C|D', 0.375], ['A n B n C', 0.03], ['A n B n D', 0.03], ['C n D | A', '2/15'], ['D | B n C', 0.4], ['A n B n C n D', 0.01]] },
];

function loadExample(id, solve) {
  const ex = EXAMPLES.find(e => e.id === id);
  if (!ex) return;
  state.hypotheses = []; state.independentGroups = []; state.mutexPairs = []; state.partitions = [];
  ex.facts.forEach(([e, v]) => {
    const node = flatten(parseQuery(e).arg);
    state.hypotheses.push({ node, value: parseValueInput(String(v)), key: canonicalKey(node) });
  });
  (ex.indep || []).forEach(names => state.independentGroups.push({ names }));
  (ex.mutex || []).forEach(p => state.mutexPairs.push(p));
  state.partitions = (ex.partitions || []).map(p => p.slice());
  $('exprInput').value = ex.expr;
  activateTab('text', false);
  showHypError('');
  renderHypothesesList();
  saveState();
  if (solve) runSolve();
}

// ---------------------------------------------------------------- wiring
/**
 * A probability as the person would type it: an exact small fraction when the
 * value is one (2/3), otherwise a decimal.
 * @param {number} value - probability
 * @returns {string} text for the value field
 */
function valueToText(value) {
  const fraction = bestFraction(value);
  const isNiceFraction = fraction && fraction.exact && fraction.q > 1 && fraction.q <= 1000;
  return isNiceFraction ? `${fraction.p}/${fraction.q}` : fmtNum(value);
}

/**
 * Loads a stated fact back into the form to change it. Saving replaces the
 * fact, even when its expression was edited.
 * @param {{node: object, value: number, key: string}} entry - the hypothesis
 * @returns {void}
 */
function startEditingHypothesis(entry) {
  state.editingKey = entry.key;
  $('hypExpr').value = exprToText(entry.node);
  $('hypValue').value = valueToText(entry.value);
  showHypError('');
  $('hypValue').focus();
  $('hypValue').select();
  showToast(`Đang sửa ${plainFact(entry)}. Sửa rồi bấm Thêm để lưu.`, {
    action: { label: 'Hủy sửa', onClick: cancelEditingHypothesis },
  });
}

/**
 * Leaves edit mode without saving.
 * @returns {void}
 */
function cancelEditingHypothesis() {
  state.editingKey = null;
  $('hypExpr').value = '';
  $('hypValue').value = '';
}

/**
 * After a successful save, removes the fact that was being edited when the
 * new text names a different event.
 * @param {string} savedKey - key of the fact that was just saved
 * @returns {void}
 */
function finishEditingHypothesis(savedKey) {
  if (state.editingKey && state.editingKey !== savedKey) {
    state.hypotheses = state.hypotheses.filter((entry) => entry.key !== state.editingKey);
    renderHypothesesList();
    saveState();
  }
  state.editingKey = null;
}

function submitHypothesis() {
  let exprText = $('hypExpr').value, valueText = $('hypValue').value;
  if (!valueText.trim() && exprText.includes('=')) {
    const hyp = tryLineAsHypothesis(exprText);
    if (hyp) { exprText = hyp.exprPart; valueText = String(hyp.value); }
  }
  const res = addFact(exprText, valueText);
  if (!res.ok) { showHypError(res.error); return; }
  finishEditingHypothesis(res.key);
  showHypError('');
  $('hypExpr').value = ''; $('hypValue').value = '';
  $('hypExpr').focus();
  if (res.updated) showToast('Đã cập nhật giá trị của giả thiết đã có.');
}

function init() {
  const sel = $('exampleSelect');
  EXAMPLES.forEach(e => sel.append(h('option', { value: e.id, text: e.label })));
  sel.addEventListener('change', () => { if (sel.value) loadExample(sel.value, true); sel.value = ''; });

  // tabs: click + arrow-key navigation
  tabEls().forEach(t => t.addEventListener('click', () => activateTab(t.dataset.mode, false)));
  document.querySelector('.tabs').addEventListener('keydown', e => {
    const list = tabEls(); const i = list.findIndex(t => t === document.activeElement);
    if (i < 0) return;
    const go = { ArrowRight: (i + 1) % list.length, ArrowLeft: (i - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
    if (go == null) return;
    e.preventDefault(); activateTab(list[go].dataset.mode, true);
  });

  // hypothesis form
  $('addHypForm').addEventListener('submit', e => { e.preventDefault(); submitHypothesis(); });
  $('hypExpr').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !$('hypValue').value.trim() && !$('hypExpr').value.includes('=')) { e.preventDefault(); $('hypValue').focus(); }
  });
  $('addIndepBtn').addEventListener('click', () => openModal({
    title: 'Khai báo các biến cố độc lập', description: 'Chọn từ 2 biến cố trở lên độc lập (từng đôi và cả nhóm) với nhau.',
    atoms: getAllKnownAtoms(), min: 2, max: null, confirmLabel: 'Xác nhận', onConfirm: names => declare('indep', names),
  }));
  $('addMutexBtn').addEventListener('click', () => openModal({
    title: 'Khai báo các biến cố xung khắc', description: 'Chọn từ 2 biến cố trở lên đôi một không thể cùng xảy ra (từng cặp có giao bằng rỗng). Chọn k biến cố sẽ khai báo cả k(k−1)/2 cặp.',
    atoms: getAllKnownAtoms(), min: 2, max: null, confirmLabel: 'Xác nhận', onConfirm: names => declare('mutex', names),
  }));
  $('setPartitionBtn').addEventListener('click', () => openModal({
    title: 'Khai báo một phân hoạch', description: 'Chọn các biến cố đôi một xung khắc và hợp lại là cả không gian mẫu (cần cho xác suất toàn phần và Bayes).',
    atoms: getAllKnownAtoms(), min: 2, max: null, confirmLabel: 'Đặt phân hoạch', onConfirm: names => declare('partition', names),
  }));
  $('modalBackdrop').addEventListener('mousedown', e => { if (e.target === $('modalBackdrop')) closeModal(); });
  $('clearHypBtn').addEventListener('click', () => {
    const n = state.hypotheses.length + declarationCount();
    if (!n) return;
    removeWithUndo(`Đã xóa ${n} giả thiết và khai báo`, () => { state.hypotheses = []; state.independentGroups = []; state.mutexPairs = []; state.partitions = []; });
    showHypError('');
  });

  // solve: button, Enter in the single-line inputs, Ctrl/Cmd+Enter anywhere
  $('solveBtn').addEventListener('click', runSolve);
  ['exprInput', 'latexInput'].forEach(id => $(id).addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runSolve(); }
  }));
  $('exprInput').addEventListener('input', saveState);
  $('latexInput').addEventListener('input', saveState);
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && $('modalBackdrop').hidden) { e.preventDefault(); runSolve(); }
  });

  // image: pick, drop, paste
  const drop = $('imageDrop'), fileInput = $('imageFile');
  drop.addEventListener('click', () => fileInput.click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  fileInput.addEventListener('change', () => { handleImageFile(fileInput.files[0]); fileInput.value = ''; });
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('dragging'); }));
  drop.addEventListener('drop', e => handleImageFile(e.dataTransfer && e.dataTransfer.files[0]));
  document.addEventListener('paste', e => {
    const item = [...((e.clipboardData && e.clipboardData.items) || [])].find(i => i.type && i.type.startsWith('image/'));
    if (!item) return;
    e.preventDefault(); activateTab('image', false); handleImageFile(item.getAsFile());
  });

  $('shareBtn').addEventListener('click', shareLink);
  $('practiceBtn').addEventListener('click', openPracticeDialog);
  $('tableBtn').addEventListener('click', openContingencyDialog);

  // a shared link wins over whatever was saved here; otherwise resume the saved work
  if (!loadFromHash()) {
    const saved = loadSavedState();
    if (saved) applySnapshot(saved); else loadExample('pie3', false);
  }
  renderHypothesesList();
  if (typeof katex === 'undefined') showToast('Chưa tải được KaTeX (cần mạng lần đầu) nên công thức tạm hiện dưới dạng mã LaTeX.', { kind: 'error', timeout: 9000 });
}

init();
