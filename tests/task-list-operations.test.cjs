const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = vm.createContext({ console });
for (const file of ['markers.js', 'task-format.js', 'task-list-operations.js']) {
  vm.runInContext(fs.readFileSync(`sorter 2025/${file}`, 'utf8'), context, { filename: file });
}
const operations = context.TaskListOperations;

(async function run() {
  assert.equal(
    operations.prepareNewTask('(B) Позвонить @телефон due:2026-09-12', { today: '2026-09-07' }),
    '(B) 2026-09-07 Позвонить @телефон due:2026-09-12'
  );
  assert.equal(
    operations.prepareNewTask('2026-09-01 Существующая дата due:2026-09-12', { today: '2026-09-07' }),
    '2026-09-01 Существующая дата due:2026-09-12'
  );
  assert.equal(
    operations.prepareNewTask('Задача #важно', { today: '2026-09-07', dueDate: '2026-09-15' }),
    '2026-09-07 Задача #важно due:2026-09-15'
  );
  assert.equal(
    operations.prepareNewTask('Задача #один due:2026-09-14', {
      today: '2026-09-07', hashtags: ['два', 'один'], dueDate: '2026-09-15',
    }),
    '2026-09-07 Задача #один #два due:2026-09-15'
  );
  assert.equal(
    operations.prepareNewTask('Задача due:2026-09-14', { today: '2026-09-07', dueDate: '' }),
    '2026-09-07 Задача'
  );

  const existingMarker = operations.insertTaskIntoInbox([
    'SORTED (2026.09.01)',
    'Старая задача',
  ], 'Новая @дома', { today: '2026-09-07' });
  assert.equal(existingMarker.markerCreated, false);
  assert.equal(existingMarker.text, [
    '2026-09-07 Новая @дома',
    '',
    'SORTED (2026.09.01)',
    'Старая задача',
  ].join('\n'));

  const missingMarker = operations.insertTaskIntoInbox(['Старая первая', 'Старая вторая'], 'Новая', { today: '2026-09-07' });
  assert.equal(missingMarker.markerCreated, true);
  assert.equal(missingMarker.text, [
    '2026-09-07 Новая',
    '',
    'SORTED (2026.09.07)',
    'Старая первая',
    '',
    'Старая вторая',
  ].join('\n'));

  const captured = operations.insertTasksIntoInbox([
    'Старая',
    'INBOX SORTED',
    'Отсортирована',
    'SORTED (2026.09.01)',
    'x 2026-09-06 Выполнена',
    'PARTIALLY SORTED (2026.09.01)',
    'Старая',
    'IGNORED TASKS (2026.09.01)',
    'Игнорируемая',
  ], ['Первая @дом', 'Вторая #важно', 'Первая @дом'], { today: '2026-09-07' });
  assert.deepEqual(Array.from(captured.tasks), [
    '2026-09-07 Первая @дом',
    '2026-09-07 Вторая #важно',
    '2026-09-07 Первая @дом',
  ]);
  assert.equal(captured.markerCreated, false);
  assert.equal(captured.text, [
    ...captured.tasks.flatMap(task => [task, '']),
    'Старая', '',
    'INBOX SORTED', 'Отсортирована', '',
    'SORTED (2026.09.01)', 'x 2026-09-06 Выполнена', '',
    'PARTIALLY SORTED (2026.09.01)', 'Старая', '',
    'IGNORED TASKS (2026.09.01)', 'Игнорируемая',
  ].join('\n'));
  assert.throws(() => operations.insertTasksIntoInbox(['Старая'], ['Новая', 'SORTED (2026.09.01)']), /marker/);
  const allTagged = operations.insertTasksIntoInbox(['Старая'], ['Первая #один', 'Вторая #два'], {
    today: '2026-09-07', hashtags: ['один', 'два'], dueDate: '2026-09-15',
  });
  assert.deepEqual(Array.from(allTagged.tasks), [
    '2026-09-07 Первая #один #два due:2026-09-15',
    '2026-09-07 Вторая #два #один due:2026-09-15',
  ]);

  const dated = operations.assignMissingCreationDates([
    'Без даты @дома',
    '2026-09-01 Уже с датой #важно',
    'SORTED (2026.09.01)',
    'x 2026-09-06 Выполненная без даты',
  ], '2026-09-07');
  assert.equal(dated.changedCount, 2);
  assert.deepEqual(Array.from(dated.lines), [
    '2026-09-07 Без даты @дома',
    '2026-09-01 Уже с датой #важно',
    'SORTED (2026.09.01)',
    'x 2026-09-06 2026-09-07 Выполненная без даты',
  ]);
  assert.equal(dated.text, [
    '2026-09-07 Без даты @дома',
    '',
    '2026-09-01 Уже с датой #важно',
    '',
    'SORTED (2026.09.01)',
    'x 2026-09-06 2026-09-07 Выполненная без даты',
  ].join('\n'));
  assert.throws(
    () => operations.assignMissingCreationDates(['Без даты'], '07.09.2026'),
    /YYYY-MM-DD/
  );

  assert.equal(
    operations.setTaskCompletion('(B) 2026-09-01 Позвонить @телефон', true, { today: '2026-09-11' }),
    'x 2026-09-11 (B) 2026-09-01 Позвонить @телефон',
  );
  assert.equal(
    operations.setTaskCompletion('x 2026-09-09 (B) 2026-09-01 Позвонить @телефон', true, { today: '2026-09-11' }),
    'x 2026-09-09 (B) 2026-09-01 Позвонить @телефон',
  );
  assert.equal(
    operations.setTaskCompletion('x 2026-09-09 (B) 2026-09-01 Позвонить @телефон', false),
    '(B) 2026-09-01 Позвонить @телефон',
  );
  const legacyCompleted = 'X 2026-09-09 (B) 2026-09-01 Позвонить @телефон #tag due:2026-11-12';
  const canonicalCompleted = legacyCompleted.replace(/^X/, 'x');
  assert.equal(operations.setTaskCompletion(legacyCompleted, true, { today: '2026-10-06' }), canonicalCompleted);
  assert.equal(operations.setTaskCompletion(canonicalCompleted, true), canonicalCompleted);
  assert.equal(operations.setTaskCompletion(legacyCompleted, false), legacyCompleted.slice(13));
  assert.equal(operations.setTaskCompletion('X Без даты @дом', false), 'Без даты @дом');
  assert.equal(operations.setTaskCompletion('Обычная x и X внутри текста', false), 'Обычная x и X внутри текста');
  for (const prefix of ['x', 'X']) {
    assert.throws(() => operations.setTaskCompletion(`${prefix} 2026-09-09`, false), /no text/);
  }
  assert.equal(
    operations.setTaskDueDate('(B) 2026-09-01 Позвонить @телефон', '2026-10-12'),
    '(B) 2026-09-01 Позвонить @телефон due:2026-10-12',
  );
  assert.equal(
    operations.setTaskDueDate('(B) 2026-09-01 Позвонить due:2026-10-12 #важно', '2026-11-02'),
    '(B) 2026-09-01 Позвонить #важно due:2026-11-02',
  );
  assert.equal(
    operations.setTaskDueDate('(B) 2026-09-01 Позвонить due:2026-10-12', ''),
    '(B) 2026-09-01 Позвонить',
  );
  assert.throws(() => operations.setTaskDueDate('Позвонить', '2026-02-30'), /valid YYYY-MM-DD/);

  const weight = new Map([['A', 1], ['B', 2], ['C', 3], ['D', 4], ['E', 5]]);
  const compare = (candidate, existing) => weight.get(candidate) - weight.get(existing);
  const placement = await operations.insertTaskByRank(['A', 'C', 'E'], 'D', compare);
  assert.equal(placement.index, 2);
  assert.deepEqual(Array.from(placement.tasks), ['A', 'C', 'D', 'E']);
  assert.ok(placement.comparisons <= 2);

  const ranked = await operations.rankTaskAtIndex([
    'D',
    'B',
    'SORTED (2026.09.01)',
    'A',
    'C',
    'E',
    'PARTIALLY SORTED (2026.09.01)',
    'B',
  ], 0, compare, { today: '2026-09-07' });
  assert.equal(ranked.sortedPosition, 2);
  assert.deepEqual(Array.from(ranked.lines), [
    'B',
    'SORTED (2026.09.01)',
    'A',
    'C',
    'D',
    'E',
    'PARTIALLY SORTED (2026.09.01)',
    'B',
  ]);

  const duplicate = await operations.rankTaskAtIndex([
    'B',
    'B',
    'SORTED (2026.09.01)',
    'A',
    'C',
  ], 1, compare);
  assert.deepEqual(Array.from(duplicate.lines), ['B', 'SORTED (2026.09.01)', 'A', 'B', 'C']);

  console.log('task list operations: passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
