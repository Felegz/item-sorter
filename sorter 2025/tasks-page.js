const PRI_CHIP_CLS = { A:'pri-a', B:'pri-b', C:'pri-c' };
    const PRI_TAG_CLS  = { A:'t-pri-A', B:'t-pri-B', C:'t-pri-C' };
    const priOrd = p => p ? (p.charCodeAt(0) - 64) : 27; // A=1..Z=26, none=27

    let items = [];
    let tab = 'active', priF = null, projF = null, hashtagF = null;
    const ctxF = new Set();
    const autoMode = SorterAutoContext.isAutoUrl(window.location);
    let contextOperator = SorterAutoContext.getContextOperator(localStorage, autoMode ? 'and' : 'or');
    let autoContextState = null;
    let autoSearchEdited = false;
    let autoSearchQuery = '';
    let sortMode = 'order', searchQ = '';
    // Display-only preferences. The saved task document keeps its own section order.
    const sortDirections = { proj: 'asc', pri: 'asc', due: 'asc', date: 'desc', text: 'asc' };
    let showIgnored = false, showFuture = false, rightClickedIdx = -1;
    const collapsedSections = new Set(); // хранит _raw маркеров свёрнутых секций
    let editingIdx = -1;          // индекс задачи в режиме редактирования (-1 = нет)
    let editingTempValue = null;  // временный текст редактируемой задачи
    let oldTaskMonths = TaskAge.getMonths();

    // Reuse the shared date label and the existing GTD action; no task data is changed.
    function renderTaskCreation(task, idx, isOld, reviewDue = TaskGtd.needsReview(task._raw ?? task.raw, { isOld, months: oldTaskMonths })) {
      const date = TaskFormat.parseIsoDateLocal(task.creationDate)
        ? TaskFormat.renderTaskMetaHtml(task, { includeMeta: ['created'] }) : '';
      // A stale review may need a shortcut even before the task is old, or when
      // its creation date is unknown. Never invent a creation date for display.
      const review = reviewDue
        ? `<button type="button" class="task-review-btn" onclick="openProcess(${idx})" aria-label="Разобрать старую задачу" title="Разобрать старую задачу">${SorterIcons.render('sparkles')}</button>`
        : '';
      if (!date && !review) return '';
      return `<div class="task-creation">${date}${review}</div>`;
    }

    function toggleSection(raw) {
      if (collapsedSections.has(raw)) collapsedSections.delete(raw);
      else collapsedSections.add(raw);
      render();
    }

    // --- Boolean search ---

    function tokenizeSearch(q) {
      const tokens = [];
      const re = /"([^"]+)"|(\|\||&&|[()])|([^\s()]+)/gu;
      let m;
      while ((m = re.exec(q)) !== null) {
        if (m[1] !== undefined) {
          tokens.push({ type: 'term', val: m[1].toLocaleLowerCase('ru'), negated: false });
          continue;
        }
        const value = m[2] || m[3];
        const upper = value.toLocaleUpperCase('ru');
        if (upper === 'OR' || upper === 'ИЛИ' || value === '||') tokens.push({ type: 'OR' });
        else if (upper === 'AND' || upper === 'И' || value === '&&') tokens.push({ type: 'AND' });
        else if (value === '(' || value === ')') tokens.push({ type: value });
        else tokens.push({ type: 'term', val: value.replace(/^-/, '').toLocaleLowerCase('ru'), negated: value.startsWith('-') });
      }
      return tokens;
    }

    function searchMatches(task, q) {
      if (!q.trim()) return true;
      const tokens = tokenizeSearch(q);
      const text = (task._raw || '').toLocaleLowerCase('ru');
      const contexts = new Set((task.contexts || []).map(context => String(context).toLocaleLowerCase('ru')));
      let index = 0;
      const termMatches = token => {
        // @context checks parsed task contexts, so @дом does not match @дома or prose.
        const found = token.val.startsWith('@')
          ? contexts.has(token.val.slice(1)) : text.includes(token.val);
        return token.negated ? !found : found;
      };
      function parseAtom() {
        const token = tokens[index++];
        if (token?.type !== '(') return token?.type === 'term' && termMatches(token);
        const result = parseOr();
        if (tokens[index]?.type === ')') index++;
        return result;
      }
      function parseAnd() {
        let result = true;
        let found = false;
        while (index < tokens.length && tokens[index].type !== 'OR' && tokens[index].type !== ')') {
          if (tokens[index].type === 'AND') { index++; continue; }
          const value = parseAtom();
          result = result && value;
          found = true;
        }
        return found && result;
      }
      function parseOr() {
        let result = parseAnd();
        while (tokens[index]?.type === 'OR') {
          index++;
          const value = parseAnd();
          result = result || value;
        }
        return result;
      }
      return parseOr();
    }

    function queryTerms(q) {
      if (!q.trim()) return [];
      return tokenizeSearch(q).filter(token => token.type === 'term' && !token.negated && !token.val.startsWith('@'))
        .map(token => token.val);
    }

    // --- Parsing ---

    function parseLine(line) {
      const parsed = TaskFormat.parseTaskLine(line);
      const item = {
        ...parsed,
        complete: parsed.completed,
        date: TaskFormat.parseIsoDateLocal(parsed.creationDate),
        dateString: () => parsed.creationDate,
        _due: parsed.dueDate,
        _threshold: parsed.thresholdDate,
        _hashtags: parsed.hashtags,
        _goal: parsed.goal,
        _difficulty: parsed.difficulty,
        _advice: parsed.advice,
        _raw: line,
      };
      item._ignored = false;
      return item;
    }

    function loadItems() {
      const raw = SorterRuntime.getTasks().split('\n');
      items = [];
      let inIgnored = false;
      for (const line of raw) {
        if (!line.trim()) continue;
        const trimmed = line.trim();
        // Маркеры секций — рендерятся как заголовки, не как задачи
        const listName = MARKERS.getListName(trimmed);
        if (listName) {
          inIgnored = listName === 'ignored';
          items.push({
            _sectionHeader: true,
            _listName: listName,
            _raw: line,
            _label: trimmed.replace(/^#+\s*/, ''),
            _ignored: inIgnored,
            complete: false,
            priority: null,
            contexts: null,
            projects: null,
          });
          continue;
        }
        const item = parseLine(line);
        item._ignored = inIgnored;
        items.push(item);
      }
      render();
    }

    function saveItems() {
      const text = formatTaskList(items.map(t => t._raw));
      const previous = SorterRuntime.getTasks();
      SorterRuntime.setTasks(text);
      if (previous !== text && typeof dbxRecordLocalTasksChange === 'function') dbxRecordLocalTasksChange();
      if (typeof scheduleAutosave === 'function') scheduleAutosave();
      SorterStreak.render();
    }

    // --- Quick add ---

    function replaceTaskDocument(text) {
      const previous = SorterRuntime.getTasks();
      SorterRuntime.setTasks(text);
      if (previous !== text && typeof dbxRecordLocalTasksChange === 'function') dbxRecordLocalTasksChange();
      if (typeof scheduleAutosave === 'function') scheduleAutosave();
      loadItems();
    }

    function addTasks(lines, options = {}) {
      const result = TaskListOperations.insertTasksIntoInbox(
        items.map(item => item._raw),
        lines,
        options,
      );
      replaceTaskDocument(result.text);
      return result;
    }

    // --- Filter & sort ---

    function getFiltered() {
      // The visible manual query narrows AUTO; it never replaces its device/place rule.
      const activeQuery = autoMode && autoSearchEdited && autoSearchQuery
        ? (searchQ.trim() ? `(${autoSearchQuery}) И (${searchQ})` : autoSearchQuery)
        : searchQ;
      if (sortMode === 'order') {
        // Естественный порядок: заголовки секций всегда включаем, задачи — фильтруем
        return items.filter(t => {
          if (t._sectionHeader) return true;
          if (t._ignored && !showIgnored) return false;
          if (tab === 'active' && t.complete) return false;
          if (tab === 'done'   && !t.complete) return false;
          if (tab === 'active' && !showFuture && t._threshold && t._threshold > TaskListOperations.localIsoDate()) return false;
          if (priF  && t.priority !== priF) return false;
          // /auto uses its visible search expression; chips must not filter it a second time.
          if (!autoMode && !SorterAutoContext.matchesSelectedContexts(t.contexts, ctxF, contextOperator)) return false;
          if (projF && !(t.projects && t.projects.includes(projF))) return false;
          if (hashtagF && !(t._hashtags && t._hashtags.includes(hashtagF))) return false;
          if (activeQuery && !searchMatches(t, activeQuery)) return false;
          return true;
        });
      }
      let list = items.filter(t => !t._sectionHeader && (!t._ignored || showIgnored));
      if (tab === 'active') list = list.filter(t => !t.complete);
      if (tab === 'done')   list = list.filter(t =>  t.complete);
      if (tab === 'active' && !showFuture) {
        const today = TaskListOperations.localIsoDate();
        list = list.filter(t => !t._threshold || t._threshold <= today);
      }
      if (priF)  list = list.filter(t => t.priority === priF);
      if (!autoMode && ctxF.size) list = list.filter(t =>
        SorterAutoContext.matchesSelectedContexts(t.contexts, ctxF, contextOperator)
      );
      if (projF) list = list.filter(t => t.projects && t.projects.includes(projF));
      if (hashtagF) list = list.filter(t => t._hashtags && t._hashtags.includes(hashtagF));
      if (activeQuery) list = list.filter(t => searchMatches(t, activeQuery));
      return list;
    }

    function getSorted(list) {
      if (sortMode === 'order') return list; // сохраняем естественный порядок
      const direction = sortDirections[sortMode] === 'desc' ? -1 : 1;

      if (sortMode === 'proj') {
        // Группируем по +проект с синтетическими заголовками секций
        const groups = {};
        const noProj = [];
        for (const t of list) {
          if (t._sectionHeader) continue;
          if (t.projects && t.projects.length) {
            for (const p of t.projects) {
              if (!groups[p]) groups[p] = [];
              if (!groups[p].includes(t)) groups[p].push(t);
            }
          } else {
            noProj.push(t);
          }
        }
        const result = [];
        const projectNames = Object.keys(groups).sort();
        if (direction === -1) projectNames.reverse();
        for (const proj of projectNames) {
          result.push({ _sectionHeader: true, _synthetic: true, _raw: '\x00proj:' + proj,
            _label: '+' + proj, _ignored: false, complete: false, priority: null, contexts: null, projects: null });
          result.push(...groups[proj]);
        }
        if (noProj.length) {
          result.push({ _sectionHeader: true, _synthetic: true, _raw: '\x00proj:none',
            _label: 'Без проекта', _ignored: false, complete: false, priority: null, contexts: null, projects: null });
          result.push(...noProj);
        }
        return result;
      }

      return list.slice().sort((a, b) => {
        // Missing metadata stays last in both directions; tied tasks keep their
        // original order instead of jumping when the view direction changes.
        if (sortMode === 'pri') {
          if (!a.priority || !b.priority) return Number(!a.priority) - Number(!b.priority);
          return direction * (priOrd(a.priority) - priOrd(b.priority));
        }
        if (sortMode === 'due') {
          if (!a._due || !b._due) return Number(!a._due) - Number(!b._due);
          return direction * (a._due < b._due ? -1 : a._due > b._due ? 1 : 0);
        }
        if (sortMode === 'date') {
          if (!a.date || !b.date) return Number(!a.date) - Number(!b.date);
          return direction * (a.date.getTime() - b.date.getTime());
        }
        if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
        return direction * a.text.localeCompare(b.text, 'ru');
      });
    }

    // --- Text helpers ---

    const esc   = TaskFormat.escapeHtml;
    const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

    // --- Render ---

    function render() {
      // Сохраняем текст редактируемой задачи до перерисовки
      if (editingIdx >= 0) {
        const inp = document.getElementById('edit-inp-' + editingIdx);
        if (inp) editingTempValue = inp.value;
      }
      const terms = queryTerms(searchQ);
      const show  = getSorted(getFiltered());
      document.getElementById('count').textContent = show.filter(t => !t._sectionHeader && !t._ignored).length;
      const filterCount = document.getElementById('active-filter-count');
      if (filterCount) {
        const selectedCount = Number(Boolean(priF)) + ctxF.size
          + Number(Boolean(projF)) + Number(Boolean(hashtagF));
        filterCount.hidden = selectedCount === 0;
        filterCount.textContent = selectedCount;
        const mobileCount = document.getElementById('mobile-filter-count');
        if (mobileCount) {
          mobileCount.hidden = selectedCount === 0;
          mobileCount.textContent = selectedCount;
        }
      }

      // Ignored toggle button
      const ignoredCount = items.filter(t => t._ignored).length;
      const toggleBtn = document.getElementById('ignored-toggle');
      toggleBtn.style.display = ignoredCount ? '' : 'none';
      toggleBtn.textContent = showIgnored
        ? `🙈 Скрыть игнорируемые (${ignoredCount})`
        : `👁 Показать игнорируемые (${ignoredCount})`;

      // Chip source: base tab, excluding ignored unless shown, excluding section headers
      const base = items.filter(t =>
        !t._sectionHeader &&
        (tab === 'active' ? !t.complete : tab === 'done' ? t.complete : true) &&
        (!t._ignored || showIgnored)
      );
      const pris  = [...new Set(base.map(t => t.priority).filter(Boolean))].sort();
      const ctxs  = [...new Set(base.flatMap(t => t.contexts || []))].sort();
      const projs = [...new Set(base.flatMap(t => t.projects || []))].sort();

      // Priority chips
      const priSec = document.getElementById('pri-sec');
      if (pris.length) {
        priSec.style.display = '';
        if (priF) priSec.classList.remove('collapsed'); // auto-expand when filter active
        document.getElementById('pri-row').innerHTML = pris.map(p => {
          const cc = PRI_CHIP_CLS[p] || 'pri-d';
          return `<button class="chip ${cc}${priF===p?' on':''}" onclick="setPri('${esc(p)}')">(${esc(p)})</button>`;
        }).join('');
      } else { priSec.style.display = 'none'; }

      // Context chips
      const ctxSec = document.getElementById('ctx-sec');
      if (ctxs.length) {
        ctxSec.style.display = '';
        if (ctxF.size) ctxSec.classList.remove('collapsed');
        document.getElementById('ctx-row').innerHTML = ctxs.map(c => {
          const safe = c.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
          return `<button class="chip${ctxF.has(c)?' on':''}" onclick="setCtx('${safe}')">@${esc(c)}</button>`;
        }).join('');
      } else { ctxSec.style.display = 'none'; }

      const contextMatchMode = document.getElementById('context-match-mode');
      if (contextMatchMode) contextMatchMode.value = contextOperator;

      // Project chips
      const projSec = document.getElementById('proj-sec');
      if (projs.length) {
        projSec.style.display = '';
        if (projF) projSec.classList.remove('collapsed');
        document.getElementById('proj-row').innerHTML = projs.map(p => {
          const safe = p.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
          return `<button class="chip${projF===p?' on':''}" onclick="setProj('${safe}')">+${esc(p)}</button>`;
        }).join('');
      } else { projSec.style.display = 'none'; }

      // Hashtag chips
      const hts = [...new Set(base.flatMap(t => t._hashtags || []))].sort();
      const htSec = document.getElementById('ht-sec');
      if (hts.length) {
        htSec.style.display = '';
        if (hashtagF) htSec.classList.remove('collapsed');
        document.getElementById('ht-row').innerHTML = hts.map(h => {
          const safe = h.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
          return `<button class="chip ht-chip${hashtagF===h?' on':''}" onclick="setHashtag('${safe}')">#${esc(h)}</button>`;
        }).join('');
      } else { htSec.style.display = 'none'; }

      // Clear-filters button
      const hasFilter = !!(priF || ctxF.size || projF || hashtagF || searchQ);
      document.getElementById('clear-filters').style.display = hasFilter ? '' : 'none';

      // Archive button — показываем когда есть выполненные задачи
      const archiveBtn = document.getElementById('archive-btn');
      if (archiveBtn) archiveBtn.style.display = items.some(t => !t._sectionHeader && t.complete) ? '' : 'none';

      // Snooze uses the user's local calendar day, not UTC; legacy t is still read.
      const futureBtn = document.getElementById('future-btn');
      if (futureBtn) {
        const today = TaskListOperations.localIsoDate();
        const fc = items.filter(t => !t._sectionHeader && !t.complete && t._threshold && t._threshold > today).length;
        const fcEl = document.getElementById('future-count');
        if (fcEl) fcEl.textContent = fc;
        futureBtn.style.display = fc ? '' : 'none';
        futureBtn.classList.toggle('on', showFuture);
      }

      // Task rows
      const listEl = document.getElementById('list');
      if (!show.length) {
        listEl.innerHTML = '<div class="empty">Нет задач</div>';
        return;
      }

      // В режиме 'order' и 'proj' скрываем задачи свёрнутых секций
      const hiddenBySection = new Set();
      if (sortMode === 'order' || sortMode === 'proj') {
        let currentHeader = null;
        for (const t of show) {
          if (t._sectionHeader) { currentHeader = t; continue; }
          if (currentHeader && collapsedSections.has(currentHeader._raw)) hiddenBySection.add(t);
        }
      }

      listEl.innerHTML = show.filter(t => !hiddenBySection.has(t)).map(t => {
        if (t._sectionHeader) {
          // Считаем задачи этой секции в show (до фильтра по collapsed)
          let count = 0, found = false;
          for (const s of show) {
            if (s === t) { found = true; continue; }
            if (found) {
              if (s._sectionHeader) break;
              count++;
            }
          }
          const collapsed = collapsedSections.has(t._raw);
          const safeRaw = t._raw.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
          const markerDate = MARKERS.getDate(t._raw);
          const markerAge = markerDate ? TaskFormat.formatRelativeAge(markerDate) : '';
          return `<div class="section-header" onclick="toggleSection('${safeRaw}')">
  <span class="section-toggle${collapsed?' collapsed':''}" aria-hidden="true"></span>
  <span class="section-label">${esc(t._label)}</span>
  ${markerAge ? `<span class="section-age">${esc(markerAge)}</span>` : ''}
  <span class="section-count">${count}</span>
</div>`;
        }
        const idx = items.indexOf(t);
        // ── Edit mode ──
        if (editingIdx === idx) {
          const allCtxs  = [...new Set(items.filter(i => !i._sectionHeader).flatMap(i => i.contexts || []))].sort();
          const allProjs = [...new Set(items.filter(i => !i._sectionHeader).flatMap(i => i.projects || []))].sort();
          const editVal  = editingTempValue !== null ? editingTempValue : t._raw;
          const priChips = ['A','B','C','D','E','F'].map(p => {
            const on = new RegExp('^\\(' + p + '\\)').test(editVal);
            return `<button class="tag-pick-chip pri-pick${on?' active-tag':''}" data-tag="${p}" onclick="togglePriOnEdit(${idx},'${p}')">(${p})</button>`;
          }).join('');
          const ctxChips = allCtxs.map(c => {
            const on = new RegExp('(^|\\s)@' + escRe(c) + '(\\s|$)').test(editVal);
            const safe = c.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
            return `<button class="tag-pick-chip ctx-tag${on?' active-tag':''}" data-tag="${esc('@'+c)}" onclick="toggleTagOnEdit('@${safe}')">@${esc(c)}</button>`;
          }).join('');
          const projChips = allProjs.map(p => {
            const on = new RegExp('(^|\\s)\\+' + escRe(p) + '(\\s|$)').test(editVal);
            const safe = p.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
            return `<button class="tag-pick-chip proj-tag${on?' active-tag':''}" data-tag="${esc('+'+p)}" onclick="toggleTagOnEdit('+${safe}')">+${esc(p)}</button>`;
          }).join('');
          // A rerender must use the draft date, not restore the saved task's old date.
          const currentDue = TaskFormat.parseTaskLine(editVal).dueDate || '';
          const duePicker = `<label class="tag-pick-chip due-pick-lbl" title="Дата due:">Срок <input type="date" id="due-pick-${idx}" class="due-pick-inp" value="${currentDue}" oninput="setDueOnEdit(${idx},this.value)" onchange="setDueOnEdit(${idx},this.value)" onclick="event.stopPropagation()"></label>`;
          return `<div class="task-row editing" data-idx="${idx}" data-mobile-editor-shell>
  <input type="checkbox" ${t.complete ? 'checked' : ''} onchange="toggleDone(${idx})" style="margin-top:8px;flex-shrink:0">
  <div class="task-body" style="flex:1;min-width:0">
    <button type="button" class="mobile-editor-collapse" data-mobile-editor-collapse aria-label="Свернуть редактор" title="Свернуть редактор">${SorterIcons.render('minimize-2')}</button>
    <textarea id="edit-inp-${idx}" class="task-edit-input" data-mobile-editor data-mobile-editor-layout="task" data-task-text-input
      onkeydown="handleEditKey(event,${idx})" oninput="updateTagPicker(${idx})">${esc(editVal)}</textarea>
    <div class="tag-picker" id="tag-picker-${idx}">${priChips}${ctxChips}${projChips}${duePicker}</div>
    <div class="edit-hint">Enter — сохранить &nbsp;·&nbsp; Escape — отмена &nbsp;·&nbsp; клик по тегу — добавить/убрать</div>
  </div>
  <button class="edit-confirm-btn" onclick="saveEdit(${idx})">Сохранить</button>
  <button class="edit-cancel-btn" onclick="cancelEdit()">Отмена</button>
</div>`;
        }

        const aiJob = window.SorterAiDropbox?.latestJobForTask(t._raw);
        const aiStatus = aiJob
          ? `<button type="button" class="task-ai-status ${aiJob.status}" onclick="openTaskAiJob(event,${idx})">${esc(window.SorterAiDropbox.statusLabel(aiJob))}</button>`
          : '';
        const isOld = TaskAge.isOldTask(t, { months: oldTaskMonths });
        const reviewDue = TaskGtd.needsReview(t._raw, { isOld, months: oldTaskMonths });
        return `<div class="task-row${t.complete ? ' done' : ''}${t._ignored ? ' ignored-row' : ''}${isOld ? ' old-task' : ''}" data-idx="${idx}">
  <input type="checkbox" ${t.complete ? 'checked' : ''} onchange="toggleDone(${idx})">
  <div class="task-body">
    ${TaskFormat.renderTaskHtml(t, {
      variant: 'list',
      terms,
      leadingMeta: ['contexts', 'projects', 'hashtags'],
      excludeMeta: isOld || reviewDue ? ['created'] : [],
    })}
    ${isOld || reviewDue ? renderTaskCreation(t, idx, isOld, reviewDue) : ''}
    ${aiStatus}
  </div>
  <details class="task-actions">
    <summary aria-label="Действия" title="Действия"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg></summary>
    <div class="task-actions-menu">
      <button class="edit-btn" onclick="editTask(${idx})">${SorterIcons.render('pencil')}<span>Редактировать</span></button>
      <button class="proc-btn" onclick="openProcess(${idx})">${SorterIcons.render('sparkles')}<span>Обработать</span></button>
      ${!t.complete && !t._ignored ? `<button class="rank-btn" onclick="rankTask(${idx})">${SorterIcons.render('arrow-up-down')}<span>Отсортировать</span></button>` : ''}
      <button type="button" class="task-due-action" onclick="openTaskDueDate(${idx})">
        ${SorterIcons.render('calendar-days')}<span>${t._due ? 'Изменить срок' : 'Добавить срок'}</span>
      </button>
      ${!t.complete ? `<button onclick="openTaskSnooze(${idx})">${SorterIcons.render('moon')}<span>${t._threshold ? 'Изменить откладывание' : 'Отложить'}</span></button>` : ''}
      <button class="ai-btn" onclick="delegateTaskToAi(${idx})">${SorterIcons.render('bot')}<span>Поручить ИИ</span></button>
      <button onclick="toggleDone(${idx})">${SorterIcons.render(t.complete ? 'undo-2' : 'check')}<span>${t.complete ? 'Не сделано' : 'Сделано'}</span></button>
      <button onclick="${t._ignored ? 'restoreIgnored' : 'moveToIgnored'}(${idx})">${SorterIcons.render(t._ignored ? 'eye' : 'eye-off')}<span>${t._ignored ? 'Вернуть из игнорируемых' : 'В игнорируемые'}</span></button>
      <button onclick="navigator.clipboard?.writeText(items[${idx}]._raw)">${SorterIcons.render('copy')}<span>Копировать текст</span></button>
      <button class="del-btn" onclick="deleteTask(${idx})">${SorterIcons.render('trash')}<span>Удалить</span></button>
    </div>
  </details>
</div>`;
      }).join('');
      listEl.querySelectorAll('[data-task-title]').forEach(title => {
        title.tabIndex = 0;
        title.setAttribute('role', 'button');
        title.setAttribute('aria-label', 'Редактировать задачу');
      });
    }

    // --- Actions ---

    function toggleDone(idx) {
      const t = items[idx];
      const willComplete = !t.complete;
      let newRaw;
      try {
        // Both directions share the completion rule (x on write, x/X on read).
        // All completion actions use the account's chosen calendar-day mode.
        const today = SorterStreak.today();
        newRaw = TaskListOperations.setTaskCompletion(t._raw, willComplete, { completionDate: today });
      } catch (error) {
        // A textless completed line must not disappear during saveItems().
        // Restore the checkbox as well as leaving storage and task data intact.
        render();
        Swal.fire('Не удалось изменить отметку',
          'После снятия отметки строка не должна стать пустой. Сначала добавьте текст задачи в редакторе.',
          'warning');
        return;
      }
      const updated = parseLine(newRaw);
      updated._ignored = t._ignored;
      items[idx] = updated;
      saveItems();
      render();
    }

    // Select from the full saved document, independent of screen filters/sort.
    // Like openProcess, navigation uses the existing beforeunload draft guard;
    // it does not silently save a draft or add a second confirmation dialog.
    async function openOldTaskReview() {
      try {
        const documentText = SorterRuntime.getTasks();
        const candidate = TaskGtd.firstOldUnprocessedTask(documentText, { months: oldTaskMonths });
        if (!candidate) {
          await Swal.fire({ text: 'Нет старых неразобранных задач', confirmButtonText: 'Понятно' });
          return;
        }
        const occurrence = documentText.split(/\r?\n/).slice(0, candidate.index)
          .filter(line => line.trim() === candidate.line.trim()).length;
        const params = new URLSearchParams({ task: candidate.line.trim(), flow: 'korz', from: 'tasks', occurrence: String(occurrence) });
        window.location.href = SorterRuntime.withMode('/process?' + params);
      } catch (error) {
        await Swal.fire({ icon: 'error', title: 'Не удалось начать разбор', text: error.message, confirmButtonText: 'Понятно' });
      }
    }
    document.getElementById('old-task-review-btn')?.addEventListener('click', openOldTaskReview);

    function openProcess(idx) {
      // Pass the duplicate occurrence, not just text, so GTD edits the clicked
      // instance even when another task has exactly the same raw string.
      const raw = items[idx]._raw;
      const occurrence = items.slice(0, idx).filter(item => !item._sectionHeader && item._raw.trim() === raw.trim()).length;
      window.location.href = SorterRuntime.withMode(
        '/process?task=' + encodeURIComponent(raw) + '&occurrence=' + occurrence + '&from=tasks',
      );
    }

    function compareTaskRank(candidateRaw, existingRaw, progress) {
      const step = progress?.maxComparisons
        ? `Сравнение ${progress.comparison} из максимум ${progress.maxComparisons}`
        : 'Выберите, что нужно сделать раньше';
      let settled = false;

      return new Promise((resolve, reject) => {
        const choose = relation => {
          if (settled) return;
          settled = true;
          resolve(relation);
          Swal.close();
        };
        Swal.fire({
          ...TaskDialog.options(),
          title: 'Что делать раньше?',
          html: `<p class="task-dialog__note">${esc(step)}</p>
            <div class="task-dialog__choices">
              ${TaskDialog.renderTask(candidateRaw, { choiceId: 'rank-candidate' })}
              ${TaskDialog.renderTask(existingRaw, { choiceId: 'rank-existing' })}
            </div>`,
          showConfirmButton: false,
          showCancelButton: true,
          cancelButtonText: 'Отмена',
          allowOutsideClick: false,
          didOpen: () => {
            document.getElementById('rank-candidate')?.addEventListener('click', () => choose(-1));
            document.getElementById('rank-existing')?.addEventListener('click', () => choose(1));
          },
          willClose: () => {
            if (settled) return;
            settled = true;
            const error = new Error('Ranking cancelled');
            error.name = 'AbortError';
            reject(error);
          },
        });
      });
    }

    async function rankTask(idx) {
      const details = document.querySelector(`.task-row[data-idx="${idx}"] .task-actions`);
      if (details) details.open = false;
      const item = items[idx];
      if (!item || item._sectionHeader || item.complete || item._ignored) return;

      try {
        const result = await TaskListOperations.rankTaskAtIndex(
          items.map(entry => entry._raw),
          idx,
          compareTaskRank,
        );
        replaceTaskDocument(result.text);
        await Swal.fire({
          toast: true,
          position: 'bottom-end',
          icon: 'success',
          title: `Задача помещена в SORTED · позиция ${result.sortedPosition + 1}`,
          showConfirmButton: false,
          timer: 2400,
          timerProgressBar: true,
        });
      } catch (error) {
        if (error?.name === 'AbortError') return;
        console.error('rankTask failed', error);
        await Swal.fire('Не удалось отсортировать задачу', error?.message || String(error), 'error');
      }
    }

    async function delegateTaskToAi(idx) {
      const details = document.querySelector(`.task-row[data-idx="${idx}"] .task-actions`);
      if (details) details.open = false;
      await window.SorterAiDropbox.showDelegateDialog(items[idx]._raw);
      render();
    }

    async function openTaskAiJob(event, idx) {
      event.stopPropagation();
      const job = window.SorterAiDropbox.latestJobForTask(items[idx]._raw);
      if (job) await window.SorterAiDropbox.showJob(job);
    }

    function moveToIgnored(idx) {
      const item = items[idx];
      item._ignored = true;
      // Физически перемещаем: вырезаем задачу из текущей позиции и вставляем сразу после заголовка ИГНОРИРУЕМЫЕ
      items.splice(idx, 1);
      const insertAfter = items.findIndex(t => t._sectionHeader && t._ignored);
      if (insertAfter > -1) {
        items.splice(insertAfter + 1, 0, item);
      } else {
        items.push(item);
      }
      saveItems();
      render();
    }

    function restoreIgnored(idx) {
      const item = items[idx];
      item._ignored = false;
      // Физически перемещаем: вырезаем задачу из ignored секции и вставляем перед заголовком ИГНОРИРУЕМЫЕ
      items.splice(idx, 1);
      const ignoredHeaderIdx = items.findIndex(t => t._sectionHeader && t._ignored);
      if (ignoredHeaderIdx > -1) {
        items.splice(ignoredHeaderIdx, 0, item);
      } else {
        items.push(item);
      }
      saveItems();
      render();
    }

    function setPri(p) { priF = priF === p ? null : p; render(); }
    function setCtx(c) {
      if (ctxF.has(c)) ctxF.delete(c);
      else ctxF.add(c);
      updateAutoSearchQuery();
      render();
    }
    function setProj(p) { projF = projF === p ? null : p; render(); }
    function setHashtag(h) { hashtagF = hashtagF === h ? null : h; render(); }

    function toggleChipSection(id) {
      document.getElementById(id)?.classList.toggle('collapsed');
    }

    function clearAllFilters() {
      priF = projF = hashtagF = null;
      ctxF.clear();
      if (autoMode && autoContextState) autoContextState.contexts.forEach(context => ctxF.add(context));
      searchQ = '';
      autoSearchEdited = false;
      const si = document.getElementById('search');
      si.value = '';
      updateAutoSearchQuery(true);
      render();
    }

    // --- Context menu ---

    function initContextMenu() {
      // Disabled: the old list-wide context menu intercepted selecting/cutting text.
      // Keep actions on the explicit ⋮ control and leave native contextmenu untouched.
      SorterTaskMenu.install(document.getElementById('list'));
      return;
      const listEl = document.getElementById('list');
      if (!listEl || typeof VanillaContextMenu === 'undefined') return;
      // Capture the right-clicked row index before the menu opens
      listEl.addEventListener('contextmenu', e => {
        const row = e.target.closest('.task-row[data-idx]');
        rightClickedIdx = row ? parseInt(row.dataset.idx, 10) : -1;
      }, true);
      new VanillaContextMenu({
        scope: listEl,
        theme: 'black',
        transitionDuration: 100,
        normalizePosition: true,
        menuItems: [
          { label: '✏ Редактировать', callback: () => { if (rightClickedIdx >= 0) editTask(rightClickedIdx); } },
          { label: '✓ Отметить выполненной', callback: () => { if (rightClickedIdx >= 0) toggleDone(rightClickedIdx); } },
          { label: '⚙ Обработать (GTD)', callback: () => { if (rightClickedIdx >= 0) openProcess(rightClickedIdx); } },
          { label: '↕ Отсортировать', callback: () => { if (rightClickedIdx >= 0) rankTask(rightClickedIdx); } },
          { label: 'Поручить ИИ', callback: () => { if (rightClickedIdx >= 0) delegateTaskToAi(rightClickedIdx); } },
          'hr',
          { label: '🚫 В игнорируемые', callback: () => { if (rightClickedIdx >= 0 && !items[rightClickedIdx]._ignored) moveToIgnored(rightClickedIdx); } },
          { label: '↩ Вернуть из игнорируемых', callback: () => { if (rightClickedIdx >= 0 && items[rightClickedIdx]._ignored) restoreIgnored(rightClickedIdx); } },
          'hr',
          { label: '🗑 Удалить', callback: () => { if (rightClickedIdx >= 0) deleteTask(rightClickedIdx); } },
          { label: '📋 Копировать текст', callback: () => { if (rightClickedIdx >= 0) navigator.clipboard?.writeText(items[rightClickedIdx]._raw); } },
        ],
      });
    }

    // --- Event listeners ---

    const oldTaskInput = document.getElementById('old-task-months');
    const oldTaskNotice = document.getElementById('old-task-notice');
    oldTaskInput.value = oldTaskMonths;
    if (!window.dateFns?.addMonths || !window.dateFns?.startOfDay || !window.dateFns?.isMatch) {
      oldTaskNotice.textContent = 'Не удалось загрузить расчёт возраста. Перезагрузите страницу.';
    }
    function changeOldTaskMonths(event) {
      // Apply valid typing immediately. Empty/intermediate values never replace
      // the saved preference; blur reports the native number-field validation.
      if (!oldTaskInput.checkValidity()) {
        if (event.type === 'change') oldTaskInput.reportValidity();
        return;
      }
      if (Number(oldTaskInput.value) === oldTaskMonths) return;
      try {
        oldTaskMonths = TaskAge.setMonths(oldTaskInput.value);
        oldTaskNotice.textContent = window.dateFns?.isMatch ? '' : 'Не удалось загрузить расчёт возраста. Перезагрузите страницу.';
        render();
      } catch (_) {
        oldTaskNotice.textContent = 'Не удалось сохранить настройку в этом браузере.';
      }
    }
    oldTaskInput.addEventListener('input', changeOldTaskMonths);
    oldTaskInput.addEventListener('change', changeOldTaskMonths);

    // Tabs
    document.querySelectorAll('.tab').forEach(btn => {
      btn.onclick = () => {
        tab = btn.dataset.t;
        priF = projF = null;
        if (!autoMode) ctxF.clear();
        document.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b === btn));
        render();
      };
    });

    // Sort the current view only. Both screen sizes share the same controls.
    const sortDirectionSelect = document.getElementById('sort-direction');
    const sortDirectionControl = document.getElementById('sort-direction-control');
    const directionLabels = {
      proj: ['Проекты А → Я', 'Проекты Я → А'],
      pri: ['Приоритет A → Z', 'Приоритет Z → A'],
      due: ['Ранние сроки сначала', 'Поздние сроки сначала'],
      date: ['Старые сначала', 'Новые сначала'],
      text: ['Текст А → Я', 'Текст Я → А'],
    };
    function updateSortDirectionControl() {
      const labels = directionLabels[sortMode];
      sortDirectionControl.hidden = !labels;
      if (!labels) return;
      sortDirectionSelect.options[0].textContent = labels[0];
      sortDirectionSelect.options[1].textContent = labels[1];
      sortDirectionSelect.value = sortDirections[sortMode];
    }
    document.getElementById('sort').onchange = e => {
      sortMode = e.target.value;
      updateSortDirectionControl();
      render();
    };
    sortDirectionSelect.onchange = e => {
      sortDirections[sortMode] = e.target.value;
      render();
    };
    updateSortDirectionControl();

    // Clear filters
    document.getElementById('clear-filters').onclick = clearAllFilters;

    document.getElementById('context-match-mode').onchange = event => {
      contextOperator = SorterAutoContext.setContextOperator(localStorage, event.target.value);
      updateAutoSearchQuery();
      render();
    };

    // Ignored toggle
    document.getElementById('ignored-toggle').onclick = () => { showIgnored = !showIgnored; render(); };

    // Search
    const searchInput = document.getElementById('search');
    const searchHint  = document.querySelector('.search-hint');
    searchInput.oninput = () => {
      if (searchQ === searchInput.value) return;
      if (autoMode) autoSearchEdited = true;
      searchQ = searchInput.value;
      render();
    };
    // Native cancel controls may emit `search` as well as `input`.
    // Both events use one handler; an unchanged value never renders twice.
    searchInput.addEventListener('search', searchInput.oninput);
    searchInput.addEventListener('focus', () => searchHint?.classList.add('visible'));
    searchInput.addEventListener('blur',  () => { if (!searchQ) searchHint?.classList.remove('visible'); });

    // Mobile command bar
    const mobilePanelButtons = [...document.querySelectorAll('[data-mobile-panel]')];
    const mobileScrim = document.querySelector('.mobile-scrim');
    const secondaryTools = document.getElementById('secondary-tools');
    const mobileToolsViewport = window.matchMedia('(max-width: 760px)');
    function fitSecondaryToolsToViewport() {
      // Mobile already has a tools sheet. Keep its existing actions visible
      // there; only the desktop toolbar uses the nested disclosure.
      if (secondaryTools) secondaryTools.open = mobileToolsViewport.matches;
    }
    fitSecondaryToolsToViewport();
    mobileToolsViewport.addEventListener('change', fitSecondaryToolsToViewport);

    function setMobilePanel(name = '') {
      const current = document.body.dataset.mobilePanel || '';
      const next = current === name ? '' : name;

      // Search owns the keyboard-reduced viewport. Close its keyboard before
      // returning to the normal list or opening the non-text tools sheet.
      if (current === 'search' && next !== 'search') {
        searchInput.blur();
        document.activeElement?.blur();
      }
      if (next === 'tools') document.activeElement?.blur();

      document.body.dataset.mobilePanel = next;
      // Search keeps live results readable; only modal-like sheets dim the list.
      mobileScrim.hidden = !next || next === 'search';
      mobilePanelButtons.forEach(button => {
        button.setAttribute('aria-expanded', String(button.dataset.mobilePanel === next));
      });
      if (next === 'add') requestAnimationFrame(() => addInput.focus());
      if (next === 'search') requestAnimationFrame(() => {
        searchInput.focus();
        if (autoMode && !autoSearchEdited) searchInput.select();
      });
    }

    mobilePanelButtons.forEach(button => {
      button.addEventListener('click', () => setMobilePanel(button.dataset.mobilePanel));
    });
    document.querySelectorAll('[data-mobile-close]').forEach(button => {
      button.addEventListener('click', () => setMobilePanel(''));
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !document.body.dataset.mobilePanel) return;
      if (document.body.dataset.mobilePanel === 'add') closeQuickAdd();
      else setMobilePanel('');
    });

    // Quick-add: the list operation adds a todo.txt creation date and inserts into inbox.
    const addInput = document.getElementById('add-input');
    const addDueButton = document.getElementById('add-due-btn');
    const addDueLabel = document.getElementById('add-due-label');
    // null means no toolbar override; an empty string explicitly clears due:.
    let captureDueDate = null;
    function showCaptureDueDate() {
      const hasDate = Boolean(captureDueDate);
      addDueButton.classList.toggle('has-value', hasDate);
      addDueButton.setAttribute('aria-label', hasDate ? `Срок: ${captureDueDate}` : 'Указать срок');
      addDueButton.title = hasDate ? `Срок: ${captureDueDate}` : 'Указать срок';
      addDueLabel.hidden = !hasDate;
      addDueLabel.value = hasDate ? captureDueDate.split('-').reverse().join('.') : '';
      addDueLabel.textContent = addDueLabel.value;
    }
    document.getElementById('add-hashtag-btn').onclick = () => {
      const start = addInput.selectionStart;
      const end = addInput.selectionEnd;
      const before = addInput.value.slice(0, start);
      const after = addInput.value.slice(end);
      const token = `${before && !/\s$/.test(before) ? ' ' : ''}#${after && !/^\s/.test(after) ? ' ' : ''}`;
      addInput.setRangeText(token, start, end, 'end');
      const caret = start + token.indexOf('#') + 1;
      addInput.setSelectionRange(caret, caret);
      addInput.focus();
      _acUpdate(addInput, document.getElementById('ac-drop'));
    };
    addDueButton.onclick = async () => {
      const firstLine = addInput.value.split(/\r\n|\r|\n/).find(line => line.trim()) || 'Задача';
      const currentDue = captureDueDate === null
        ? TaskFormat.parseTaskLine(firstLine).dueDate || '' : captureDueDate;
      addInput.blur();
      const choice = await chooseTaskDueDate(currentDue, firstLine);
      if (choice === null) return;
      captureDueDate = choice;
      showCaptureDueDate();
    };
    function closeQuickAdd() {
      setMobilePanel('');
      document.activeElement?.blur();
    }

    let quickAddSubmitting = false;
    async function submitQuickAdd() {
      if (quickAddSubmitting || !addInput.value.trim()) return;
      quickAddSubmitting = true;
      try {
        const lines = addInput.value.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean);
        const hashtags = [...new Set(lines.flatMap(line => TaskFormat.parseTaskLine(line).hashtags))];
        let captured;
        if (lines.length > 1) {
          addInput.blur();
          const choice = await Swal.fire({
            title: 'Как сохранить введённые строки?',
            text: 'Каждую строку можно добавить отдельно или соединить все строки пробелами в одну задачу.',
            showDenyButton: true,
            showCancelButton: true,
            confirmButtonText: 'Отдельные задачи',
            denyButtonText: 'Одна задача',
            cancelButtonText: 'Отмена',
            buttonsStyling: false,
            customClass: { popup: 'snooze-dialog', confirmButton: 'snooze-confirm' },
            returnFocus: false,
          });
          if (!choice.isConfirmed && !choice.isDenied) return;
          captured = choice.isConfirmed ? lines : [lines.join(' ')];
        } else {
          captured = lines;
        }
        const options = { hashtags };
        if (captureDueDate !== null) options.dueDate = captureDueDate;
        addTasks(captured, options);
        addInput.value = '';
        captureDueDate = null;
        showCaptureDueDate();
        if (window.matchMedia('(max-width: 760px)').matches) closeQuickAdd();
      } catch (error) {
        await Swal.fire({ icon: 'error', title: 'Не удалось добавить задачу', text: error.message });
      } finally {
        quickAddSubmitting = false;
      }
    }
    document.getElementById('add-btn').onclick = submitQuickAdd;
    addInput.onkeydown = e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing
        && !window.matchMedia('(max-width: 760px)').matches) {
        e.preventDefault();
        submitQuickAdd();
      }
    };
    document.getElementById('add-cancel').onclick = closeQuickAdd;

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
      const active = document.activeElement;
      const typing = active === searchInput || active === addInput || active.tagName === 'TEXTAREA' || active.tagName === 'INPUT';
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !typing) {
        e.preventDefault();
        searchInput.focus();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      if (e.key === 'Escape' && active === searchInput) {
        e.preventDefault();
        if (searchQ) {
          searchInput.value = '';
          searchInput.oninput();
        }
        searchInput.blur();
      }
    });

    // ─── Edit / Delete / Archive functions ───────────────────────────────────

    const taskListElement = document.getElementById('list');
    taskListElement.addEventListener('click', event => {
      const title = event.target.closest('[data-task-title]');
      if (!title || event.target.closest('a')) return;
      // A drag selection is not a request to open the task editor.
      if (!window.getSelection().isCollapsed) return;
      const row = title.closest('.task-row');
      if (row) editTask(Number(row.dataset.idx));
    });
    taskListElement.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const title = event.target.closest('[data-task-title]');
      if (!title) return;
      event.preventDefault();
      const row = title.closest('.task-row');
      if (row) editTask(Number(row.dataset.idx));
    });

    function editTask(idx) {
      if (editingIdx >= 0 && editingIdx !== idx) {
        // Switching keeps the existing autosave behavior, but must read the
        // same calendar and text draft as the explicit Save button.
        if (!commitEditDraft(editingIdx)) return;
      }
      editingIdx = idx;
      editingTempValue = null;
      render();
      setTimeout(() => {
        const inp = document.getElementById('edit-inp-' + idx);
        if (inp) { inp.focus(); const l = inp.value.length; inp.setSelectionRange(l, l); }
      }, 0);
    }

    function handleEditKey(e, idx) {
      if (e.key === 'Enter')  { e.preventDefault(); saveEdit(idx); }
      if (e.key === 'Escape') { cancelEdit(); }
    }

    /**
     * A full render replaces every row. Find the edited instance again after
     * the keyboard layout collapses so Save/Cancel returns to the user's task,
     * not to the beginning of a long list.
     */
    function keepTaskVisibleAfterEdit(idx) {
      const reveal = () => {
        const row = document.querySelector(`.task-row[data-idx="${idx}"]`);
        if (!row) return;
        const rect = row.getBoundingClientRect();
        const viewportHeight = window.visualViewport?.height || window.innerHeight;
        if (rect.top < 12 || rect.bottom > viewportHeight - 12) {
          row.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      };

      requestAnimationFrame(() => requestAnimationFrame(reveal));
      window.visualViewport?.addEventListener('resize', () => {
        requestAnimationFrame(reveal);
      }, { once: true });
    }

    /**
     * Persist the current editor draft for both Save and task switching.
     * Read the calendar directly: input/change can arrive after a mobile tap.
     * Replace only the indexed occurrence, keeping its ignored section; an
     * empty draft never means deletion. Callers own closing/redrawing the UI.
     * Explicit Save historically also writes unchanged text; switching doesn't.
     */
    function commitEditDraft(idx, { saveUnchanged = false } = {}) {
      const duePicker = document.getElementById('due-pick-' + idx);
      if (duePicker) {
        if (!duePicker.checkValidity()) { duePicker.reportValidity(); return false; }
      }
      const inp    = document.getElementById('edit-inp-' + idx);
      let newRaw = (inp ? inp.value : editingTempValue || '').trim();
      // Check empty text before assigning due:, which requires a real task.
      if (!newRaw) return true;
      if (duePicker) newRaw = TaskListOperations.setTaskDueDate(newRaw, duePicker.value);
      if (!saveUnchanged && newRaw === items[idx]._raw) return true;
      const origIgnored = items[idx]._ignored;
      const newItem = parseLine(newRaw);
      newItem._ignored = origIgnored;
      items[idx] = newItem;
      saveItems();
      return true;
    }

    function saveEdit(idx) {
      if (!commitEditDraft(idx, { saveUnchanged: true })) return;
      editingIdx = -1;
      editingTempValue = null;
      render();
      keepTaskVisibleAfterEdit(idx);
    }

    function cancelEdit() {
      const idx = editingIdx;
      editingIdx = -1;
      editingTempValue = null;
      render();
      if (idx >= 0) keepTaskVisibleAfterEdit(idx);
    }

    // Обновляет подсветку чипов тегов без полного перерендера
    function updateTagPicker(idx) {
      const inp = document.getElementById('edit-inp-' + idx);
      if (!inp) return;
      editingTempValue = inp.value;
      const picker = document.getElementById('tag-picker-' + idx);
      if (!picker) return;
      picker.querySelectorAll('.tag-pick-chip').forEach(chip => {
        const tag = chip.dataset.tag;
        if (!tag) return;
        let on;
        if (/^[A-F]$/.test(tag)) {
          on = new RegExp('^\\(' + tag + '\\)').test(inp.value);
        } else if (tag.startsWith('@')) {
          on = new RegExp('(^|\\s)' + escRe(tag) + '(\\s|$)').test(inp.value);
        } else {
          on = new RegExp('(^|\\s)\\+' + escRe(tag.slice(1)) + '(\\s|$)').test(inp.value);
        }
        chip.classList.toggle('active-tag', on);
      });
      // Sync due date picker with edit input
      const duePick = document.getElementById('due-pick-' + idx);
      if (duePick) {
        duePick.value = TaskFormat.parseTaskLine(inp.value).dueDate || '';
      }
    }

    // Переключает @context или +project в строке редактирования
    function toggleTagOnEdit(tag) {
      const inp = document.getElementById('edit-inp-' + editingIdx);
      if (!inp) return;
      let text = inp.value;
      const escaped = tag.startsWith('+') ? '\\+' + escRe(tag.slice(1)) : escRe(tag);
      if (new RegExp('(^|\\s)' + escaped + '(?=\\s|$)').test(text)) {
        text = text.replace(new RegExp('\\s*' + escaped + '(?=\\s|$)'), '').trim();
      } else {
        text = (text.trim() + ' ' + tag).trim();
      }
      inp.value = text;
      editingTempValue = text;
      updateTagPicker(editingIdx);
      inp.focus();
    }

    // Переключает приоритет (A–F) в начале строки
    function togglePriOnEdit(idx, pri) {
      const inp = document.getElementById('edit-inp-' + idx);
      if (!inp) return;
      let text = inp.value;
      const priRe = /^\([A-Z]\)\s*/;
      const m = priRe.exec(text);
      if (m) {
        text = text[1] === pri
          ? text.replace(priRe, '')           // убрать тот же приоритет
          : text.replace(priRe, `(${pri}) `); // заменить на новый
      } else {
        text = `(${pri}) ` + text;            // добавить
      }
      inp.value = text;
      editingTempValue = text;
      updateTagPicker(idx);
      inp.focus();
    }

    function deleteTask(idx) {
      if (!confirm('Удалить задачу?')) return;
      if (editingIdx === idx) { editingIdx = -1; editingTempValue = null; }
      items.splice(idx, 1);
      saveItems();
      render();
    }

    let archiveInProgress = false;
    // Remove only the confirmed occurrences, not every task that happens to be
    // complete when the network returns. Edited/reloaded objects stay visible.
    async function archiveCompleted() {
      if (archiveInProgress) return;
      const completed = items.filter(t => !t._sectionHeader && t.complete);
      if (!completed.length) return;

      const useDropbox = typeof getToken === 'function' && getToken();
      const dest = useDropbox ? 'archive.txt в Dropbox' : 'файл done.txt (Dropbox не подключён)';
      if (!confirm(`Архивировать ${completed.length} выполн. задач?\nОни будут перемещены в ${dest}.`)) return;

      archiveInProgress = true;
      const archived = new Map(completed.map(t => [t, t._raw]));
      try {
        if (useDropbox) {
          const ok = await dbxArchiveCompleted(completed.map(t => archived.get(t)));
          if (!ok) {
            alert('Запись archive.txt не подтверждена. Задачи остались в списке. Если связь оборвалась при записи, проверьте архив перед повтором.');
            return;
          }
        } else {
          // Existing offline fallback; downloading is not a cloud archive receipt.
          const blob = new Blob([completed.map(t => archived.get(t)).join('\n') + '\n'], { type: 'text/plain' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'done.txt';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(a.href);
        }
        items = items.filter(t => !archived.has(t) || archived.get(t) !== t._raw || !t.complete);
        saveItems();
        SorterStreak.recordArchived(completed.map(t => archived.get(t)), Boolean(useDropbox));
        render();
      } catch (_) {
        alert('Архивирование не завершено. Проверьте список и архив перед повтором.');
      } finally {
        archiveInProgress = false;
      }
    }

    function toggleFuture() { showFuture = !showFuture; render(); }

    // date-fns is already loaded by this page; it handles DST and month-end clamps.
    function snoozePresetDate(preset, now = new Date()) {
      const dates = window.dateFns;
      if (!dates?.addDays || !dates?.addMonths) throw new Error('Календарь не загрузился. Выберите дату вручную.');
      if (preset === 'month') return TaskListOperations.localIsoDate(dates.addMonths(now, 1));
      if (preset === 'day' || preset === 'week') return TaskListOperations.localIsoDate(dates.addDays(now, preset === 'day' ? 1 : 7));
      throw new TypeError('Unknown snooze preset');
    }

    async function openTaskSnooze(idx) {
      const task = items[idx];
      if (!task || task._sectionHeader || task.complete) return;
      const menu = document.querySelector(`.task-row[data-idx="${idx}"] .task-actions`);
      if (menu) menu.open = false;
      const result = await Swal.fire({
        title: 'Отложить задачу',
        html: '<div class="snooze-presets"><button type="button" data-snooze-preset="day">На день</button><button type="button" data-snooze-preset="week">На неделю</button><button type="button" data-snooze-preset="month">На месяц</button></div>',
        input: 'date', inputLabel: 'Показать в активных с',
        inputValue: task._threshold || '',
        showCancelButton: true, showDenyButton: Boolean(task._threshold),
        confirmButtonText: 'Отложить', cancelButtonText: 'Отмена', denyButtonText: 'Не откладывать',
        buttonsStyling: false,
        customClass: { popup: 'rank-dialog snooze-dialog', confirmButton: 'snooze-confirm' },
        didOpen: popup => {
          popup.querySelectorAll('[data-snooze-preset]').forEach(button => {
            button.addEventListener('click', () => {
              try { Swal.getInput().value = snoozePresetDate(button.dataset.snoozePreset); }
              catch (error) { Swal.showValidationMessage(error.message); }
            });
          });
        },
        preConfirm: () => {
          const date = Swal.getInput().value;
          if (!date) { Swal.showValidationMessage('Выберите дату'); return false; }
          try { TaskListOperations.setTaskSnoozeDate(task._raw, date); }
          catch (error) { Swal.showValidationMessage('Выберите корректную дату'); return false; }
          return date;
        },
      });
      if (!result.isConfirmed && !result.isDenied) return;
      // Sync or another edit can replace items while a dialog is open. Never
      // apply the chosen date to a different occurrence that acquired this index.
      if (items[idx] !== task) {
        Swal.fire('Задача изменилась', 'Откройте откладывание ещё раз. Список не изменён.', 'warning');
        return;
      }
      applyTaskSnoozeDate(idx, result.isDenied ? '' : result.value);
    }

    function applyTaskSnoozeDate(idx, dateVal) {
      const task = items[idx];
      if (!task || task._sectionHeader) return;
      let raw;
      try { raw = TaskListOperations.setTaskSnoozeDate(task._raw, dateVal); }
      catch (error) {
        Swal.fire('Не удалось изменить откладывание', 'Проверьте дату и текст задачи. Список не изменён.', 'warning');
        return;
      }
      const updated = parseLine(raw);
      updated._ignored = task._ignored;
      items[idx] = updated;
      saveItems();
      render();
      if (!dateVal || showFuture || tab !== 'active') keepTaskVisibleAfterEdit(idx);
    }

    function setDueOnEdit(idx, dateVal) {
      const inp = document.getElementById('edit-inp-' + idx);
      if (!inp) return;
      const text = TaskListOperations.setTaskDueDate(inp.value, dateVal);
      inp.value = text;
      editingTempValue = text;
      updateTagPicker(idx);
      // Do not refocus the textarea: that can dismiss the native calendar or
      // reopen the mobile keyboard before its date selection has completed.
    }

    // Both an existing task and a new draft use the same date choice. This
    // function chooses a date only; its caller decides whether to save a task.
    async function chooseTaskDueDate(currentDue, taskLine) {
      const result = await Swal.fire({
        title: 'Срок задачи',
        input: 'date',
        inputLabel: 'Дата выполнения',
        inputValue: currentDue || '',
        showCancelButton: true,
        showDenyButton: Boolean(currentDue),
        confirmButtonText: 'Сохранить',
        cancelButtonText: 'Отмена',
        denyButtonText: 'Убрать срок',
        buttonsStyling: false,
        customClass: { popup: 'rank-dialog snooze-dialog', confirmButton: 'snooze-confirm' },
        preConfirm: () => {
          const date = Swal.getInput().value;
          if (!date) { Swal.showValidationMessage('Выберите дату'); return false; }
          try { TaskListOperations.setTaskDueDate(taskLine, date); }
          catch (_) { Swal.showValidationMessage('Проверьте дату'); return false; }
          return date;
        },
      });
      if (!result.isConfirmed && !result.isDenied) return null;
      return result.isDenied ? '' : result.value;
    }

    // Defer writes until confirmation and reject a stale task index.
    async function openTaskDueDate(idx) {
      const task = items[idx];
      if (!task || task._sectionHeader) return;
      document.querySelectorAll('.task-actions[open]').forEach(menu => { menu.open = false; });
      const dueDate = await chooseTaskDueDate(task._due, task._raw);
      if (dueDate === null) return;
      if (items[idx] !== task) {
        Swal.fire('Задача изменилась', 'Откройте выбор срока заново.', 'warning');
        return;
      }
      applyTaskDueDate(idx, dueDate);
    }

    function applyTaskDueDate(idx, dateVal) {
      const task = items[idx];
      if (!task || task._sectionHeader) return;
      const raw = TaskListOperations.setTaskDueDate(task._raw, dateVal);
      const updated = parseLine(raw);
      updated._ignored = task._ignored;
      items[idx] = updated;
      saveItems();
      render();
      keepTaskVisibleAfterEdit(idx);
    }

    // ── Автокомплит @контекст / +проект в быстром добавлении ──────────────────
    let _acItems = [], _acIdx = -1;

    function initAutocomplete() {
      const inp  = document.getElementById('add-input');
      const drop = document.getElementById('ac-drop');
      if (!inp || !drop) return;
      inp.addEventListener('input', () => _acUpdate(inp, drop));
      inp.addEventListener('keydown', e => {
        if (drop.style.display === 'none') return;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          _acIdx = Math.min(_acIdx + 1, _acItems.length - 1);
          _acRender(drop);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          _acIdx = Math.max(_acIdx - 1, 0);
          _acRender(drop);
        } else if ((e.key === 'Enter' || e.key === 'Tab') && _acIdx >= 0) {
          e.preventDefault();
          e.stopPropagation();
          _acApply(inp, drop, _acItems[_acIdx]);
        } else if (e.key === 'Escape') {
          _acClose(drop);
        }
      });
      document.addEventListener('click', e => {
        if (!inp.contains(e.target) && !drop.contains(e.target)) _acClose(drop);
      });
    }

    function _acCurrentWord(inp) {
      const before = inp.value.slice(0, inp.selectionStart);
      const m = before.match(/[@+#][\w\u0400-\u04FF\-_]*$/);
      if (!m) return null;
      return { word: m[0], start: inp.selectionStart - m[0].length, end: inp.selectionStart };
    }

    function _acUpdate(inp, drop) {
      const cw = _acCurrentWord(inp);
      if (!cw) { _acClose(drop); return; }
      const prefix = cw.word[0];
      const query  = cw.word.slice(1).toLowerCase();
      const tasks = items.filter(t => !t._sectionHeader);
      const source = [...new Set(tasks.flatMap(t => prefix === '@' ? t.contexts || []
        : prefix === '+' ? t.projects || [] : t._hashtags || []))].sort();
      _acItems = source.filter(s => s.toLowerCase().startsWith(query) ||
                                    (query.length > 1 && s.toLowerCase().includes(query)));
      if (!_acItems.length) { _acClose(drop); return; }
      _acIdx = -1;
      _acRender(drop);
      drop.style.display = '';
    }

    function _acRender(drop) {
      drop.innerHTML = _acItems.map((v, i) =>
        `<div class="ac-item${i === _acIdx ? ' selected' : ''}" data-i="${i}">${esc(v)}</div>`
      ).join('');
      drop.querySelectorAll('.ac-item').forEach((el, i) => {
        el.onmousedown = e => {
          e.preventDefault(); // prevent blur
          const inp = document.getElementById('add-input');
          _acApply(inp, drop, _acItems[i]);
        };
      });
    }

    function _acApply(inp, drop, value) {
      const cw = _acCurrentWord(inp);
      if (!cw) return;
      const prefix = inp.value[cw.start];
      const suffix = inp.value.slice(cw.end);
      // Do not eat a following newline: it may separate two captured tasks.
      const separator = !suffix || !/^\s/.test(suffix) ? ' ' : '';
      const newVal = inp.value.slice(0, cw.start) + prefix + value + separator + suffix;
      inp.value = newVal;
      const pos = cw.start + 1 + value.length + separator.length;
      inp.setSelectionRange(pos, pos);
      _acClose(drop);
      inp.focus();
    }

    function _acClose(drop) {
      if (drop) drop.style.display = 'none';
      _acItems = []; _acIdx = -1;
    }

    // На мобильных — сворачиваем фильтры по умолчанию
    if (window.matchMedia('(max-width: 600px)').matches) {
      ['pri-sec', 'ctx-sec', 'proj-sec'].forEach(id =>
        document.getElementById(id)?.classList.add('collapsed')
      );
    }

    function renderAutoContextBanner() {
      const banner = document.getElementById('auto-context-banner');
      const summary = document.getElementById('auto-context-summary');
      if (!banner || !summary || !autoMode) return;
      banner.hidden = false;
      const deviceContext = autoContextState?.contexts?.[0]
        || SorterAutoContext.detectDeviceContext(navigator, window.innerWidth);
      const device = deviceContext === 'ноут' ? 'ПК' : 'телефон';
      const location = autoContextState?.location;
      const place = location === 'home' ? 'дом'
        : location === 'away' ? 'город'
        : location === 'loading' ? 'определяю место'
        : location === 'unset' ? 'дом не задан'
        : 'место недоступно';
      summary.textContent = `${device}, ${place}${autoContextState?.contexts?.length > 1 ? ` (${contextOperator === 'and' ? 'И' : 'ИЛИ'})` : ''}`;
      if (autoContextState?.error) summary.textContent += `. ${autoContextState.error}`;
      const homeHelp = document.getElementById('auto-home-help');
      if (homeHelp) {
        homeHelp.hidden = autoContextState?.location !== 'unset';
        homeHelp.href = SorterRuntime.withMode('/');
      }
    }

    const autoExit = document.getElementById('auto-context-exit');
    if (autoExit) autoExit.onclick = () => {
      window.location.replace(SorterRuntime.withMode(SorterAutoContext.exitAutoUrl(window.location)));
    };

    function updateAutoSearchQuery(force = false) {
      // Geolocation may answer after the user starts typing. Preserve that query.
      if (!autoMode) return;
      autoSearchQuery = SorterAutoContext.buildAutoSearchQuery(ctxF, contextOperator);
      if (autoSearchEdited && !force) return;
      autoSearchEdited = false;
      searchQ = autoSearchQuery;
      const input = document.getElementById('search');
      input.value = searchQ;
    }

    async function initAutoContextMode() {
      if (!autoMode) return;
      const deviceContext = SorterAutoContext.detectDeviceContext(navigator, window.innerWidth);
      ctxF.add(deviceContext);
      autoContextState = { contexts: [deviceContext], location: 'loading', error: null };
      updateAutoSearchQuery();
      renderAutoContextBanner();
      render();

      autoContextState = await SorterAutoContext.resolveAutoContexts({
        storage: localStorage,
        geolocation: navigator.geolocation,
        navigatorLike: navigator,
        viewportWidth: window.innerWidth,
      });
      ctxF.clear();
      autoContextState.contexts.forEach(context => ctxF.add(context));
      updateAutoSearchQuery();
      renderAutoContextBanner();
      render();
    }

    const originalRender = render;
    render = function renderWithAutoContextStatus() {
      originalRender();
      renderAutoContextBanner();
    };

    loadItems();
    initAutoContextMode();
    SorterUnsavedChanges.register('task-editor', () => {
      if (editingIdx < 0) return '';
      const value = document.getElementById('edit-inp-' + editingIdx)?.value ?? editingTempValue;
      return value != null && value.trim() !== items[editingIdx]?._raw ? JSON.stringify([editingIdx, value]) : '';
    });
    SorterUnsavedChanges.register('new-task', () => addInput.value.trim());
    initContextMenu();
    initAutocomplete();
