const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { console, Intl };
context.globalThis = context;
vm.createContext(context);
for (const name of ['markers.js', 'task-format.js', 'task-version-comparison.js']) {
  vm.runInContext(fs.readFileSync('sorter 2025/' + name, 'utf8'), context);
}
const api = context.TaskVersionComparison;
const format = context.formatTaskList;

// Same shape as the reported conflict, with synthetic task text: six additions,
// three completions, four one-sided text replacements, one one-sided deletion.
const baseline = format([
  '2026-12-07 Аптека', 'INBOX SORTED', '2026-12-06 Деньги',
  '2026-12-06 PDF', '2026-12-06 Магазин', 'SORTED (2026.09.13)',
  '2026-11-29 Ответ', '2026-11-29 Конверт', 'Стабильная А',
  '2026-10-27 Роутер', 'Стабильная Б', '2026-09-05 Выписка',
  'Стабильная В', '2026-10-31 Письмо',
]);
const local = format(['2026-12-08 Личная новая', ...context.parseTaskDocument(baseline).entries.map(row => row.line)]);
const cloud = format([
  '2026-12-08 Облачная 1', '2026-12-08 Облачная 2',
  '2026-12-08 Облачная 3', '2026-12-08 Облачная 4',
  'x 2026-12-08 2026-12-07 Аптека', 'INBOX SORTED',
  'x 2026-12-08 2026-12-06 Деньги', '2026-12-06 Новая в отсортированном инбоксе',
  '2026-12-06 Магазин', 'SORTED (2026.09.13)',
  'x 2026-12-08 2026-11-29 Ответ', '2026-11-29 Конверт и поиск', 'Стабильная А',
  '2026-10-27 Роутер с новым шагом', 'Стабильная Б',
  '2026-09-05 Выписка @ноут', 'Стабильная В', '2026-10-31 Письмо #письмо',
]);
const plan = api.threeWayPlan(api.compare(local, cloud, baseline, ''));
assert(plan, 'the baseline supports automatic comparison');
assert.equal(plan.conflicts.length, 1, 'a previously shared task cannot silently disappear');
assert.equal(plan.conflicts[0].deletionChoice, true);
assert.equal(plan.conflicts[0].deletionKeep, 'both');
const merged = api.finalizeThreeWay(plan, { [plan.conflicts[0].id]: 'cloud' });
assert.deepEqual(JSON.parse(JSON.stringify(merged.summary)),
  { added: 6, removed: 1, completed: 3, reopened: 0, edited: 4, other: 0 });
assert.equal(merged.text, format(merged.text));
const parsed = context.parseTaskDocument(merged.text);
assert.equal(parsed.inboxUnsorted.length, 6);
assert.equal(parsed.inboxSorted.length, 3);
assert(parsed.inboxSorted.includes('2026-12-06 Новая в отсортированном инбоксе'));
assert(!merged.text.includes('2026-12-06 PDF'));
assert(merged.text.includes('x 2026-12-08 2026-12-07 Аптека'));
assert(merged.text.includes('2026-12-08 Личная новая'));
assert(!merged.text.includes('2026-11-29 Конверт\n'));
assert.match(api.renderThreeWay(plan), /Оставить в списке/);
assert.match(api.renderThreeWay(plan), /Убрать из списка/);
assert.doesNotMatch(api.renderThreeWay(plan), /Проверьте удаление/);
assert.match(api.renderThreeWay(plan), /<strong>6<\/strong> новых задач/);
assert.match(api.renderThreeWay(plan), /<strong>3<\/strong> сделано/);
assert.match(api.renderThreeWay(plan), /Остальные правки \(4\)/);
assert(!api.renderThreeWay(plan).includes('Полные версии'));
const kept = api.finalizeThreeWay(plan, { [plan.conflicts[0].id]: 'both' });
assert(kept.text.includes('2026-12-06 PDF'));
assert(kept.text.includes('2026-12-06 Новая в отсортированном инбоксе'));

const bothAdded = api.threeWayPlan(api.compare('Новая\nБаза', 'Новая\nБаза', 'База', ''));
assert.equal(api.finalizeThreeWay(bothAdded).text, 'Новая\n\nНовая\n\nБаза',
  'equal additions on different devices remain separate occurrences');

const disagreement = api.threeWayPlan(api.compare('Старое локально', 'Старое в облаке', 'Старое', ''));
assert.equal(disagreement.conflicts.length, 1);
assert.throws(() => api.finalizeThreeWay(disagreement), /Выберите, что оставить/);
assert.equal(api.finalizeThreeWay(disagreement, { 'conflict:0': 'local' }).text, 'Старое локально');
assert.equal(api.finalizeThreeWay(disagreement, { 'conflict:0': 'cloud' }).text, 'Старое в облаке');
assert.equal(api.finalizeThreeWay(disagreement, { 'conflict:0': 'both' }).text,
  'Старое локально\n\nСтарое в облаке');

const independentFields = api.threeWayPlan(api.compare('Задача @дом',
  'x 2026-12-08 Задача', 'Задача', ''));
assert.equal(independentFields.conflicts.length, 0);
assert.equal(api.finalizeThreeWay(independentFields).text, 'x 2026-12-08 Задача @дом');
assert.equal(api.finalizeThreeWay(independentFields).summary.completed, 1);
assert.equal(api.finalizeThreeWay(independentFields).summary.edited, 1);
const reopenedAndEdited = api.threeWayPlan(api.compare('Задача',
  'x 2026-12-07 Задача @дом', 'x 2026-12-07 Задача', ''));
assert.equal(api.finalizeThreeWay(reopenedAndEdited).text, 'Задача @дом');

const insertionBesideEdit = api.threeWayPlan(api.compare('Локальная\nИсходная\nСосед',
  'Исправленная\nСосед', 'Исходная\nСосед', ''));
assert.equal(insertionBesideEdit.conflicts.length, 1);
assert.equal(api.finalizeThreeWay(insertionBesideEdit,
  { [insertionBesideEdit.conflicts[0].id]: 'cloud' }).text,
  'Локальная\n\nИсправленная\n\nСосед');
const insertionBesideDeletion = api.threeWayPlan(api.compare('Локальная\nИсходная\nСосед',
  'Сосед', 'Исходная\nСосед', ''));
assert.equal(insertionBesideDeletion.conflicts.length, 1);
assert.equal(api.finalizeThreeWay(insertionBesideDeletion,
  { [insertionBesideDeletion.conflicts[0].id]: 'cloud' }).text, 'Локальная\n\nСосед');

// Different domains and punctuation ensure the presentation is independent of
// the demonstration data. Both edits should be visible inside one line.
const contextText = 'на стойке регистрации с комплектом документов, который прислали на прошлой неделе';
const before = `Забрать красную папку ${contextText} и позвонить менеджеру due:2026-12-10 #работа`;
const after = `Забрать синюю папку ${contextText} и написать менеджеру due:2026-12-17 #поездка`;
const textPlan = api.threeWayPlan(api.compare(before, after, before, ''));
const textHtml = api.renderThreeWay(textPlan);
const firstLine = textHtml.match(/<div class="conflict-task conflict-words">(.*?)<\/div>/s)[1];
assert.match(firstLine, /<del[^>]*>.*?красную<\/del>/);
assert.match(firstLine, /<ins[^>]*>.*?синюю<\/ins>/);
assert.match(firstLine, /<del[^>]*>.*?позвонить<\/del>/);
assert.match(firstLine, /<ins[^>]*>.*?написать<\/ins>/);
assert(!firstLine.includes(contextText), 'long unchanged text folds out of the way');
assert.match(textHtml, /Срок.*<del.*10 дек.*<ins.*17 дек/);
assert.match(textHtml, /Хештег.*<del.*#работа.*<ins.*#поездка/);
assert.equal(api.finalizeThreeWay(textPlan).text, after, 'formatting the differences does not change the result');
const withNearbyAddition = api.threeWayPlan(api.compare(before, 'Записаться к врачу\n' + after, before, ''));
const blockHtml = api.renderThreeWay(withNearbyAddition);
assert.match(blockHtml, /Задачи с похожим текстом/);
assert.match(blockHtml, /<del[^>]*>.*?красную<\/del>.*?<ins[^>]*>.*?синюю<\/ins>/);
assert.match(blockHtml, /Записаться к врачу/);

const longMiddle = Array.from({ length: 720 }, (_, index) => `пункт${index}`).join(' ');
const longBefore = `Проверить цену ${longMiddle} перенести отчёт`;
const longAfter = `Проверить вес ${longMiddle} отправить отчёт`;
const longPlan = api.threeWayPlan(api.compare(longBefore, longAfter, longBefore, ''));
const longHtml = api.renderThreeWay(longPlan).match(/<div class="conflict-task conflict-words">(.*?)<\/div>/s)[1];
assert.match(longHtml, /<del[^>]*>.*?цену<\/del>.*?<ins[^>]*>.*?вес<\/ins>/);
assert.match(longHtml, /<del[^>]*>.*?перенести<\/del>.*?<ins[^>]*>.*?отправить<\/ins>/);
assert(longHtml.length < 700, 'distant edits must fit without redisplaying the long common passage');

const punctuation = 'Обновить макет на диске завтра?';
const punctPlan = api.threeWayPlan(api.compare(punctuation,
  'Обновить макет на диске завтра!', punctuation, ''));
assert.match(api.renderThreeWay(punctPlan), /<del[^>]*>.*?\?<\/del>.*?<ins[^>]*>.*?!<\/ins>/);
const escaped = 'Вернуть текст в макет <script>';
const escapePlan = api.threeWayPlan(api.compare(escaped, 'Вернуть текст в макет <img>', escaped, ''));
assert.doesNotMatch(api.renderThreeWay(escapePlan), /<script>|<img>/);
const multi = api.threeWayPlan(api.compare('Старое\nСосед', 'Первый\nВторой\nСосед', 'Старое\nСосед', ''));
assert.match(api.renderThreeWay(multi), /Добавятся в список \(2\)/);
assert.match(api.render(api.compare('А\nБ', 'Б\nА', null, '')), /Разный порядок задач/);
const sameEdit = api.threeWayPlan(api.compare('Новый текст', 'Новый текст', 'Старый текст', ''));
assert.equal(api.finalizeThreeWay(sameEdit).text, 'Новый текст',
  'the same one-sided result on both devices is written once');

const duplicateBaseline = api.threeWayPlan(api.compare('Одна\nОдна',
  'x 2026-12-08 Одна\nОдна', 'Одна\nОдна', ''));
assert.equal(duplicateBaseline, null, 'identical old occurrences are not assigned an arbitrary identity');
const duplicateEdit = api.threeWayPlan(api.compare('Одна новая\nОдна',
  'Одна', 'Одна\nОдна', ''));
assert.equal(duplicateEdit, null, 'editing and removing old duplicates cannot silently choose an occurrence');

const moved = api.threeWayPlan(api.compare('А\nБ', 'Б\nА', 'А\nБ', ''));
assert.equal(moved, null, 'unresolved reorder falls back rather than duplicating a moved task');
assert.equal(api.threeWayPlan(api.compare('А', 'Б', null, '')), null);
console.log('PASS three-way task merge: additions, completions, edits, deletion, sections and ambiguity');
