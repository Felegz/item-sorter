const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const appSource = fs.readFileSync('sorter 2025/app.js', 'utf8');
const markersSource = fs.readFileSync('sorter 2025/markers.js', 'utf8');
const taskFormatSource = fs.readFileSync('sorter 2025/task-format.js', 'utf8');
const taskOperationsSource = fs.readFileSync('sorter 2025/task-list-operations.js', 'utf8');
const indexSource = fs.readFileSync('sorter 2025/index.html', 'utf8');

// Load only the restored declarations. Running app.js as a whole would attach
// browser listeners and mix this contract test with unrelated page behavior.
function extractFunction(name) {
  const pattern = new RegExp(`^(?:async\\s+)?function\\s+${name}\\s*\\(`, 'gm');
  const matches = Array.from(appSource.matchAll(pattern));
  assert.ok(matches.length, `Function ${name} must exist in app.js`);
  const start = matches[matches.length - 1].index;
  const openingBrace = appSource.indexOf('{', start);
  let depth = 0;

  for (let index = openingBrace; index < appSource.length; index += 1) {
    if (appSource[index] === '{') depth += 1;
    if (appSource[index] === '}') depth -= 1;
    if (depth === 0) return appSource.slice(start, index + 1);
  }

  throw new Error(`Could not find the end of ${name}`);
}

const restoredNames = [
  'mergeSort',
  'merge',
  'compareTasks',
  'parseArrays',
  'gallopRight',
  'gallopLeft',
  'mergeGalloping',
  'mergeArraysUI',
  'filterTasks',
  'insertUnsortedTasksUI',
  'filterTasksUI',
  'heapifyDown',
  'partialSortTasks',
  'parseAllSections',
  'promoteTailCandidates',
  'sortTasks',
];

const supportNames = [
  'saveDataToLocalStorage',
  'applyTaskListMutation',
];

function createRuntime() {
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
  };
  const context = vm.createContext({
    console: { log() {}, error: console.error },
    localStorage,
    SorterRuntime: {
      isDeveloperMode: false,
      storageKey: key => key,
      getItem: key => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
      getTasks: () => localStorage.getItem('tasks') || '',
      setTasks: value => localStorage.setItem('tasks', value),
      withMode: value => value,
    },
    SorterStreak: { today: () => '2026-09-10' },
    Event: class Event {
      constructor(type, options) {
        this.type = type;
        this.options = options;
      }
    },
  });
  vm.runInContext(markersSource, context, { filename: 'markers.js' });
  vm.runInContext(taskFormatSource, context, { filename: 'task-format.js' });
  vm.runInContext(fs.readFileSync('sorter 2025/task-dialog.js', 'utf8'), context, { filename: 'task-dialog.js' });
  vm.runInContext(taskOperationsSource, context, { filename: 'task-list-operations.js' });
  vm.runInContext([
    ...restoredNames.map(extractFunction),
    ...supportNames.map(extractFunction),
    `globalThis.__sorting = { ${restoredNames.join(', ')} };`,
    `globalThis.__support = { ${supportNames.join(', ')} };`,
    'globalThis.__markers = MARKERS;',
  ].join('\n\n'), context, { filename: 'restored-sorting-functions.js' });
  return { context, sorting: context.__sorting, support: context.__support, storage };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function installComparator(context, ranks, trace) {
  context.__testCompare = async (left, right) => {
    trace.push([left, right]);
    return ranks.get(left) < ranks.get(right) ? -1 : 1;
  };
  vm.runInContext('compareTasks = __testCompare;', context);
}

(async function run() {
  // The four original sorting commands must remain permanently visible rather
  // than being moved back into the collapsed secondary-tools panel.
  const primaryActions = indexSource.match(/<div class="primary-actions"[\s\S]*?<\/div>/)?.[0] || '';
  for (const id of ['insert-button', 'sort-button', 'filter-button', 'merge-button']) {
    assert.equal((indexSource.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1,
      `${id} must exist exactly once`);
    assert.match(primaryActions, new RegExp(`id="${id}"`), `${id} must stay in primary-actions`);
  }
  assert.match(primaryActions, /id="merge-button">Merge Arrays<\/button>/);

  const { context, sorting, support, storage } = createRuntime();

  // An ordinary save performs only the approved marker rename. It does not
  // rebuild or reorder the document, and it snapshots the exact old text.
  const migrationSnapshots = [];
  context.taskList = { value: 'task NEW ARRAY text\nNEW ARRAY\nranked batch' };
  context.userQuestion = { value: 'question' };
  context.saveSnapshot = reason => migrationSnapshots.push({
    reason,
    text: context.localStorage.getItem('tasks'),
  });
  support.saveDataToLocalStorage();
  assert.equal(context.taskList.value, 'task NEW ARRAY text\nINBOX SORTED\nranked batch');
  assert.equal(storage.get('tasks'), context.taskList.value);
  assert.deepEqual(plain(migrationSnapshots), [{
    reason: 'перед миграцией маркеров секций',
    text: 'task NEW ARRAY text\nNEW ARRAY\nranked batch',
  }]);

  // The audit's Apply button uses the same recoverable writer as sorting.
  // Check the real writer snapshots the prior text before replacing it.
  const beforeAuditApply = 'SORTED (2026.10.21)\nПервая\n\nВторая';
  const afterAuditApply = 'SORTED (2026.10.21)\nВторая\n\nПервая';
  let inputEvents = 0;
  context.taskList = { value: beforeAuditApply,
    dispatchEvent(event) { if (event.type === 'input') inputEvents++; },
  };
  context.SorterRuntime.setTasks(beforeAuditApply);
  assert.equal(support.applyTaskListMutation({ changed: true, text: afterAuditApply },
    'перед перестановкой SORTED после проверки порядка'), true);
  assert.deepEqual(plain(migrationSnapshots.at(-1)), {
    reason: 'перед перестановкой SORTED после проверки порядка',
    text: beforeAuditApply,
  });
  assert.equal(storage.get('tasks'), afterAuditApply);
  assert.equal(inputEvents, 1);

  // The restored comparison window returns the selected side and renders the
  // task strings through the shared safe renderer without changing decisions.
  let comparisonHtml = '';
  context.counter = 0;
  context.userQuestion = { value: 'Что важнее?' };
  context.Swal = {
    fire(options) {
      comparisonHtml = options.html;
      options.didOpen();
    },
    getHtmlContainer() {
      return {
        querySelector(selector) {
          return {
            addEventListener(_event, handler) {
              if (selector === '#swal-btn1') handler();
            },
          };
        },
      };
    },
    close() {},
  };
  assert.equal(await sorting.compareTasks('Первая задача', 'Вторая задача'), -1);
  assert.match(comparisonHtml, /Первая задача/);
  assert.match(comparisonHtml, /Вторая задача/);

  const parsedSort = sorting.parseAllSections([
    'B new',
    'x 2026-09-01 completed inbox',
    'SORTED (2026.09.01)',
    'C old',
    'x 2026-09-01 completed sorted',
    'PARTIALLY SORTED (2026.09.01)',
    'E partial',
    'IGNORED TASKS (2026.09.01)',
    'I ignored',
  ].join('\n'));
  assert.deepEqual(plain(parsedSort), {
    newTasks: ['B new'],
    sortedTasks: ['C old'],
    partiallySorted: ['E partial'],
    tail: ['IGNORED TASKS (2026.09.01)', 'I ignored'],
  });

  const parsedMerge = sorting.parseArrays([
    'A old',
    'NEW ARRAY',
    'B batch',
    'НЕУПОРЯДОЧЕННЫЕ ЗАДАЧИ',
    'C tail',
  ].join('\n'));
  assert.deepEqual(plain(parsedMerge), {
    first: ['A old'],
    second: ['B batch'],
    tail: ['НЕУПОРЯДОЧЕННЫЕ ЗАДАЧИ', 'C tail'],
  });

  const ranks = new Map([
    ['A new', 1], ['B new', 2], ['C old', 3], ['D old', 4],
    ['E partial', 5], ['A', 1], ['B', 2], ['C', 3], ['D', 4],
    ['E', 5], ['F', 6], ['G', 7],
  ]);
  let trace = [];
  installComparator(context, ranks, trace);

  assert.deepEqual(
    plain(await sorting.mergeSort(['B new', 'A new'])),
    ['A new', 'B new'],
  );
  assert.deepEqual(trace, [['B new', 'A new']]);

  trace = [];
  installComparator(context, ranks, trace);
  const stoppedTail = await sorting.promoteTailCandidates(
    ['A', 'C'],
    ['D', 'B'],
  );
  assert.deepEqual(plain(stoppedTail), {
    sortedTasks: ['A', 'C'],
    partiallySorted: ['D', 'B'],
    promoted: 0,
  });
  assert.deepEqual(trace, [['D', 'C']]);

  trace = [];
  installComparator(context, ranks, trace);
  const partial = await sorting.partialSortTasks(['E', 'A', 'D', 'B', 'C'], 2);
  assert.deepEqual(plain(partial.sorted), ['A', 'B']);
  assert.deepEqual(plain(partial.remaining).sort(), ['C', 'D', 'E']);

  // Sort Tasks consumes only active inboxUnsorted tasks. It keeps completed
  // inbox rows in place and stores the ranked batch in INBOX SORTED so the old
  // SORTED list cannot change before the explicit Merge Arrays command.
  trace = [];
  installComparator(context, ranks, trace);
  context.taskList = { value: [
    'B new',
    'A new',
    'A new',
    'x 2026-09-09 completed inbox',
    'SORTED (2026.09.01)',
    'C old',
    'D old',
    'PARTIALLY SORTED (2026.09.01)',
    'E partial',
    'IGNORED TASKS (2026.09.01)',
    'I ignored',
  ].join('\n') };
  context.saveDataToLocalStorage = () => {};
  context.getDateParts = () => ({ year: '2026', month: '09', day: '10' });
  let priorityAssignments = 0;
  context.assignPrioritiesAfterSort = () => { priorityAssignments += 1; };
  context.Swal = {
    fire: async () => ({ isConfirmed: false }),
  };
  await sorting.sortTasks();
  assert.equal(context.taskList.value, [
    'x 2026-09-09 completed inbox',
    '',
    'INBOX SORTED',
    'A new',
    '',
    'A new',
    '',
    'B new',
    '',
    'SORTED (2026.09.01)',
    'C old',
    '',
    'D old',
    '',
    'PARTIALLY SORTED (2026.09.01)',
    'E partial',
    '',
    'IGNORED TASKS (2026.09.01)',
    'I ignored',
  ].join('\n'));
  assert.deepEqual(trace, [
    ['A new', 'A new'],
    ['B new', 'A new'],
    ['B new', 'A new'],
  ]);
  assert.equal(context.taskList.value.match(/^A new$/gm)?.length, 2,
    'Sort Tasks must preserve duplicate task occurrences');
  assert.equal(priorityAssignments, 0,
    'Sort Tasks must not renumber the existing SORTED block');
  assert.equal(
    context.taskList.value.split('\n').filter((line, index, lines) =>
      line && index > 0 && lines[index - 1] &&
      !context.__markers.isAnyMarker(line) && !context.__markers.isAnyMarker(lines[index - 1])
    ).length,
    0,
    'Sort Tasks must leave one empty line between neighboring task rows',
  );

  // A second independent batch cannot be concatenated onto an already ranked
  // inboxSorted block. Stop before comparisons and preserve the document.
  trace = [];
  installComparator(context, ranks, trace);
  const pendingMerge = [
    'B new',
    'SORTED (2026.09.01)',
    'C old',
    'INBOX SORTED',
    'A new',
  ].join('\n');
  let pendingMergeMessage = null;
  let blockedSortSaves = 0;
  context.taskList = { value: pendingMerge };
  context.saveDataToLocalStorage = () => { blockedSortSaves += 1; };
  context.Swal = {
    fire: async options => { pendingMergeMessage = options; return {}; },
  };
  await sorting.sortTasks();
  assert.equal(context.taskList.value, pendingMerge);
  assert.deepEqual(trace, []);
  assert.equal(blockedSortSaves, 0);
  assert.equal(pendingMergeMessage.title, 'INBOX SORTED уже заполнен');

  // Canonical serialization supports one ignored block. Multiple blocks must
  // stop before any save or comparison instead of being silently merged.
  trace = [];
  installComparator(context, ranks, trace);
  const multipleIgnoredBlocks = [
    'B new',
    'SORTED (2026.09.01)',
    'C old',
    'IGNORED TASKS (2026.09.01)',
    'I ignored',
    'IGNORED TASKS (2026.09.02)',
    'J ignored',
  ].join('\n');
  let ignoredBlockMessage = null;
  blockedSortSaves = 0;
  context.taskList = { value: multipleIgnoredBlocks };
  context.saveDataToLocalStorage = () => { blockedSortSaves += 1; };
  context.Swal = {
    fire: async options => { ignoredBlockMessage = options; return {}; },
  };
  await sorting.sortTasks();
  assert.equal(context.taskList.value, multipleIgnoredBlocks);
  assert.deepEqual(trace, []);
  assert.equal(blockedSortSaves, 0);
  assert.equal(ignoredBlockMessage.title, 'Несколько блоков IGNORED TASKS');

  // For a large inbox, keep the restored partial-sort algorithm as a separate
  // unit and characterize only this function's routing of its two outputs.
  const largePool = Array.from({ length: 61 }, (_value, index) => `Large ${index + 1}`);
  let partialSortCall = null;
  context.__partialSortStub = async (tasks, count) => {
    partialSortCall = { tasks: [...tasks], count };
    return { sorted: tasks.slice(0, count), remaining: tasks.slice(count) };
  };
  vm.runInContext('partialSortTasks = __partialSortStub;', context);
  context.taskList = { value: [
    ...largePool,
    'SORTED (2026.09.01)',
    'C old',
    'PARTIALLY SORTED (2026.09.01)',
    'E partial',
    'IGNORED TASKS (2026.09.01)',
    'I ignored',
  ].join('\n') };
  context.saveDataToLocalStorage = () => {};
  context.Swal = { fire: async () => ({}) };
  await sorting.sortTasks();
  const largeResult = plain(vm.runInContext('parseTaskDocument(taskList.value)', context));
  assert.equal(partialSortCall.count, 13);
  assert.deepEqual(partialSortCall.tasks, largePool);
  assert.deepEqual(largeResult.inboxUnsorted, []);
  assert.deepEqual(largeResult.inboxSorted, largePool.slice(0, 13));
  assert.deepEqual(largeResult.sorted, ['C old']);
  assert.deepEqual(largeResult.partiallySorted, [...largePool.slice(13), 'E partial']);
  assert.deepEqual(largeResult.ignored, ['I ignored']);
  vm.runInContext('partialSortTasks = __sorting.partialSortTasks;', context);

  // Merge Arrays combines only sorted + inboxSorted in the five-list model.
  // It removes the consumed marker and preserves all three untouched lists.
  trace = [];
  installComparator(context, ranks, trace);
  context.taskList = { value: [
    'U inbox',
    'x 2026-09-01 completed inbox',
    'INBOX SORTED',
    'B',
    'D',
    'SORTED (2026.09.01)',
    'A',
    'C',
    'PARTIALLY SORTED (2026.09.02)',
    'G',
    'x 2026-09-02 completed partial',
    'IGNORED TASKS (2026.09.03)',
    'I ignored',
  ].join('\n'), dispatchEvent() {} };
  await sorting.mergeArraysUI();
  assert.equal(context.taskList.value, [
    'U inbox',
    '',
    'x 2026-09-01 completed inbox',
    '',
    'SORTED (2026.09.01)',
    'A',
    '',
    'B',
    '',
    'C',
    '',
    'D',
    '',
    'PARTIALLY SORTED (2026.09.02)',
    'G',
    '',
    'x 2026-09-02 completed partial',
    '',
    'IGNORED TASKS (2026.09.03)',
    'I ignored',
  ].join('\n'));
  assert.deepEqual(trace, [['A', 'B'], ['C', 'B'], ['C', 'D']]);
  assert.doesNotMatch(context.taskList.value, /(?:^|\n)(?:NEW ARRAY|INBOX SORTED)(?:\n|$)/);

  // Completed occurrences stay in SORTED after merging, but never consume a vote.
  trace = [];
  installComparator(context, ranks, trace);
  context.taskList.value = [
    'INBOX SORTED', 'B', 'x 2026-09-01 completed batch', 'D',
    'SORTED (2026.09.01)', 'A', 'x 2026-09-02 completed main',
    'C', 'x 2026-09-02 completed main',
  ].join('\n');
  await sorting.mergeArraysUI();
  assert.deepEqual(trace, [['A', 'B'], ['C', 'B'], ['C', 'D']]);
  assert.deepEqual(context.taskList.value.split('\n').filter(Boolean), [
    'SORTED (2026.09.01)', 'A', 'B', 'C', 'D',
    'x 2026-09-02 completed main', 'x 2026-09-02 completed main',
    'x 2026-09-01 completed batch',
  ]);

  trace = [];
  context.taskList.value = [
    'INBOX SORTED', 'x 2026-09-01 completed batch',
    'SORTED (2026.09.01)', 'A', 'x 2026-09-02 completed main',
  ].join('\n');
  await sorting.mergeArraysUI();
  assert.deepEqual(trace, [], 'An all-completed incoming batch needs no comparisons');
  assert.deepEqual(context.taskList.value.split('\n').filter(Boolean), [
    'SORTED (2026.09.01)', 'A',
    'x 2026-09-02 completed main', 'x 2026-09-01 completed batch',
  ]);

  trace = [];
  installComparator(context, ranks, trace);
  const withoutIncomingBatch = context.taskList.value;
  let emptyMergeMessage = null;
  context.Swal = {
    fire: async options => { emptyMergeMessage = options; return {}; },
  };
  await sorting.mergeArraysUI();
  assert.equal(context.taskList.value, withoutIncomingBatch);
  assert.deepEqual(trace, []);
  assert.equal(emptyMergeMessage.title, 'Нечего объединять');

  // A saved legacy document is migrated before the same five-list merge.
  trace = [];
  installComparator(context, ranks, trace);
  context.saveDataToLocalStorage = support.saveDataToLocalStorage;
  context.taskList = { value: [
    'SORTED (2026.09.01)',
    'A',
    'C',
    'NEW ARRAY',
    'B',
    'D',
  ].join('\n'), dispatchEvent() {} };
  await sorting.mergeArraysUI();
  assert.equal(context.taskList.value, [
    'SORTED (2026.09.01)',
    'A',
    '',
    'B',
    '',
    'C',
    '',
    'D',
  ].join('\n'));
  assert.deepEqual(trace, [['A', 'B'], ['C', 'B'], ['C', 'D']]);
  assert.doesNotMatch(context.taskList.value, /(?:^|\n)(?:NEW ARRAY|INBOX SORTED)(?:\n|$)/);

  // The restored batch insertion treats every non-marker line above the
  // ignored section as one ranked array and moves its markers to the top.
  trace = [];
  installComparator(context, ranks, trace);
  context.taskList.value = [
    'A',
    'SORTED (2026.09.01)',
    'C',
    'E',
    'PARTIALLY SORTED (2026.09.01)',
    'G',
    'IGNORED TASKS (2026.09.01)',
    'ignored',
  ].join('\n');
  await sorting.insertUnsortedTasksUI(['B', 'F']);
  assert.equal(context.taskList.value, [
    'SORTED (2026.09.01)',
    '',
    'PARTIALLY SORTED (2026.09.01)',
    'A',
    '',
    'B',
    '',
    'C',
    '',
    'E',
    '',
    'F',
    '',
    'G',
    '',
    'IGNORED TASKS (2026.09.01)',
    'ignored',
  ].join('\n'));
  assert.deepEqual(trace, [
    ['B', 'E'], ['B', 'C'], ['B', 'A'],
    ['F', 'C'], ['F', 'G'], ['F', 'E'],
  ]);

  // Existing and incoming completed lines bypass binary search without loss.
  trace = [];
  installComparator(context, ranks, trace);
  context.taskList.value = [
    'SORTED (2026.09.01)', 'A', 'x 2026-09-01 completed old', 'C', 'E',
    'x 2026-09-01 completed old', 'IGNORED TASKS (2026.09.01)', 'ignored',
  ].join('\n');
  await sorting.insertUnsortedTasksUI(['B', 'x 2026-09-02 completed new', 'D']);
  assert.deepEqual(trace, [['B', 'C'], ['B', 'A'], ['D', 'C'], ['D', 'E']]);
  assert.deepEqual(context.taskList.value.split('\n').filter(Boolean), [
    'SORTED (2026.09.01)', 'A', 'x 2026-09-01 completed old',
    'B', 'C', 'D', 'E', 'x 2026-09-01 completed old',
    'x 2026-09-02 completed new', 'IGNORED TASKS (2026.09.01)', 'ignored',
  ]);

  // Filter Tasks preserves section membership, duplicate occurrences and
  // already completed tasks. New ignored tasks are prepended; only an explicit
  // delete decision removes an occurrence.
  context.taskList.value = [
    'Inbox keep',
    'SORTED (2026.09.01)',
    '(A) Keep',
    '(B) Ignore',
    '(C) Done',
    '(D) Delete',
    '(E) Duplicate',
    '(E) Duplicate',
    'x 2026-09-01 Existing completed',
    'PARTIALLY SORTED (2026.09.02)',
    '(F) Partial keep',
    'ИГНОРИРУЕМЫЕ ЗАДАЧИ 2026.09.03',
    '(G) Existing ignored',
  ].join('\n');
  const filterActions = [
    'include', 'include', 'ignore', 'done', 'delete', 'include', 'ignore', 'include',
  ];
  const filteredTasks = [];
  context.chooseWindow = async task => {
    filteredTasks.push(task);
    return { action: filterActions.shift(), text: task };
  };
  await sorting.filterTasksUI();
  assert.deepEqual(filteredTasks, [
    'Inbox keep', '(A) Keep', '(B) Ignore', '(C) Done', '(D) Delete',
    '(E) Duplicate', '(E) Duplicate', '(F) Partial keep',
  ]);
  assert.equal(context.taskList.value, [
    'Inbox keep',
    '',
    'SORTED (2026.09.01)',
    '(A) Keep',
    '',
    'x 2026-09-10 (C) Done',
    '',
    '(E) Duplicate',
    '',
    'x 2026-09-01 Existing completed',
    '',
    'PARTIALLY SORTED (2026.09.02)',
    '(F) Partial keep',
    '',
    'IGNORED TASKS (2026.09.03)',
    '(B) Ignore',
    '',
    '(E) Duplicate',
    '',
    '(G) Existing ignored',
  ].join('\n'));

  const unsupportedDocument = [
    'A',
    'IGNORED TASKS (2026.09.01)',
    'B',
    'ИГНОРИРУЕМЫЕ ЗАДАЧИ 2026.09.02',
    'C',
  ].join('\n');
  context.taskList.value = unsupportedDocument;
  context.Swal = { fire: async () => ({ isConfirmed: true }) };
  await sorting.filterTasksUI();
  assert.equal(context.taskList.value, unsupportedDocument);

  console.log('restored sorting characterization: passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
