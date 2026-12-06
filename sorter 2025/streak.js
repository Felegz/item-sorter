// Calendar-day completion counts. The saved todo.txt and archive remain the
// source of truth: an undo removes one completed occurrence from the count.
(function initSorterStreak(root) {
  'use strict';

  const ARCHIVE_KEY = 'streak_archive_counts_v1';
  const OFFLINE_ARCHIVE_KEY = 'streak_offline_archive_counts_v1';
  const MODE_KEY = 'streak_day_mode';
  const DAY_MS = 86_400_000;
  const runtime = root.SorterRuntime;
  let archiveCounts = readCounts(ARCHIVE_KEY);
  let offlineArchiveCounts = readCounts(OFFLINE_ARCHIVE_KEY) || {};
  let archiveFresh = false;
  let archiveRequest = 0;

  function readCounts(key) {
    try {
      const value = JSON.parse(runtime.getItem(key) || 'null');
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const result = {};
      for (const [day, count] of Object.entries(value)) {
        if (dayNumber(day) !== null && Number.isSafeInteger(count) && count > 0) result[day] = count;
      }
      return result;
    } catch (_) { return null; }
  }

  function dayNumber(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const [year, month, date] = day.split('-').map(Number);
    const utc = new Date(Date.UTC(year, month - 1, date));
    if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date) return null;
    return utc.getTime() / DAY_MS;
  }

  function getMode() { return runtime.getItem(MODE_KEY) === 'local' ? 'local' : 'berlin'; }

  // Existing x dates are never moved. Changing the mode can change which day
  // is "today" near midnight and therefore the current streak display.
  function today(now = new Date(), mode = getMode()) {
    if (mode === 'local') return root.TaskListOperations.localIsoDate(now);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now);
    const field = name => parts.find(part => part.type === name)?.value;
    return `${field('year')}-${field('month')}-${field('day')}`;
  }

  function countText(text) {
    const counts = {};
    for (const line of String(text || '').split(/\r?\n/)) {
      if (!/^[xX]\s/.test(line.trim())) continue;
      const task = root.TaskFormat.parseTaskLine(line);
      const day = task.completed && task.completionDate;
      if (dayNumber(day) !== null) counts[day] = (counts[day] || 0) + 1;
    }
    return counts;
  }

  function addCounts(...sources) {
    const counts = {};
    for (const source of sources) {
      for (const [day, count] of Object.entries(source || {})) {
        if (dayNumber(day) !== null && Number.isSafeInteger(count) && count > 0) {
          counts[day] = (counts[day] || 0) + count;
        }
      }
    }
    return counts;
  }

  function calculate(counts, currentDay = today()) {
    const current = dayNumber(currentDay);
    if (current === null) throw new TypeError('Expected a valid YYYY-MM-DD calendar day');
    const completedDays = Object.keys(counts).filter(day => counts[day] > 0)
      .map(dayNumber).filter(day => day !== null && day <= current).sort((a, b) => b - a);
    const latest = completedDays[0];
    const todayCount = counts[currentDay] || 0;
    if (latest === undefined || current - latest > 2) {
      return { days: 0, todayCount, atRisk: false, lastDay: null };
    }
    let first = latest;
    for (const day of completedDays.slice(1)) {
      if (first - day > 2) break; // Two consecutive empty days end the run.
      first = day;
    }
    return { days: latest - first + 1, todayCount,
      atRisk: current - latest === 2, lastDay: latest };
  }

  function current() {
    const counts = addCounts(countText(runtime.getTasks()), archiveCounts, offlineArchiveCounts);
    const tasksPending = !runtime.isDeveloperMode &&
      (runtime.getItem('dbx_last_rev') === null || runtime.getItem('dbx_last_tasks') !== runtime.getTasks());
    return { ...calculate(counts), counts,
      complete: runtime.isDeveloperMode || (archiveFresh && !tasksPending && !Object.keys(offlineArchiveCounts).length),
      tasksPending,
      offlineArchive: Object.keys(offlineArchiveCounts).length > 0 };
  }

  function plural(count, one, few, many) {
    const n = Math.abs(count);
    return n % 10 === 1 && n % 100 !== 11 ? one
      : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;
  }

  function render() {
    const badge = root.document?.getElementById('streak-status');
    if (!badge) return;
    const state = current();
    badge.dataset.quality = state.complete ? 'complete' : 'partial';
    badge.querySelector('.streak-value').textContent = String(state.days);
    const detail = state.atRisk ? 'Сегодня нужно завершить задачу, чтобы сохранить серию'
      : state.todayCount ? `Сегодня сделано: ${state.todayCount}`
      : state.days ? 'Сегодня ещё нет выполненных задач' : 'Заверши задачу, чтобы начать серию';
    const limits = [state.tasksPending && 'правки списка ещё не синхронизированы',
      !archiveFresh && !runtime.isDeveloperMode && 'архив Dropbox ещё не проверен',
      state.offlineArchive && 'есть архив только на этом устройстве'].filter(Boolean);
    badge.title = state.complete ? detail : `${detail}. История может быть неполной: ${limits.join('; ')}.`;
    badge.setAttribute('aria-label', `Серия: ${state.days} ${plural(state.days, 'день', 'дня', 'дней')}. ${badge.title}`);
  }

  async function refreshArchive() {
    const request = ++archiveRequest;
    if (runtime.isDeveloperMode) { archiveCounts = {}; archiveFresh = true; render(); return; }
    if (typeof root.getToken !== 'function' || !root.getToken()
      || typeof root.dbxReadComparisonFile !== 'function') { archiveFresh = false; render(); return; }
    try {
      const archive = await root.dbxReadComparisonFile('/archive.txt');
      if (request !== archiveRequest) return;
      archiveCounts = countText(archive.text);
      runtime.setItem(ARCHIVE_KEY, JSON.stringify(archiveCounts));
      archiveFresh = true;
    } catch (error) {
      if (request !== archiveRequest) return;
      archiveFresh = false;
      console.warn('Streak: archive unavailable', error);
    }
    render();
  }

  // Called only after archive write/download and local list removal succeeded.
  // A later Dropbox read replaces the optimistic cloud cache with its true data.
  function recordArchived(lines, cloud) {
    if (cloud) {
      archiveRequest++; // Ignore a download that started before the append.
      archiveCounts = addCounts(archiveCounts, countText(lines.join('\n')));
      runtime.setItem(ARCHIVE_KEY, JSON.stringify(archiveCounts));
      archiveFresh = false;
      refreshArchive();
    } else {
      offlineArchiveCounts = addCounts(offlineArchiveCounts, countText(lines.join('\n')));
      runtime.setItem(OFFLINE_ARCHIVE_KEY, JSON.stringify(offlineArchiveCounts));
    }
    render();
  }

  function setMode(mode) {
    if (mode !== 'berlin' && mode !== 'local') throw new TypeError('Unknown streak day mode');
    runtime.setItem(MODE_KEY, mode);
    render();
  }

  root.SorterStreak = Object.freeze({ today, getMode, setMode, countText, calculate,
    current, render, refreshArchive, recordArchived });

  root.document?.addEventListener('DOMContentLoaded', () => {
    const select = root.document.getElementById('streak-day-mode');
    if (!select) return;
    select.value = getMode();
    select.addEventListener('change', () => setMode(select.value));
    render();
    refreshArchive();
    root.document.addEventListener('visibilitychange', () => {
      if (!root.document.hidden) { render(); refreshArchive(); }
    });
    root.addEventListener('storage', event => {
      if ([runtime.storageKey('tasks'), runtime.storageKey(MODE_KEY),
        runtime.storageKey(ARCHIVE_KEY), runtime.storageKey(OFFLINE_ARCHIVE_KEY)].includes(event.key)) {
        if (event.key === runtime.storageKey(MODE_KEY)) select.value = getMode();
        if (event.key === runtime.storageKey(ARCHIVE_KEY)) { archiveCounts = readCounts(ARCHIVE_KEY); archiveFresh = false; }
        if (event.key === runtime.storageKey(OFFLINE_ARCHIVE_KEY)) offlineArchiveCounts = readCounts(OFFLINE_ARCHIVE_KEY) || {};
        render();
      }
    });
    root.setInterval(render, 60_000); // Update the streak when the calendar day rolls over.
  });
})(window);
