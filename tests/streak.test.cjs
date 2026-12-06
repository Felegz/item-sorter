const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const memory = new Map();
let tasks = '';
const runtime = {
  isDeveloperMode: true,
  storageKey: key => 'sorter_dev_' + key,
  getItem: key => memory.get(key) ?? null,
  setItem: (key, value) => memory.set(key, String(value)),
  getTasks: () => tasks,
};
const badge = {
  dataset: {}, title: '', attributes: {},
  children: { '.streak-value': { textContent: '' } },
  querySelector(selector) { return this.children[selector]; },
  setAttribute(name, value) { this.attributes[name] = value; },
};
const browser = {
  SorterRuntime: runtime,
  document: { getElementById: id => id === 'streak-status' ? badge : null, addEventListener() {} },
  addEventListener() {}, setInterval() {},
};
const context = vm.createContext({ window: browser, console, Intl });
for (const file of ['markers.js', 'task-format.js', 'task-list-operations.js']) {
  vm.runInContext(fs.readFileSync(`sorter 2025/${file}`, 'utf8'), context, { filename: file });
}
browser.TaskFormat = context.TaskFormat;
browser.TaskListOperations = context.TaskListOperations;
vm.runInContext(fs.readFileSync('sorter 2025/streak.js', 'utf8'), context, { filename: 'streak.js' });
const streak = browser.SorterStreak;

assert.equal(streak.today(new Date('2026-03-28T23:30:00Z')), '2026-03-29');
assert.equal(streak.today(new Date('2026-12-31T23:30:00Z')), '2027-01-01');
streak.setMode('local');
assert.equal(streak.today(new Date('2026-10-05T23:30:00Z')),
  browser.TaskListOperations.localIsoDate(new Date('2026-10-05T23:30:00Z')));
streak.setMode('berlin');
assert.throws(() => streak.setMode('UTC'), /Unknown/);

tasks = [
  'x 2026-10-05 2026-09-01 Один @дом',
  'x 2026-10-05 2026-09-01 Один @дом', // Distinct identical occurrences.
  'x 2026-10-07 Мусор из GTD',
  'x 2026-02-30 Неверная дата',
  'Активная задача',
].join('\n\n');
assert.equal(streak.countText(tasks)['2026-10-05'], 2);
assert.equal(streak.countText(tasks)['2026-02-30'], undefined);
assert.equal(streak.calculate(streak.countText(tasks), '2026-10-07').days, 3);
assert.equal(streak.calculate(streak.countText(tasks), '2026-10-08').days, 3);
assert.equal(streak.calculate(streak.countText(tasks), '2026-10-09').days, 3);
assert.equal(streak.calculate(streak.countText(tasks), '2026-10-10').days, 0);
assert.equal(streak.calculate({ '2026-10-05': 1, '2026-10-07': 1, '2026-10-09': 1 }, '2026-10-09').days, 5);
assert.equal(streak.calculate({ '2026-10-05': 1, '2026-10-08': 1 }, '2026-10-08').days, 1);

// Undo removes exactly one occurrence from the source document and the count.
tasks = tasks.replace('x 2026-10-05 2026-09-01 Один @дом', '2026-09-01 Один @дом');
assert.equal(streak.countText(tasks)['2026-10-05'], 1);
streak.render();
assert.equal(badge.dataset.quality, 'complete');
assert.match(badge.children['.streak-value'].textContent, /^\d+$/);
assert.match(badge.attributes['aria-label'], /^Серия: \d+ /);

(async () => {
  // Two devices reading the same synced task and archive documents get the
  // same count; the archive read is revision-safe in the existing Dropbox layer.
  runtime.isDeveloperMode = false;
  browser.getToken = () => 'test-token';
  let archivedText = 'x 2026-10-07 В архиве\nx 2026-10-07 В архиве';
  memory.set('dbx_last_rev', 'test-rev');
  memory.set('dbx_last_tasks', tasks);
  browser.dbxReadComparisonFile = async path => {
    assert.equal(path, '/archive.txt');
    return { text: archivedText };
  };
  await streak.refreshArchive();
  assert.equal(streak.current().counts['2026-10-07'], 3);
  assert.equal(streak.current().complete, true);
  assert.equal(JSON.parse(memory.get('streak_archive_counts_v1'))['2026-10-07'], 2);

  // Removing one archived occurrence from tasks keeps the daily total after
  // the confirmed archive write, including before the next cloud download.
  tasks = 'x 2026-10-07 Перенести в архив';
  tasks = '';
  memory.set('dbx_last_tasks', tasks);
  archivedText += '\nx 2026-10-07 Перенести в архив';
  streak.recordArchived(['x 2026-10-07 Перенести в архив'], true);
  await streak.refreshArchive();
  assert.equal(streak.current().counts['2026-10-07'], 3);

  // A downloaded done.txt is local-only; never label its total as synced.
  streak.recordArchived(['x 2026-10-09 Локальный архив'], false);
  assert.equal(streak.current().counts['2026-10-09'], 1);
  assert.equal(streak.current().complete, false);

  for (const [page, before, after] of [
    ['tasks.html', 'streak.js', 'tasks-page.js'],
    ['index.html', 'streak.js', 'app.js'],
    ['process.html', 'streak.js', 'function showOutput'],
  ]) {
    const source = fs.readFileSync(`sorter 2025/${page}`, 'utf8');
    assert(source.indexOf(before) >= 0 && source.indexOf(before) < source.indexOf(after),
      `${page} must load streak before completion handlers`);
  }
  const taskPage = fs.readFileSync('sorter 2025/tasks.html', 'utf8');
  assert.equal((taskPage.match(/id="streak-status"/g) || []).length, 1);
  assert(taskPage.indexOf('id="streak-status"') < taskPage.indexOf('id="sync-badge"'));
  assert(taskPage.indexOf('id="streak-status"') < taskPage.indexOf('class="old-task-review-action"'));
  assert(!taskPage.includes('class="streak-detail"'));
  const css = fs.readFileSync('sorter 2025/tasks.css', 'utf8');
  const headerStyle = css.match(/\.app-header > \.streak-status\s*\{[^}]+\}/)?.[0];
  assert(headerStyle && !/\bborder\s*:|\bbackground\s*:|\bpadding\s*:/.test(headerStyle));
  console.log('PASS streak: calendar days, grace, duplicates, undo, archive and timezone');
})().catch(error => { console.error(error); process.exitCode = 1; });
