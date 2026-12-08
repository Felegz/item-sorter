/* Version comparison and explicit merge decisions. Text equality is not task
 * identity: never infer a rename/deletion from an unmatched line. No I/O here. */
(function (root) {
  function entries(text) {
    return parseTaskDocument(text).entries.filter(entry => entry.kind === 'task');
  }

  function buckets(rows, key) {
    const result = new Map();
    rows.forEach((row, index) => {
      const value = key(row);
      if (!result.has(value)) result.set(value, []);
      result.get(value).push(index);
    });
    return result;
  }

  function compare(local, cloud, baseline = null, archive = null) {
    const left = entries(local), right = entries(cloud);
    const unmatched = new Map(right.map((row, index) => [index, row]));
    const byText = buckets(right, row => row.line);
    const pairs = [], onlyLocal = [];
    left.forEach((row, index) => {
      const candidates = (byText.get(row.line) || []).filter(i => unmatched.has(i));
      // Prefer the same section for duplicate text, then consume one occurrence.
      const sameSection = candidates.find(i => right[i].listName === row.listName);
      const other = sameSection ?? candidates[0];
      if (other === undefined) onlyLocal.push({ ...row, index });
      else {
        unmatched.delete(other);
        pairs.push({ local: row, cloud: right[other], left: index, right: other });
      }
    });
    const completed = row => /^[xX]\s+/.test(row.line);
    const baselineRows = baseline === null ? [] : entries(baseline);
    const baselineByTask = buckets(baselineRows, row => archiveKey(row.line));
    const pairedByTask = buckets(pairs, pair => archiveKey(pair.local.line));
    const completionChanges = [];
    const matchedLocal = new Set();
    const available = new Map();
    for (const [key, indices] of baselineByTask) {
      // Two identical baseline tasks have no stable IDs. A completion on one
      // side cannot identify which occurrence changed, so leave both for review.
      if (indices.length === 1 && !pairedByTask.get(key)?.length) available.set(key, 1);
    }
    for (const row of onlyLocal) {
      const key = archiveKey(row.line);
      if (!available.get(key)) continue;
      const candidates = [...unmatched].filter(([, other]) => archiveKey(other.line) === key && completed(other) !== completed(row));
      const match = candidates.find(([, other]) => other.listName === row.listName) || candidates[0];
      if (!match) continue;
      const [rightIndex, cloudRow] = match;
      unmatched.delete(rightIndex);
      matchedLocal.add(row.index);
      available.set(key, available.get(key) - 1);
      completionChanges.push({ local: row, cloud: cloudRow, left: row.index, right: rightIndex,
        baselineCompleted: completed(baselineRows[baselineByTask.get(key)[0]]) });
    }
    const remainingLocal = onlyLocal.filter(row => !matchedLocal.has(row.index));
    const onlyCloud = [...unmatched].map(([index, row]) => ({ ...row, index }));
    const possibleCompletions = remainingLocal.some(row => onlyCloud.some(other =>
      archiveKey(other.line) === archiveKey(row.line) && completed(other) !== completed(row)));
    const common = buckets(pairs, pair => pair.local.line);
    const old = baseline === null ? null : buckets(entries(baseline), row => row.line);
    const archived = archive === null ? null : buckets(entries(archive), row => archiveKey(row.line));
    // Archive is a bounded-count hint, not evidence that this exact task was archived.
    for (const rows of [remainingLocal, onlyCloud]) {
      const seen = new Map(), archiveSeen = new Map();
      rows.forEach(row => {
        const occurrence = (seen.get(row.line) || 0) + 1;
        seen.set(row.line, occurrence);
        const commonCount = common.get(row.line)?.length || 0;
        row.inBaseline = old === null ? null : (old.get(row.line)?.length || 0) >= commonCount + occurrence;
        const key = archiveKey(row.line);
        const archiveOccurrence = (archiveSeen.get(key) || 0) + 1;
        archiveSeen.set(key, archiveOccurrence);
        row.archiveMatch = archived !== null && (archived.get(key)?.length || 0) >= archiveOccurrence;
      });
    }
    const moved = pairs.filter(pair => pair.local.listName !== pair.cloud.listName);
    // Compare relative order of shared occurrences, not absolute indices shifted by additions.
    const reordered = pairs.some((pair, index) => index && pair.right < pairs[index - 1].right);
    const markers = text => parseTaskDocument(text).entries.filter(row => row.kind === 'marker').map(row => row.line);
    return { onlyLocal: remainingLocal, onlyCloud, completionChanges, possibleCompletions,
      moved, reordered, shared: pairs.length,
      markersChanged: JSON.stringify(markers(local)) !== JSON.stringify(markers(cloud)),
      identical: local === cloud, baselineAvailable: baseline !== null, archiveAvailable: archive !== null,
      local, cloud, baseline, archive, pairs };
  }

  // Remove only the completion prefix/date for a possible archive match.
  // Preserve priority, creation date, due date, tags, and every other character.
  function archiveKey(line) { return line.replace(/^[xX]\s+(?:\d{4}-\d{2}-\d{2}\s+)?/, ''); }

  // Merge changes relative to the last shared document, not differences between
  // the two final documents. A one-sided replacement has the same result whether
  // it was a text edit or a deliberate delete followed by an addition.
  function documentLines(text) {
    const document = parseTaskDocument(text);
    if (document.entries.filter(row => row.kind === 'marker' && row.listName === 'ignored').length > 1) {
      throw new Error('В одной версии несколько ignored-блоков. Объединение остановлено.');
    }
    return document.entries.map(row => row.line);
  }

  function diffHunks(base, side) {
    // The usual task list is small. A very large list uses the existing manual
    // resolver rather than allocating an unbounded comparison matrix.
    if ((base.length + 1) * (side.length + 1) > 4000000) return null;
    const anchor = line => MARKERS.isAnyMarker(line) ? line : archiveKey(line);
    const sameAnchor = (left, right) => left === right || (anchor(left) === anchor(right)
      && !MARKERS.isAnyMarker(left) && !MARKERS.isAnyMarker(right));
    const lengths = Array.from({ length: base.length + 1 }, () => new Int32Array(side.length + 1));
    for (let i = base.length - 1; i >= 0; i--) {
      for (let j = side.length - 1; j >= 0; j--) {
        lengths[i][j] = sameAnchor(base[i], side[j]) ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
      }
    }
    const matches = [];
    for (let i = 0, j = 0; i < base.length && j < side.length;) {
      if (sameAnchor(base[i], side[j])) { matches.push([i, j]); i++; j++; }
      else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
      else j++;
    }
    // If an exact old occurrence survived but could not be aligned, tasks may
    // have moved. Treat that as uncertain instead of re-adding a moved task.
    const matched = buckets(matches.filter(([i, j]) => base[i] === side[j]), pair => base[pair[0]]);
    const baseCounts = buckets(base, value => value);
    const sideCounts = buckets(side, value => value);
    if ([...baseCounts].some(([line, positions]) =>
      (matched.get(line)?.length || 0) < Math.min(positions.length, sideCounts.get(line)?.length || 0))) return null;
    const identities = buckets(base, anchor);
    if (matches.some(([i, j]) => base[i] !== side[j] && identities.get(anchor(base[i])).length > 1)) return null;
    matches.push([base.length, side.length]);
    const hunks = [];
    let b = 0, s = 0;
    for (const [nextB, nextS] of matches) {
      if (nextB > b || nextS > s) hunks.push({ start: b, end: nextB, lines: side.slice(s, nextS) });
      if (nextB < base.length && base[nextB] !== side[nextS]) {
        hunks.push({ start: nextB, end: nextB + 1, lines: [side[nextS]] });
      }
      b = nextB + 1;
      s = nextS + 1;
    }
    return hunks;
  }

  function overlapping(a, b) {
    if (a.start === a.end && b.start === b.end) return a.start === b.start;
    if (a.start === a.end) return b.start < a.start && a.start < b.end;
    if (b.start === b.end) return a.start < b.start && b.start < a.end;
    return a.start < b.end && b.start < a.end;
  }

  function applyHunks(base, start, end, hunks) {
    const result = [];
    let cursor = start;
    for (const hunk of hunks) {
      result.push(...base.slice(cursor, hunk.start), ...hunk.lines);
      cursor = hunk.end;
    }
    result.push(...base.slice(cursor, end));
    return result;
  }

  function sameLines(a, b) { return a.length === b.length && a.every((line, index) => line === b[index]); }
  function isDone(line) { return /^[xX]\s+/.test(line); }
  function taskLines(lines) { return lines.filter(line => !MARKERS.isAnyMarker(line)); }
  // This heuristic labels the preview only. It never decides whether a task
  // survives: the three-way patch already determined the exact output text.
  function looksLikeTextEdit(oldLine, newLine) {
    const words = line => new Set((archiveKey(line).replace(/^\([A-Z]\)\s*/i, '')
      .replace(/^\d{4}-\d{2}-\d{2}\s*/, '').toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []));
    const before = words(oldLine), after = words(newLine);
    if (!before.size || !after.size) return false;
    const shared = [...before].filter(word => after.has(word)).length;
    return shared > 0 && shared / Math.min(before.size, after.size) >= 0.6;
  }

  function combinedCompletion(base, local, cloud) {
    if (base.length !== 1 || local.length !== 1 || cloud.length !== 1
      || [base[0], local[0], cloud[0]].some(line => MARKERS.isAnyMarker(line))) return null;
    const old = base[0], left = local[0], right = cloud[0];
    const leftStatusOnly = archiveKey(left) === archiveKey(old) && isDone(left) !== isDone(old);
    const rightStatusOnly = archiveKey(right) === archiveKey(old) && isDone(right) !== isDone(old);
    if (leftStatusOnly === rightStatusOnly) return null;
    const statusLine = leftStatusOnly ? left : right;
    const editedLine = leftStatusOnly ? right : left;
    if (isDone(editedLine) !== isDone(old)) return null;
    const editedBody = archiveKey(editedLine);
    const prefix = statusLine.slice(0, statusLine.length - archiveKey(statusLine).length);
    return [isDone(statusLine) ? prefix + editedBody : editedBody];
  }

  function threeWayPlan(diff) {
    if (diff.baseline === null) return null;
    const base = documentLines(diff.baseline);
    const local = documentLines(diff.local);
    const cloud = documentLines(diff.cloud);
    const localHunks = diffHunks(base, local), cloudHunks = diffHunks(base, cloud);
    if (!localHunks || !cloudHunks) return null;
    const duplicates = new Set([...buckets(base.filter(line => !MARKERS.isAnyMarker(line)), archiveKey)]
      .filter(([, positions]) => positions.length > 1).map(([key]) => key));
    if ([...localHunks, ...cloudHunks].some(hunk => base.slice(hunk.start, hunk.end)
      .some(line => !MARKERS.isAnyMarker(line) && duplicates.has(archiveKey(line))))) return null;
    const changes = [...localHunks.map(hunk => ({ ...hunk, side: 'local' })),
      ...cloudHunks.map(hunk => ({ ...hunk, side: 'cloud' }))]
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const groups = [];
    for (const change of changes) {
      const last = groups[groups.length - 1];
      if (last && last.hunks.some(hunk => overlapping(hunk, change))) {
        last.hunks.push(change);
        last.start = Math.min(last.start, change.start);
        last.end = Math.max(last.end, change.end);
      } else groups.push({ start: change.start, end: change.end, hunks: [change] });
    }
    const conflicts = [];
    groups.forEach((group, index) => {
      const own = group.hunks.filter(hunk => hunk.side === 'local');
      const remote = group.hunks.filter(hunk => hunk.side === 'cloud');
      group.base = base.slice(group.start, group.end);
      group.local = applyHunks(base, group.start, group.end, own);
      group.cloud = applyHunks(base, group.start, group.end, remote);
      if (!own.length) group.proposed = group.cloud;
      else if (!remote.length) group.proposed = group.local;
      else if (group.start === group.end && group.hunks.every(hunk => hunk.start === hunk.end)) {
        // Independent additions at the same boundary are separate occurrences.
        group.proposed = [...group.local, ...group.cloud];
      } else if (sameLines(group.local, group.cloud)) group.proposed = group.local;
      else group.proposed = combinedCompletion(group.base, group.local, group.cloud);
      // An absent task may be an intentional deletion or a stale copy. A new
      // task inserted at the same place can share the diff hunk with deletion.
      const removesSharedTask = group.proposed && describeChanges([
        { before: group.base, after: group.proposed },
      ]).summary.removed > 0;
      const unchangedSide = sameLines(group.local, group.base) ? 'local'
        : sameLines(group.cloud, group.base) ? 'cloud' : null;
      if (removesSharedTask && unchangedSide && ![...group.local, ...group.cloud]
        .some(line => MARKERS.isAnyMarker(line))) {
        group.proposed = null;
        group.deletionChoice = true;
        group.deletionKeep = taskLines(group.local).length && taskLines(group.cloud).length
          ? 'both' : unchangedSide;
        group.deletionDrop = unchangedSide === 'local' ? 'cloud' : 'local';
      }
      if (!group.proposed) { group.id = `conflict:${index}`; conflicts.push(group); }
    });
    return { base, groups, conflicts, local: diff.local, cloud: diff.cloud, diff };
  }

  function finalizeThreeWay(plan, decisions = {}) {
    const allowed = new Set(plan.conflicts.map(group => group.id));
    for (const id of Object.keys(decisions)) if (!allowed.has(id)) throw new Error('Неизвестное решение по задаче.');
    const lines = [], changes = [];
    let cursor = 0;
    for (const group of plan.groups) {
      lines.push(...plan.base.slice(cursor, group.start));
      const decision = group.proposed ? null : decisions[group.id];
      if (!group.proposed && !['local', 'cloud', 'both'].includes(decision)) {
        throw new Error('Выберите, что оставить в списке.');
      }
      if (decision === 'both' && [...group.local, ...group.cloud].some(line => MARKERS.isAnyMarker(line))) {
        throw new Error('Нельзя оставить два разных заголовка раздела.');
      }
      const chosen = group.proposed || (decision === 'local' ? group.local
        : decision === 'cloud' ? group.cloud : [...group.local, ...group.cloud]);
      lines.push(...chosen);
      changes.push({ before: group.base, after: chosen });
      cursor = group.end;
    }
    lines.push(...plan.base.slice(cursor));
    const text = formatTaskList(lines);
    documentLines(text); // Validate section markers before offering a write.
    const { summary, details } = describeChanges(changes);
    return { kind: 'merge', text, archiveLines: [], archivedLines: [], excludedLines: [], summary, details };
  }

  function describeChanges(changes) {
    const summary = { added: 0, removed: 0, completed: 0, reopened: 0, edited: 0, other: 0 };
    const details = [];
    for (const change of changes) {
      const old = taskLines(change.before), next = taskLines(change.after);
      if (sameLines(old, next)) continue;
      let kind;
      if (!old.length) { kind = 'added'; summary.added += next.length; }
      else if (!next.length) { kind = 'removed'; summary.removed += old.length; }
      else if (old.length === 1 && next.length === 1) {
        if (archiveKey(old[0]) === archiveKey(next[0]) && isDone(old[0]) !== isDone(next[0])) {
          kind = isDone(next[0]) ? 'completed' : 'reopened';
        } else if (looksLikeTextEdit(old[0], next[0])) {
          kind = 'edited';
          if (isDone(old[0]) !== isDone(next[0])) {
            const statusKind = isDone(next[0]) ? 'completed' : 'reopened';
            summary[statusKind]++;
            details.push({ kind: statusKind, before: old, after: next });
          }
        }
        else {
          summary.removed++;
          summary.added++;
          details.push({ kind: 'removed', before: old, after: [] },
            { kind: 'added', before: [], after: next });
          continue;
        }
        summary[kind]++;
      } else { kind = 'other'; summary.other++; }
      details.push({ kind, before: old, after: next });
    }
    return { summary, details };
  }

  // This comparison is for display only. It never pairs tasks or changes the merge.
  const escape = value => TaskFormat.escapeHtml(value);
  const tokenize = text => String(text).match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\s]/gu) || [];

  // Myers' shortest edit path. Its cost follows the number of changed tokens,
  // so a long task with two small edits still gets precise highlighting.
  function matchWords(left, right) {
    let frontier = new Map([[1, 0]]);
    const trace = [];
    const previousDiagonal = (path, k, distance) => k === -distance
      || (k !== distance && path.get(k - 1) < path.get(k + 1)) ? k + 1 : k - 1;
    for (let distance = 0; distance <= Math.min(left.length + right.length, 128); distance++) {
      trace.push(frontier);
      const next = new Map();
      for (let k = -distance; k <= distance; k += 2) {
        const previous = previousDiagonal(frontier, k, distance);
        let x = frontier.get(previous) + Number(previous < k), y = x - k;
        while (x < left.length && y < right.length && left[x] === right[y]) { x++; y++; }
        next.set(k, x);
        if (x < left.length || y < right.length) continue;

        const matches = [];
        for (let step = distance; step >= 0; step--) {
          const path = trace[step];
          const diagonal = previousDiagonal(path, x - y, step);
          const fromX = path.get(diagonal), fromY = fromX - diagonal;
          while (x > fromX && y > fromY) matches.push([--x, --y]);
          x = fromX;
          y = fromY;
        }
        return matches.reverse();
      }
      frontier = next;
    }
    return [];
  }

  function wordChanges(before, after) {
    const left = tokenize(before), right = tokenize(after);
    const pieces = [];
    function push(kind, text) {
      if (!text) return;
      const last = pieces[pieces.length - 1];
      if (last?.kind === kind) last.text += text;
      else pieces.push({ kind, text });
    }
    let start = 0, endLeft = left.length, endRight = right.length;
    while (start < endLeft && start < endRight && left[start] === right[start]) start++;
    while (endLeft > start && endRight > start && left[endLeft - 1] === right[endRight - 1]) {
      endLeft--;
      endRight--;
    }
    push('same', left.slice(0, start).join(''));
    const oldMiddle = left.slice(start, endLeft), newMiddle = right.slice(start, endRight);
    // A very large rewrite becomes one replacement. Exact text is still
    // available in the expanded comparison.
    const matches = oldMiddle.length && newMiddle.length ? matchWords(oldMiddle, newMiddle) : [];
    let i = 0, j = 0;
    for (const [x, y] of matches) {
      push('removed', oldMiddle.slice(i, x).join(''));
      push('added', newMiddle.slice(j, y).join(''));
      push('same', oldMiddle[x]);
      i = x + 1;
      j = y + 1;
    }
    push('removed', oldMiddle.slice(i).join(''));
    push('added', newMiddle.slice(j).join(''));
    push('same', left.slice(endLeft).join(''));
    return pieces;
  }

  function excerpt(value, limit = 110) {
    if (value.length <= limit) return value;
    const start = value.slice(0, limit);
    return (start.replace(/\s+\S*$/u, '') || start).trimEnd() + '…';
  }

  function renderWordChanges(pieces, compact = true, labels = ['Убрано', 'Добавлено']) {
    return pieces.map(({ kind, text }, index) => {
      if (kind === 'same') {
        if (!compact || text.length <= 64) return escape(text);
        const head = index > 0 ? text.slice(0, 27) : '';
        const tail = index < pieces.length - 1 ? text.slice(-27) : '';
        return escape(head + '…' + tail);
      }
      const label = labels[kind === 'removed' ? 0 : 1];
      const value = /^\s+$/.test(text)
        ? text.replaceAll(' ', '␣').replaceAll('\t', '⇥').replaceAll('\n', '↵') : text;
      const tag = kind === 'removed' ? 'del' : 'ins';
      const gap = kind === 'added' && pieces[index - 1]?.kind === 'removed' ? ' ' : '';
      return `${gap}<${tag} title="${label}"><span class="conflict-sr">${label}: </span>${escape(compact ? excerpt(value, 120) : value)}</${tag}>`;
    }).join('');
  }

  function taskTitle(line) {
    const task = TaskFormat.parseTaskLine(line);
    return task.text || task.raw;
  }

  function taskPreview(line, force = false) {
    const title = taskTitle(line);
    return `<div class="conflict-task">${escape(excerpt(title))}</div>${force || line !== title || title.length > 110
      ? `<details class="conflict-detail"><summary>Вся задача</summary><div class="conflict-task">${escape(line)}</div></details>` : ''}`;
  }

  function fieldDate(value) {
    if (!value) return 'Нет даты';
    const date = TaskFormat.parseIsoDateLocal(value);
    return date && !Number.isNaN(date.valueOf())
      ? new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
      : value;
  }

  function renderTaskChange(before, after, sides) {
    const old = TaskFormat.parseTaskLine(before), next = TaskFormat.parseTaskLine(after);
    const raw = wordChanges(before, after);
    const text = old.text !== next.text ? wordChanges(old.text, next.text) : null;
    const labels = sides || ['Убрано', 'Добавлено'];
    const notes = [];
    const field = (label, a, b) => {
      if (a !== b) notes.push(`<div><span>${label}</span> ${renderWordChanges([
        { kind: 'removed', text: a }, { kind: 'added', text: b },
      ], true, labels)}</div>`);
    };
    field('Статус', old.completed ? 'Сделано' : 'В работе', next.completed ? 'Сделано' : 'В работе');
    for (const [key, label] of [['dueDate', 'Срок'], ['thresholdDate', 'Отложено до'],
      ['creationDate', 'Создано'], ['completionDate', 'Дата выполнения']]) {
      if (!sides && key === 'completionDate' && old.completed !== next.completed) continue;
      if (old[key] !== next[key]) field(label, fieldDate(old[key]), fieldDate(next[key]));
    }
    field('Приоритет', old.priority || 'Без приоритета', next.priority || 'Без приоритета');
    for (const [key, prefix, label] of [['projects', '+', 'Проект'], ['contexts', '@', 'Контекст'],
      ['hashtags', '#', 'Хештег']]) {
      const parts = [
        ...old[key].filter(value => !next[key].includes(value)).map(value => ({ kind: 'removed', text: prefix + value })),
        ...next[key].filter(value => !old[key].includes(value)).map(value => ({ kind: 'added', text: prefix + value })),
      ];
      if (parts.length) notes.push(`<div><span>${label}</span> ${parts.map(part => renderWordChanges([part], true, labels)).join(' ')}</div>`);
    }
    for (const [key, label] of [['source', 'Исходная задача'], ['goal', 'Цель'], ['difficulty', 'Что мешает'],
      ['advice', 'Совет'], ['unparsed', 'Примечание']]) {
      if (old[key] !== next[key]) notes.push(`<div><span>${label}</span> ${renderWordChanges(wordChanges(old[key] || '', next[key] || ''), true, labels)}</div>`);
    }
    const rawOnly = !text && !notes.length;
    return `<div class="conflict-task conflict-words">${text || rawOnly
      ? renderWordChanges(text || raw, true, labels) : escape(excerpt(taskTitle(after)))}</div>
      ${notes.length ? `<div class="conflict-fields">${notes.join('')}</div>` : ''}
      <details class="conflict-detail"><summary>Полное сравнение</summary>
      <div class="conflict-task conflict-words">${renderWordChanges(raw, false, labels)}</div></details>`;
  }

  function renderRows(lines) {
    return `<ul class="conflict-items">${lines.map(line => `<li>${MARKERS.isAnyMarker(line)
      ? escape(line) : taskPreview(line)}</li>`).join('')}</ul>`;
  }

  // Diff blocks can mix line edits with new tasks. Show a likely text edit
  // only when each side has a single candidate; this is never used for saving.
  function pairSimilarRows(old, next) {
    if (old.length * next.length > 576) return [];
    const candidates = old.map(before => next.map((after, index) => {
      if (MARKERS.isAnyMarker(before) || MARKERS.isAnyMarker(after)) return -1;
      const a = TaskFormat.parseTaskLine(before), b = TaskFormat.parseTaskLine(after);
      if (a.creationDate && b.creationDate && a.creationDate !== b.creationDate) return -1;
      return looksLikeTextEdit(before, after) ? index : -1;
    }).filter(index => index !== -1));
    const counts = buckets(candidates.flat(), index => index);
    return candidates.flatMap((indices, index) =>
      indices.length === 1 && counts.get(indices[0]).length === 1 ? [[index, indices[0]]] : []);
  }

  function renderChange(before, after, sides) {
    if (before.length === 1 && after.length === 1) {
      if (!MARKERS.isAnyMarker(before[0]) && !MARKERS.isAnyMarker(after[0])) {
        return renderTaskChange(before[0], after[0], sides);
      }
      const pieces = wordChanges(before[0], after[0]);
      return `<div class="conflict-task conflict-words">${renderWordChanges(pieces, true, sides)}</div>
        ${Math.max(before[0].length, after[0].length) > 64
          ? `<details class="conflict-detail"><summary>Полное сравнение</summary>
            <div class="conflict-task conflict-words">${renderWordChanges(pieces, false, sides)}</div></details>` : ''}`;
    }
    // Cancel unchanged occurrences one at a time. Identical tasks can be copies.
    const oldCounts = buckets(before, value => value);
    const newCounts = buckets(after, value => value);
    function unmatched(lines, counts) {
      return lines.filter(line => {
        const positions = counts.get(line);
        if (!positions?.length) return true;
        positions.pop();
        return false;
      });
    }
    const old = unmatched(before, newCounts), next = unmatched(after, oldCounts);
    const pairs = pairSimilarRows(old, next);
    const pairedOld = new Set(pairs.map(([i]) => i)), pairedNext = new Set(pairs.map(([, j]) => j));
    const missing = old.filter((_, i) => !pairedOld.has(i));
    const added = next.filter((_, j) => !pairedNext.has(j));
    return `${pairs.length ? `<p><strong>Задачи с похожим текстом</strong></p>
        ${sides ? sideKey() : ''}
        <ul class="conflict-items">${pairs.map(([i, j]) => `<li>${renderTaskChange(old[i], next[j], sides)}</li>`).join('')}</ul>` : ''}
      ${missing.length ? `<p><strong>${sides?.[0] || 'Уйдут из списка'} (${missing.length})</strong></p>${renderRows(missing)}` : ''}
      ${added.length ? `<p><strong>${sides?.[1] || 'Добавятся в список'} (${added.length})</strong></p>${renderRows(added)}` : ''}
      ${!old.length && !next.length ? '<p>Изменился порядок задач.</p>' : ''}`;
  }

  function renderThreeWay(plan, versionsHtml = '') {
    const automatic = plan.groups.filter(group => group.proposed && !sameLines(group.base, group.proposed));
    // Both choices preserve the new rows in a block with a possible removal.
    const assured = plan.conflicts.filter(group => group.deletionChoice && group.deletionKeep === 'both')
      .map(group => group[group.deletionDrop]);
    const sections = { added: [], done: [], changed: [], shortened: [], removed: [] };
    for (const { base, proposed } of automatic) {
      if (!base.length && !proposed.some(line => MARKERS.isAnyMarker(line))) {
        sections.added.push(...proposed.map(line => taskPreview(line)));
      }
      else if (!proposed.length) sections.removed.push(renderChange(base, proposed));
      else if (base.length === 1 && proposed.length === 1
        && isDone(proposed[0]) && !isDone(base[0]) && archiveKey(proposed[0]) === base[0]) {
        sections.done.push(taskPreview(proposed[0]));
      } else {
        const cutsText = base.length === 1 && proposed.length === 1
          && ![base[0], proposed[0]].some(line => MARKERS.isAnyMarker(line))
          && wordChanges(taskTitle(base[0]), taskTitle(proposed[0]))
            .some(piece => piece.kind === 'removed' && /\S/u.test(piece.text));
        sections[cutsText ? 'shortened' : 'changed'].push(renderChange(base, proposed));
      }
    }
    assured.forEach(lines => sections.added.push(...taskLines(lines).map(line => taskPreview(line))));
    const section = (title, rows, open = false) => rows.length ? `<details class="conflict-group"${open ? ' open' : ''}>
      <summary>${title}</summary><ul>${rows.map(row => `<li>${row}</li>`).join('')}</ul></details>` : '';
    const simple = (id, label, rows) => rows.length
      ? `<details id="${id}" class="conflict-group"><summary><strong>${rows.length}</strong> ${label}</summary>
          <ul>${rows.map(row => `<li>${row}</li>`).join('')}</ul></details>` : '';
    const conflictRows = plan.conflicts.map(item => item.deletionChoice
      ? `<li>${taskLines(item.base).map(line => taskPreview(line)).join('')}
      <p class="conflict-help">${item.deletionDrop === 'cloud' ? 'Есть на устройстве, нет в облаке.' : 'Есть в облаке, нет на устройстве.'}</p>
      ${choices(item, 'Что сделать с этой задачей?', [
        [item.deletionKeep, 'Оставить в списке'], [item.deletionDrop, 'Убрать из списка'],
      ])}</li>`
      : `<li>${renderSides(item.local, item.cloud)}
      ${choices(item, 'Какой вариант сохранить?', [['local', 'С устройства'], ['cloud', 'Из облака'],
        ...([...item.local, ...item.cloud].some(line => MARKERS.isAnyMarker(line)) ? [] : [['both', 'Оба варианта']])])}</li>`
    ).join('');
    const archiveMatches = plan.diff.onlyLocal.concat(plan.diff.onlyCloud).filter(row => row.archiveMatch);
    return `<div class="conflict-diff">
      ${sections.added.length || sections.done.length ? `<div class="conflict-overview">
        ${simple('conflict-added', newTaskLabel(sections.added.length), sections.added)}
        ${simple('conflict-done', 'сделано', sections.done)}
      </div>` : ''}
      ${conflictRows ? `<section class="conflict-decision" aria-labelledby="conflict-decision-title">
        <h3 id="conflict-decision-title">${plan.conflicts.length === 1 ? 'Нужен один выбор' : `Что нужно решить (${plan.conflicts.length})`}</h3>
        <ul class="merge-rows">${conflictRows}</ul></section>` : ''}
      ${section('Уйдут из списка', sections.removed, true)}
      ${section(`Что убрали или заменили в тексте (${sections.shortened.length})`, sections.shortened, sections.shortened.length <= 2)}
      ${section(`Остальные правки (${sections.changed.length})`, sections.changed, !sections.shortened.length && sections.changed.length === 1)}
      ${!automatic.length && !conflictRows && !assured.length ? '<p>Задачи совпадают.</p>' : ''}
      ${archiveMatches.length || !plan.diff.archiveAvailable || versionsHtml
        ? `<details class="conflict-group"><summary>О версиях и архиве</summary>${versionsHtml}
          <p>${!plan.diff.archiveAvailable ? 'Архив недоступен.' : archiveMatches.length
            ? 'Есть совпадение в архиве. Это может быть другая задача с таким же текстом.'
            : 'Архив проверен. Совпадений нет.'}</p></details>` : ''}
    </div>`;
  }

  function choices(item, question, options) {
    return `<fieldset class="conflict-choices"><legend>${question}</legend>${options.map(([value, label]) =>
      `<label><input type="radio" name="${item.id}" data-threeway-id="${item.id}" value="${value}"> <span>${label}</span></label>`
    ).join('')}</fieldset>`;
  }

  function sideKey() {
    return '<p class="conflict-key"><del>На устройстве</del> <ins>В облаке</ins></p>';
  }

  function renderSides(local, cloud) {
    const left = local.length === 1 && cloud.length === 1;
    return `${left ? sideKey() : ''}
      ${renderChange(local, cloud, ['На устройстве', 'В облаке'])}`;
  }

  const labels = { inboxUnsorted: 'INBOX UNSORTED', inboxSorted: 'INBOX SORTED',
    sorted: 'SORTED', partiallySorted: 'PARTIALLY SORTED', ignored: 'IGNORED TASKS' };
  const recordForms = { one: 'запись', few: 'записи', many: 'записей', other: 'записи' };
  const pluralRules = new Intl.PluralRules('ru');
  const recordCount = n => `${n} ${recordForms[pluralRules.select(n)]}`;
  const newTaskLabel = n => ({ one: 'новая задача', few: 'новые задачи', many: 'новых задач' })[pluralRules.select(n)];
  function render(result) {
    const row = item => `<li>${taskPreview(item.line)}
      ${item.archiveMatch ? '<small>Есть совпадение в архиве.</small>' : ''}</li>`;
    const group = (title, rows, consequence) => rows.length ? `<details class="conflict-group">
      <summary>${title} (${rows.length})</summary><p>${consequence}</p><ul>${rows.map(row).join('')}</ul></details>` : '';
    const moves = result.moved.map(pair => `<li>${taskPreview(pair.local.line)}
      <small>На устройстве: ${labels[pair.local.listName]}. В облаке: ${labels[pair.cloud.listName]}.</small></li>`).join('');
    const completions = result.completionChanges.map(pair => `<li>${renderTaskChange(pair.local.line, pair.cloud.line,
      ['На устройстве', 'В облаке'])}</li>`).join('');
    const order = [];
    let highest = null;
    for (const pair of result.pairs) {
      if (highest && pair.right < highest.right) order.push(`<li>${taskPreview(pair.local.line)}
        <small>В облаке эта задача стоит выше «${escape(excerpt(taskTitle(highest.local.line), 65))}».</small></li>`);
      else highest = pair;
    }
    const markers = text => parseTaskDocument(text).entries.filter(row => row.kind === 'marker');
    const localMarkers = markers(result.local), cloudMarkers = markers(result.cloud);
    const markerChanges = [...new Set([...localMarkers, ...cloudMarkers].map(row => row.listName))].map(name => {
      const local = localMarkers.filter(row => row.listName === name).map(row => row.line);
      const cloud = cloudMarkers.filter(row => row.listName === name).map(row => row.line);
      return sameLines(local, cloud) ? '' : `<li>${renderSides(local, cloud)}</li>`;
    }).join('');
    return `<div class="conflict-diff">
      ${group('Только на устройстве', result.onlyLocal, 'При выборе облака этих задач не будет в списке.')}
      ${group('Только в облаке', result.onlyCloud, 'При выборе устройства этих задач не будет в списке.')}
      ${completions ? `<details class="conflict-group"><summary>Статус выполнения различается (${result.completionChanges.length})</summary>
        ${sideKey()}<ul>${completions}</ul></details>` : ''}
      ${moves ? `<details class="conflict-group"><summary>Задачи в разных разделах</summary><ul>${moves}</ul></details>` : ''}
      ${order.length ? `<details class="conflict-group"><summary>Разный порядок задач</summary><ul>${order.join('')}</ul></details>` : ''}
      ${markerChanges ? `<details class="conflict-group"><summary>Различия в заголовках разделов</summary><ul>${markerChanges}</ul></details>` : ''}
      ${!result.identical && !result.onlyLocal.length && !result.onlyCloud.length && !result.completionChanges.length && !result.moved.length && !result.reordered && !result.markersChanged ? '<p>Разница только в оформлении списка: например, в пробелах или пустых строках.</p>' : ''}
      ${result.identical ? '<p>Списки совпадают.</p>' : ''}
      ${result.possibleCompletions ? '<p>Возможно, похожие задачи отличаются отметкой о выполнении. Обе записи можно посмотреть отдельно.</p>' : ''}
      <details class="conflict-group"><summary>О версиях и архиве</summary>
        ${!result.baselineAvailable ? '<p>Нет списка с последней синхронизации. Поэтому здесь показана разница между двумя текущими списками.</p>' : ''}
        <p>${result.archiveAvailable ? 'Архив проверен.' : 'Архив недоступен.'}</p>
        <details class="conflict-detail"><summary>Полные списки</summary>
          <h3>На устройстве</h3><pre>${escape(result.local)}</pre><h3>В облаке</h3><pre>${escape(result.cloud)}</pre></details>
      </details>
    </div>`;
  }

  // Pair only occurrences already present in the last synced version. Equal
  // new lines may be independent additions on two devices: keep both unless
  // the user explicitly excludes a copy. No Set/deduplication of task strings.
  function createMergePlan(diff) {
    const documents = [diff.local, diff.cloud].map(parseTaskDocument);
    if (documents.some(doc => doc.entries.filter(row => row.kind === 'marker' && row.listName === 'ignored').length > 1)) {
      throw new Error('В одной версии несколько ignored-блоков. Объединение остановлено: блоки нельзя склеивать.');
    }
    const old = buckets(entries(diff.baseline || ''), row => row.line);
    const used = new Map(), uncertain = [];
    for (const pair of diff.pairs) {
      const n = (used.get(pair.local.line) || 0) + 1;
      used.set(pair.local.line, n);
      if (n > (old.get(pair.local.line)?.length || 0)) uncertain.push(pair);
    }
    const cloudRows = [...diff.onlyCloud,
      ...diff.completionChanges.map(pair => ({ ...pair.cloud, index: pair.right })),
      ...uncertain.map(pair => ({ ...pair.cloud, index: pair.right, uncertain: true }))]
      .sort((a, b) => a.index - b.index);
    const localRows = entries(diff.local).map((row, index) => ({ ...row, index }));
    const reviewIndices = new Set([...diff.onlyLocal.map(row => row.index),
      ...diff.completionChanges.map(pair => pair.left), ...uncertain.map(pair => pair.left)]);
    const completionDefaults = new Map();
    for (const pair of diff.completionChanges) {
      const localChanged = /^[xX]\s+/.test(pair.local.line) !== pair.baselineCompleted;
      completionDefaults.set(`local:${pair.left}`, localChanged ? 'keep' : 'skip');
      completionDefaults.set(`cloud:${pair.right}`, localChanged ? 'skip' : 'keep');
    }
    // Shared completed/archive matches are also available for an explicit
    // archive decision. Unchanged ordinary shared tasks need no review.
    const archived = buckets(entries(diff.archive || ''), row => archiveKey(row.line));
    const make = (row, side) => ({ ...row, side, id: `${side}:${row.index}`,
      defaultAction: completionDefaults.get(`${side}:${row.index}`) || 'keep',
      archiveMatch: archived.has(archiveKey(row.line)) });
    const rows = [...localRows.map(row => make(row, 'local')), ...cloudRows.map(row => make(row, 'cloud'))];
    const review = rows.filter(row => row.side === 'cloud' || reviewIndices.has(row.index)
      || /^[xX]\s/.test(row.line) || row.archiveMatch);
    return { diff, documents, rows, review, uncertain: uncertain.length };
  }

  // Decisions refer to occurrence IDs, not task text. Removing one duplicate
  // must never remove its neighbours. The local marker/order layout is retained.
  function finalizeMerge(plan, decisions = {}) {
    const allowed = ['keep', 'skip', 'archive', 'archived'];
    const reviewIds = new Set(plan.review.map(row => row.id));
    for (const [id, action] of Object.entries(decisions)) {
      if (!reviewIds.has(id) || !allowed.includes(action)) throw new Error('Неизвестное решение по задаче.');
    }
    const archiveLines = [], archivedLines = [], excludedLines = [];
    const keep = row => {
      const action = decisions[row.id] || row.defaultAction;
      if (action === 'archive') archiveLines.push(row.line);
      if (action === 'archived') archivedLines.push(row.line);
      if (action === 'skip') excludedLines.push(row.line);
      return action === 'keep';
    };
    const local = plan.rows.filter(row => row.side === 'local' && keep(row));
    const cloud = plan.rows.filter(row => row.side === 'cloud' && keep(row));
    const localIds = new Set(local.map(row => row.index));
    const output = [];
    let index = 0;
    for (const row of plan.documents[0].entries) {
      if (row.kind === 'marker' || localIds.has(index)) output.push(row.line);
      if (row.kind === 'task') index++;
    }
    const extraIgnored = cloud.filter(row => row.listName === 'ignored').map(row => row.line);
    if (extraIgnored.length) {
      const at = output.findIndex(line => MARKERS.isIgnored(line));
      if (at >= 0) output.splice(at + 1, 0, ...extraIgnored);
      else output.push(plan.documents[1].markers.ignored, ...extraIgnored);
    }
    const extra = cloud.filter(row => row.listName !== 'ignored').map(row => row.line);
    if (extra.length) {
      // An explicit SORTED boundary prevents the legacy no-SORTED layout from
      // treating prepended cloud additions as part of the sorted prefix.
      // 0000.00.00 is the serializer's existing sentinel for an unknown date;
      // do not invent a real sorting date for the user's old undated block.
      if (plan.documents[0].legacyMergeLayout) {
        output.unshift(MARKERS.makeSorted('0000', '00', '00'));
      }
      output.unshift(...extra);
    }
    const result = { text: formatTaskList(output), archiveLines, archivedLines, excludedLines,
      added: cloud.length, excluded: excludedLines.length, archived: archiveLines.length + archivedLines.length,
      kept: local.length + cloud.length };
    validateArchivedSelections(result, plan.diff.archive);
    return result;
  }

  // Re-run against a fresh archive immediately before saving. One archived
  // occurrence cannot justify excluding two selected live occurrences.
  function validateArchivedSelections(result, archive) {
    if (!result.archivedLines.length) return;
    if (archive === null) throw new Error('Архив недоступен. Оставьте задачи в списке.');
    const available = buckets(entries(archive), row => archiveKey(row.line));
    for (const line of result.archivedLines) {
      const bucket = available.get(archiveKey(line));
      if (!bucket?.length) throw new Error('В архиве недостаточно совпадающих записей. Оставьте задачу или отправьте её в архив.');
      bucket.pop();
    }
  }

  function renderMerge(plan, decisions) {
    return `<div class="conflict-diff">
      ${plan.uncertain ? '<p>Задачи с одинаковым текстом пока остаются в двух копиях.</p>' : ''}
      <ul class="merge-rows">${plan.review.map(row => `<li><small>${row.side === 'local' ? 'С устройства' : 'Из облака'}</small>
        ${taskPreview(row.line)}
        ${row.defaultAction === 'skip' ? '<small>При объединении сохранится статус из другой версии.</small>' : ''}
        <select aria-label="${escape('Действие для задачи: ' + excerpt(taskTitle(row.line)))}" id="merge-${row.id}" data-merge-id="${row.id}">
        ${[['keep', 'Оставить в списке'], ['skip', 'Убрать из списка'], ['archive', 'Перенести в архив'],
          ...(row.archiveMatch ? [['archived', 'Оставить только в архиве']] : [])]
          .map(([value, label]) => `<option value="${value}"${(decisions[row.id] || row.defaultAction) === value ? ' selected' : ''}>${label}</option>`).join('')}</select></li>`).join('')}</ul>
      ${!plan.review.length ? '<p>Спорных записей нет. Сохранится список устройства.</p>' : ''}</div>`;
  }

  // Shared flow for production and the no-I/O preview. This function returns
  // a proposal only; the Dropbox adapter owns backups, validation and writes.
  async function showManual(diff, versionsHtml = '') {
    const choice = await Swal.fire({ ...dialogOptions(), title: 'Сравнение версий',
      html: `<div class="conflict-diff"><p>${diff.baselineAvailable
        ? 'Часть изменений нужно разобрать вручную.'
        : 'Нет списка с последней синхронизации. Можно сравнить два текущих списка.'}</p>
        ${render(diff)}${versionsHtml}</div>`,
      showCancelButton: true, showDenyButton: true,
      focusCancel: true, confirmButtonText: 'Объединить задачи', denyButtonText: 'Выбрать одну версию', cancelButtonText: 'Отмена' });
    if (choice.isDenied) {
      const whole = await Swal.fire({ ...dialogOptions(), title: 'Выбрать одну версию',
        html: render(diff) + versionsHtml, showCancelButton: true, showDenyButton: true, focusCancel: true,
        confirmButtonText: 'Взять список из облака', denyButtonText: 'Оставить список с устройства', cancelButtonText: 'Отмена' });
      return whole.isConfirmed ? { kind: 'cloud' } : whole.isDenied ? { kind: 'local' } : null;
    }
    if (!choice.isConfirmed) return null;
    let plan;
    try { plan = createMergePlan(diff); }
    catch (error) { await Swal.fire('Объединение остановлено', error.message, 'warning'); return null; }
    let decisions = {};
    while (true) {
      const selected = await Swal.fire({ ...dialogOptions(), title: 'Что оставить',
        html: renderMerge(plan, decisions), showCancelButton: true, focusCancel: true,
        confirmButtonText: 'Посмотреть результат', cancelButtonText: 'Отмена',
        preConfirm() {
          const current = Object.fromEntries([...Swal.getHtmlContainer().querySelectorAll('[data-merge-id]')]
            .map(select => [select.dataset.mergeId, select.value]));
          try { return { decisions: current, result: finalizeMerge(plan, current) }; }
          catch (error) { Swal.showValidationMessage(error.message); return false; }
        } });
      if (!selected.isConfirmed) return null;
      decisions = selected.value.decisions;
      const result = selected.value.result;
      const esc = TaskFormat.escapeHtml;
      const final = await Swal.fire({ ...dialogOptions(), title: 'Сохранить общий список?',
        html: `<div class="conflict-diff"><p><strong>В общем списке: ${recordCount(result.kept)}.</strong></p>
          <p>Добавится из облака: ${result.added}. Не включено: ${result.excluded}. Выбрано в архив: ${result.archived}.</p>
          <p class="conflict-help">Список сохранится на устройстве и в Dropbox. Обе исходные версии и этот результат сохранятся в истории браузера.</p>
          ${result.archiveLines.length ? '<p class="conflict-help">Сначала запишется архив, затем список. При ошибке второго шага задачи останутся на устройстве, хотя архив уже может быть записан.</p>' : ''}
          <details class="conflict-group"><summary>Общий список</summary><pre>${esc(result.text)}</pre></details>
          ${result.excludedLines.length ? `<details class="conflict-group"><summary>Не включено: ${result.excludedLines.length}</summary><pre>${esc(formatTaskList(result.excludedLines))}</pre></details>` : ''}
          ${result.archivedLines.length ? `<details class="conflict-group"><summary>Уже в архиве: ${result.archivedLines.length}</summary><pre>${esc(formatTaskList(result.archivedLines))}</pre></details>` : ''}
          ${result.archiveLines.length ? `<details class="conflict-group"><summary>Отправить в архив: ${result.archiveLines.length}</summary><pre>${esc(formatTaskList(result.archiveLines))}</pre></details>` : ''}</div>`,
        showCancelButton: true, showDenyButton: true, focusCancel: true,
        confirmButtonText: 'Сохранить общий список', denyButtonText: 'Назад', cancelButtonText: 'Отмена' });
      if (final.isConfirmed) return { kind: 'merge', ...result };
      if (!final.isDenied) return null;
    }
  }

  async function show(diff, versionsHtml = '') {
    let plan;
    try { plan = threeWayPlan(diff); }
    catch (error) {
      await Swal.fire('Объединение остановлено', error.message, 'warning');
      return null;
    }
    if (!plan) return showManual(diff, versionsHtml);
    const choice = await Swal.fire({ ...dialogOptions(), title: 'Сравнение версий',
      html: renderThreeWay(plan, versionsHtml), showCancelButton: true, showDenyButton: true,
      focusCancel: true, confirmButtonText: 'Сохранить общий список',
      denyButtonText: 'Другие варианты', cancelButtonText: 'Отмена',
      preConfirm() {
        const decisions = Object.fromEntries([...Swal.getHtmlContainer().querySelectorAll('input[data-threeway-id]:checked')]
          .map(input => [input.dataset.threewayId, input.value]));
        try { return finalizeThreeWay(plan, decisions); }
        catch (error) { Swal.showValidationMessage(error.message); return false; }
      } });
    if (choice.isConfirmed) return choice.value;
    if (choice.isDenied) return showManual(diff, versionsHtml);
    return null;
  }
  // Event-driven visible-height sizing keeps actions reachable above a mobile
  // keyboard. This hook is shared by the real dialog and the synthetic preview.
  function dialogOptions() {
    let cleanup = () => {};
    return {
      width: 'min(48rem, calc(100% - 24px))',
      customClass: { popup: 'version-conflict-dialog' },
      didOpen() {
        const viewport = root.visualViewport;
        const popup = Swal.getPopup(), container = Swal.getContainer();
        const sync = () => {
          const height = viewport?.height || root.innerHeight;
          popup.style.setProperty('--conflict-height', `${height}px`);
          container.style.height = `${height}px`;
          container.style.top = `${viewport?.offsetTop || 0}px`;
          container.style.bottom = 'auto';
        };
        sync();
        viewport?.addEventListener('resize', sync);
        viewport?.addEventListener('scroll', sync);
        root.addEventListener('resize', sync);
        cleanup = () => {
          viewport?.removeEventListener('resize', sync);
          viewport?.removeEventListener('scroll', sync);
          root.removeEventListener('resize', sync);
        };
      },
      willClose() { cleanup(); },
    };
  }
  root.TaskVersionComparison = Object.freeze({ compare, render, dialogOptions,
    createMergePlan, finalizeMerge, validateArchivedSelections, threeWayPlan,
    finalizeThreeWay, renderThreeWay, show });
})(globalThis);
