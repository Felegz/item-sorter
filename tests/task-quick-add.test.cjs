const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const TaskFormat = require('../sorter 2025/task-format.js');

const source = fs.readFileSync('sorter 2025/tasks-page.js', 'utf8');
const start = source.indexOf('    let quickAddSubmitting = false;');
const end = source.indexOf("    document.getElementById('add-btn').onclick = submitQuickAdd;", start);
assert(start >= 0 && end > start, 'quick-add handler must be wired to the add button');

const toolbarStart = source.indexOf("    const addInput = document.getElementById('add-input');");
const toolbarEnd = source.indexOf('    function closeQuickAdd()', toolbarStart);
assert(toolbarStart >= 0 && toolbarEnd > toolbarStart, 'capture toolbar must share the add-input');

function makeHandler(value, answer, dueDate = null) {
  const input = { value, blurCalls: 0, blur() { this.blurCalls++; } };
  const saved = [];
  const savedOptions = [];
  const prompts = [];
  const context = {
    addInput: input,
    addTasks: (tasks, options) => { saved.push([...tasks]); savedOptions.push(options); },
    captureDueDate: dueDate,
    showCaptureDueDate() {},
    TaskFormat,
    closeQuickAdd: () => {},
    window: { matchMedia: () => ({ matches: false }) },
    Swal: { fire: async options => { prompts.push(options); return answer; } },
  };
  const { submitQuickAdd } = vm.runInNewContext(`${source.slice(start, end)}\n({ submitQuickAdd })`, context);
  return { input, saved, savedOptions, prompts, submitQuickAdd };
}

(async () => {
  const single = makeHandler('Одна задача', {});
  await single.submitQuickAdd();
  assert.deepEqual(single.saved, [['Одна задача']]);
  assert.equal(single.prompts.length, 0);

  const separate = makeHandler('Первая @дом\r\n\r\nВторая #важно\nПервая @дом', { isConfirmed: true });
  await separate.submitQuickAdd();
  assert.deepEqual(separate.saved, [['Первая @дом', 'Вторая #важно', 'Первая @дом']]);
  assert.deepEqual(Array.from(separate.savedOptions[0].hashtags), ['важно']);
  assert.equal(separate.input.value, '');
  assert.equal(separate.prompts.length, 1);

  const joined = makeHandler('Первая строка\nВторая строка', { isDenied: true });
  await joined.submitQuickAdd();
  assert.deepEqual(joined.saved, [['Первая строка Вторая строка']]);

  const withMeta = makeHandler('Первая #один\nВторая #два', { isConfirmed: true }, '2026-12-10');
  await withMeta.submitQuickAdd();
  assert.deepEqual({ ...withMeta.savedOptions[0], hashtags: Array.from(withMeta.savedOptions[0].hashtags) },
    { hashtags: ['один', 'два'], dueDate: '2026-12-10' });

  const canceled = makeHandler('Первая\nВторая', { isDismissed: true });
  await canceled.submitQuickAdd();
  assert.deepEqual(canceled.saved, []);
  assert.equal(canceled.input.value, 'Первая\nВторая');

  const field = {
    value: 'Первая\nВторая', selectionStart: 6, selectionEnd: 6, focused: false,
    setRangeText(text, start, end) {
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
    },
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
    focus() { this.focused = true; }, blur() {},
  };
  const hashButton = {};
  const dueButton = { classList: { toggle() {} }, setAttribute(name, value) { this[name] = value; } };
  const dueLabel = { hidden: true, value: '', textContent: '' };
  const dropdown = {};
  const controls = {
    'add-input': field, 'add-hashtag-btn': hashButton,
    'add-due-btn': dueButton, 'add-due-label': dueLabel, 'ac-drop': dropdown,
  };
  let choice = '2026-12-10';
  let suggested = false;
  vm.runInNewContext(`${source.slice(toolbarStart, toolbarEnd)}\n({ captureDueDate })`, {
    document: { getElementById: id => controls[id] },
    TaskFormat, _acUpdate: () => { suggested = true; },
    chooseTaskDueDate: async () => choice,
  });
  hashButton.onclick();
  assert.equal(field.value, 'Первая #\nВторая');
  assert.equal(field.focused, true);
  assert.equal(suggested, true);
  const wordStart = source.indexOf('    function _acCurrentWord(');
  const wordEnd = source.indexOf('    function _acUpdate(', wordStart);
  const applyStart = source.indexOf('    function _acApply(');
  const applyEnd = source.indexOf('    function _acClose(', applyStart);
  const { _acApply } = vm.runInNewContext(
    `${source.slice(wordStart, wordEnd)}\n${source.slice(applyStart, applyEnd)}\n({ _acApply })`,
    { _acClose() {} },
  );
  _acApply(field, dropdown, 'важно');
  assert.equal(field.value, 'Первая #важно\nВторая', 'autocomplete must preserve task separators');
  await dueButton.onclick();
  assert.equal(dueLabel.textContent, '10.12.2026');
  assert.equal(dueLabel.hidden, false);
  choice = '';
  await dueButton.onclick();
  assert.equal(dueLabel.hidden, true);
  console.log('task quick add: passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
