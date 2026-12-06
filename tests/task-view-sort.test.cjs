const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('sorter 2025/tasks-page.js', 'utf8');
const start = source.indexOf('    function getSorted(');
const end = source.indexOf('    // --- Text helpers ---', start);
assert(start >= 0 && end > start, 'test the renderer connected to tasks.html');
const implementation = source.slice(start, end);
const html = fs.readFileSync('sorter 2025/tasks.html', 'utf8');
const task = (text, fields = {}) => ({ text, _raw: text, ...fields });
const names = rows => rows.filter(row => !row._sectionHeader).map(row => row.text).join(',');
const defaults = { proj: 'asc', pri: 'asc', due: 'asc', date: 'desc', text: 'asc' };
function sorted(mode, rows, directions = {}) {
  return vm.runInNewContext(`${implementation}\ngetSorted(rows)`, {
    sortMode: mode,
    sortDirections: { ...defaults, ...directions },
    priOrd: priority => priority ? priority.charCodeAt(0) - 64 : 27,
    rows,
  });
}

// Current display defaults are characterized before adding direction controls.
assert.equal(names(sorted('pri', [task('B', { priority: 'B' }), task('A', { priority: 'A' })])), 'A,B');
assert.equal(names(sorted('due', [task('Later', { _due: '2026-11-10' }), task('Soon', { _due: '2026-11-01' })])), 'Soon,Later');
assert.equal(names(sorted('date', [task('Old', { date: new Date('2026-10-01') }), task('New', { date: new Date('2026-11-01') })])), 'New,Old');
assert.equal(names(sorted('text', [task('Яблоко'), task('Арбуз')])), 'Арбуз,Яблоко');
assert.equal(sorted('proj', [task('B', { projects: ['Бета'] }), task('A', { projects: ['Альфа'] })])
  .filter(row => row._sectionHeader).map(row => row._label).join(','), '+Альфа,+Бета');

const priorityTasks = [task('No priority'), task('B1', { priority: 'B' }), task('A', { priority: 'A' }), task('B2', { priority: 'B' })];
assert.equal(names(sorted('pri', priorityTasks)), 'A,B1,B2,No priority');
assert.equal(names(sorted('pri', priorityTasks, { pri: 'desc' })), 'B1,B2,A,No priority');

const dueTasks = [task('No due'), task('Later', { _due: '2026-11-10' }), task('Soon', { _due: '2026-11-01' })];
assert.equal(names(sorted('due', dueTasks)), 'Soon,Later,No due');
assert.equal(names(sorted('due', dueTasks, { due: 'desc' })), 'Later,Soon,No due');

const datedTasks = [task('No date'), task('Old', { date: new Date('2026-10-01') }), task('New', { date: new Date('2026-11-01') })];
assert.equal(names(sorted('date', datedTasks)), 'New,Old,No date');
assert.equal(names(sorted('date', datedTasks, { date: 'asc' })), 'Old,New,No date');
assert.equal(names(sorted('text', [task('Яблоко'), task('Арбуз')], { text: 'desc' })), 'Яблоко,Арбуз');

const projects = [task('First', { projects: ['Бета', 'Альфа'] }), task('Second', { projects: ['Бета'] }), task('No project', { projects: [] })];
const projectRows = sorted('proj', projects, { proj: 'desc' });
assert.equal(projectRows.filter(row => row._sectionHeader).map(row => row._label).join(','), '+Бета,+Альфа,Без проекта');
assert.equal(names(projectRows), 'First,Second,First,No project', 'task with two projects stays in both groups');

const section = { _sectionHeader: true, _raw: 'SORTED', _label: 'SORTED' };
assert.equal(sorted('order', [section, task('First'), task('Second')])[0]._raw, 'SORTED');
assert.equal(names(sorted('order', [section, task('First'), task('Second')])), 'First,Second');
assert.match(html, /id="sort-direction-control" hidden>[\s\S]*?<select id="sort-direction">/,
  'desktop and mobile share one direction control');

const controlsStart = source.indexOf('    // Sort the current view only.');
const controlsEnd = source.indexOf('    // Clear filters', controlsStart);
assert(controlsStart >= 0 && controlsEnd > controlsStart);
const controls = {
  sort: {},
  'sort-direction': { options: [{ textContent: '' }, { textContent: '' }], value: '' },
  'sort-direction-control': { hidden: true },
};
let renders = 0;
vm.runInNewContext(source.slice(controlsStart, controlsEnd), {
  document: { getElementById: id => controls[id] },
  sortMode: 'order', sortDirections: { ...defaults }, render() { renders++; },
});
assert.equal(controls['sort-direction-control'].hidden, true, 'natural list order has no direction selector');
controls.sort.onchange({ target: { value: 'due' } });
assert.equal(controls['sort-direction-control'].hidden, false);
assert.equal(controls['sort-direction'].options[0].textContent, 'Ранние сроки сначала');
assert.equal(controls['sort-direction'].value, 'asc');
controls['sort-direction'].onchange({ target: { value: 'desc' } });
controls.sort.onchange({ target: { value: 'date' } });
assert.equal(controls['sort-direction'].value, 'desc', 'creation date keeps its existing newest-first default');
controls.sort.onchange({ target: { value: 'due' } });
assert.equal(controls['sort-direction'].value, 'desc', 'direction is remembered per criterion while the page is open');
assert.equal(renders, 4);

console.log('task view sort tests passed');
