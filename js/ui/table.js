// Entity table for one tab panel: header (label, count), table area (loading, empty, raw response,
// rows), and footer. Rendering reads a TabState and never calls the API; main-view.js owns loading.
//
// Filter (`.table-toolbar`), client-side pagination and Load more (`.table-footer`) are handled
// here (task 10.3). Typing in the filter and paging re-render only the table area and footer, so
// the filter input keeps focus and caret. The filter input element is also reused across full
// renders (one per container), and focus/selection are restored if it had focus.
//
// Refresh (task 11.3): `.panel-header-actions` holds the "Last updated HH:MM:SS" label
// (aria-live) and the Refresh button, both reused across renders like the filter input. The
// button calls hooks.onRefresh(); focus returns to it when the refresh finishes. Row
// "New"/"Updated" badges read state.marks, which applyListResult() sets.
// Task 12 (detail modal): ID buttons call hooks.onOpenDetail(entity, id, button).

import { el, clear } from '../dom.js';
import { deriveColumns, extractList, detectIdField } from '../normalize.js';
import { formatValue, badgeTone, humanizeKey } from '../format.js';
import { filterRows, paginate } from '../collection.js';
import { diffItems } from '../diff.js';

export const MAX_COLUMNS = 7;
export const PAGE_SIZE = 20;

// Per-container UI record: the reused filter input, its current handler, and a pending focus target.
const containerRecords = new WeakMap();

/** A fresh TabState (design.md Data Models). `error` holds the last failed load, if any. */
export function createTabState() {
  return {
    loaded: false,
    loading: false,
    loadingMode: undefined, // 'load' | 'refresh' | 'append' while loading
    items: [],
    rawResponse: undefined,
    hasList: true,
    idField: null,
    columns: [],
    nextToken: undefined,
    totalCount: undefined,
    marks: { added: new Set(), updated: new Set() },
    lastUpdated: undefined,
    filter: '',
    page: 1,
    balance: undefined,
    error: undefined,
  };
}

/**
 * Count text for the panel header (Requirement 8.7). Pure; exported for tests.
 * @param {number} loaded
 * @param {number} [total]  shown as "loaded of total" when it is a number
 */
export function countLabel(loaded, total) {
  if (typeof total === 'number') return `${loaded} of ${total}`;
  return loaded === 1 ? '1 item' : `${loaded} items`;
}

const emptyMarks = () => ({ added: new Set(), updated: new Set() });

/**
 * 24-hour, zero-padded local time "HH:MM:SS" (Requirement 10.1). Pure; exported for tests.
 * @param {Date} date
 */
export function formatClock(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** "Last updated HH:MM:SS", or "Not loaded yet" before the first successful load. Pure. */
export function lastUpdatedLabel(lastUpdated) {
  return lastUpdated instanceof Date && !Number.isNaN(lastUpdated.getTime())
    ? `Last updated ${formatClock(lastUpdated)}`
    : 'Not loaded yet';
}

/**
 * Apply a successful list response to a TabState (Requirements 8.1, 9.4, 10.4, 10.5, 10.6).
 * Pure apart from mutating `state`; exported for tests. Failures never reach this function, so a
 * failed request leaves items and marks untouched (Requirement 10.7).
 *
 * - First load: no marks (empty sets).
 * - Reload (refresh, or any non-append load after data exists): items are replaced, which also
 *   discards pages added by Load more; marks = diffItems(old, new), replacing the previous marks.
 * - Append (Load more): items are concatenated; marks are kept as they are.
 * - state.filter is never touched. state.page is kept; tableView()/paginate() clamps it if the new
 *   list has fewer pages.
 *
 * @param {object} state  TabState
 * @param {unknown} response  parsed list response
 * @param {{listKey?: string, idParam?: string, preferredColumns?: string[]}} entity
 * @param {{append?: boolean, now?: Date}} [options]
 */
export function applyListResult(state, response, entity, { append = false, now = new Date() } = {}) {
  const { items, nextToken, totalCount } = extractList(response, entity.listKey);
  const hadList = state.loaded && state.hasList;
  const oldItems = Array.isArray(state.items) ? state.items : [];
  const hasList = Array.isArray(items);
  const newItems = hasList ? items : [];
  const merged = append ? oldItems.concat(newItems) : newItems;
  const idField = detectIdField(merged, entity.idParam);

  if (!append) {
    // Compare only against a previous list; the first load (or a previous no-list response)
    // gives no marks.
    state.marks = hadList && hasList ? diffItems(oldItems, merged, idField) : emptyMarks();
  } else if (!state.marks) {
    state.marks = emptyMarks();
  }

  state.rawResponse = response;
  state.hasList = hasList;
  state.items = merged;
  state.idField = idField;
  state.columns = columnsFor(merged, idField, entity);
  state.nextToken = nextToken;
  state.totalCount = totalCount;
  state.loaded = true;
  state.error = undefined;
  state.lastUpdated = now;
  return state;
}

/**
 * Filter + paginate a TabState's items (Requirements 9.1, 9.2). Pure; exported for tests.
 * Clamps state.page into range as a side effect so later Previous/Next start from a valid page.
 * @returns {{filtered: object[], pageItems: object[], page: number, pageCount: number, filterActive: boolean}}
 */
export function tableView(state) {
  const filterActive = String(state.filter ?? '').trim() !== '';
  const filtered = filterRows(state.items, state.columns, state.filter);
  const { pageItems, page, pageCount } = paginate(filtered, state.page, PAGE_SIZE);
  state.page = page;
  return { filtered, pageItems, page, pageCount, filterActive };
}

function isEmptyValue(value) {
  return value === null || value === undefined || value === '';
}

function idOf(item, idField) {
  if (!idField || !item || typeof item !== 'object') return null;
  const value = item[idField];
  if (isEmptyValue(value) || typeof value === 'object') return null;
  return String(value);
}

function cellContent(column, value) {
  const text = formatValue(value, { forTable: true });
  const tone = isEmptyValue(value) ? null : badgeTone(column, value);
  return tone ? el('span', { class: `badge badge-${tone}` }, text) : text;
}

function markBadge(state, id) {
  if (!id || !state.marks) return null;
  if (state.marks.added && state.marks.added.has(id)) return el('span', { class: 'badge badge-new' }, 'New');
  if (state.marks.updated && state.marks.updated.has(id)) {
    return el('span', { class: 'badge badge-updated' }, 'Updated');
  }
  return null;
}

function idCell(entity, state, item, hooks) {
  const id = idOf(item, state.idField);
  if (!id) return el('td', null, '-');
  const button = el('button', {
    type: 'button',
    class: 'link-button',
    'data-id': id,
    'aria-label': `View ${entity.singular} ${id}`,
    on: { click: (event) => hooks.onOpenDetail(entity, id, event.currentTarget) },
  }, id);
  return el('td', null, button, markBadge(state, id));
}

function renderRows(entity, state, rows, hooks) {
  const { columns, idField } = state;
  const head = el('thead', null, el('tr', null, columns.map((c) => el('th', { scope: 'col' }, humanizeKey(c)))));
  const body = el(
    'tbody',
    null,
    rows.map((item) =>
      el(
        'tr',
        null,
        columns.map((column) =>
          column === idField
            ? idCell(entity, state, item, hooks)
            : el('td', null, cellContent(column, item ? item[column] : undefined)),
        ),
      ),
    ),
  );
  return el(
    'div',
    { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': `${entity.label} table` },
    el('table', null, el('caption', { class: 'visually-hidden' }, entity.label), head, body),
  );
}

function renderRaw(state) {
  let json;
  try {
    json = JSON.stringify(state.rawResponse, null, 2);
  } catch {
    json = String(state.rawResponse);
  }
  return el(
    'div',
    { class: 'empty-state' },
    el('p', null, 'The response does not contain a list of items.'),
    el('details', { class: 'raw-response' }, el('summary', null, 'View raw response'), el('pre', null, json ?? 'null')),
  );
}

function loadingIndicator(text) {
  return el('p', { class: 'loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), ` ${text}`);
}

function hasRows(state) {
  return state.loaded && state.hasList;
}

function renderBody(entity, state, view, hooks) {
  if (!state.loaded) {
    if (state.loading) return loadingIndicator(`Loading ${entity.label.toLowerCase()}…`);
    if (state.error) return el('p', { class: 'muted' }, 'Could not load this list. See the error above.');
    return null;
  }
  if (!state.hasList) return renderRaw(state);
  if (state.items.length === 0) return el('p', { class: 'empty-state muted' }, 'No items found');
  if (view.filtered.length === 0) return el('p', { class: 'empty-state muted' }, 'No matching items');
  return renderRows(entity, state, view.pageItems, hooks);
}

/** Reused filter input for this container (keeps focus/caret across full renders). */
function filterRecord(container, entity) {
  let record = containerRecords.get(container);
  if (!record) {
    const inputId = `filter-${entity.key}`;
    const input = el('input', {
      type: 'search',
      id: inputId,
      class: 'filter-input',
      placeholder: 'Filter…',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const label = el('label', { for: inputId, class: 'visually-hidden' }, `Filter ${entity.label}`);
    // Header controls reused across renders so the aria-live label is a stable live region.
    const updated = el('span', { class: 'last-updated muted', 'aria-live': 'polite' });
    const refreshButton = el('button', { type: 'button', class: 'refresh-button' });
    record = { input, label, updated, refreshButton, onInput: () => {}, onRefresh: () => {}, pendingFocus: null };
    input.addEventListener('input', () => record.onInput(input.value));
    refreshButton.addEventListener('click', () => {
      if (refreshButton.disabled) return;
      record.pendingFocus = 'refresh';
      record.onRefresh();
    });
    containerRecords.set(container, record);
  }
  return record;
}

function renderFooter(entity, state, view, hooks, record, onPage) {
  const parts = [];
  if (hasRows(state) && state.items.length > 0) {
    const prev = el(
      'button',
      {
        type: 'button',
        class: 'page-prev',
        disabled: view.page <= 1,
        on: { click: () => onPage(view.page - 1, 'prev') },
      },
      'Previous',
    );
    const next = el(
      'button',
      {
        type: 'button',
        class: 'page-next',
        disabled: view.page >= view.pageCount,
        on: { click: () => onPage(view.page + 1, 'next') },
      },
      'Next',
    );
    parts.push(
      el(
        'nav',
        { class: 'pagination', 'aria-label': `${entity.label} pages` },
        prev,
        el('span', { class: 'page-status', 'aria-live': 'polite' }, `Page ${view.page} of ${view.pageCount}`),
        next,
        view.filterActive ? el('span', { class: 'match-count muted' }, `${view.filtered.length} matching`) : null,
      ),
    );
  }
  // Load more: Employees only (entity.paginated), hidden without a next token (Requirements 9.4, 9.5).
  if (entity.paginated && hasRows(state) && state.nextToken) {
    const button = el(
      'button',
      {
        type: 'button',
        class: 'load-more',
        disabled: state.loading,
        'aria-busy': state.loading ? 'true' : 'false',
        on: {
          click: () => {
            record.pendingFocus = 'load-more';
            hooks.onLoadMore();
          },
        },
      },
      state.loading ? el('span', { class: 'spinner', 'aria-hidden': 'true' }) : null,
      state.loading ? ' Loading…' : `Load more ${entity.label.toLowerCase()}`,
    );
    parts.push(el('div', { class: 'load-more-row' }, button));
  }
  return parts;
}

/**
 * Render one entity's table area into `container` (previous content is removed).
 * @param {HTMLElement} container
 * @param {{
 *   entity: import('../entities.js').EntityDef,
 *   state: ReturnType<typeof createTabState>,
 *   hooks?: {
 *     onOpenDetail?: (entity: object, id: string, button: HTMLButtonElement) => void,
 *     onStateChange?: () => void,
 *     onRefresh?: () => void,
 *     onLoadMore?: () => void,
 *   },
 * }} options
 */
export function renderEntityTable(container, { entity, state, hooks = {} }) {
  const h = {
    onOpenDetail: () => {},
    onStateChange: () => {},
    onRefresh: () => {},
    onLoadMore: () => {},
    ...hooks,
  };
  const record = filterRecord(container, entity);
  const { input } = record;
  const doc = container.ownerDocument || globalThis.document;
  const filterHadFocus = doc && doc.activeElement === input;
  const refreshHadFocus = doc && doc.activeElement === record.refreshButton;
  const selStart = filterHadFocus ? input.selectionStart : null;
  const selEnd = filterHadFocus ? input.selectionEnd : null;
  clear(container);

  const titleId = `panel-title-${entity.key}`;
  const count = state.loaded && state.hasList
    ? el('span', { class: 'item-count muted' }, countLabel(state.items.length, state.totalCount))
    : null;
  // Refresh button and Last updated label (Requirements 10.1, 10.3).
  record.onRefresh = h.onRefresh;
  const refreshing = state.loading && state.loadingMode !== 'append';
  const { updated, refreshButton } = record;
  const updatedText = lastUpdatedLabel(state.lastUpdated);
  if (updated.textContent !== updatedText) updated.textContent = updatedText;
  refreshButton.disabled = state.loading;
  refreshButton.setAttribute('aria-busy', refreshing ? 'true' : 'false');
  refreshButton.setAttribute('aria-label', `Refresh ${entity.label.toLowerCase()}`);
  clear(refreshButton);
  if (refreshing) {
    refreshButton.appendChild(el('span', { class: 'spinner', 'aria-hidden': 'true' }));
    refreshButton.appendChild(doc.createTextNode(' Refreshing…'));
  } else {
    refreshButton.appendChild(doc.createTextNode('Refresh'));
  }

  container.appendChild(
    el(
      'div',
      { class: 'panel-header' },
      el('div', { class: 'panel-title' }, el('h2', { id: titleId }, entity.label), count),
      el('div', { class: 'panel-header-actions' }, updated, refreshButton),
    ),
  );
  // Filter text lives in state.filter, so it survives re-renders and refreshes (Requirement 10.6).
  if (input.value !== (state.filter ?? '')) input.value = state.filter ?? '';
  const toolbar = el('div', { class: 'table-toolbar' }, hasRows(state) ? [record.label, input] : null);
  const tableArea = el('div', { class: 'table-area', 'aria-busy': state.loading ? 'true' : 'false' });
  const footer = el('div', { class: 'table-footer' });

  // Partial render: only table area and footer, so the filter input is never replaced.
  const update = (focusTarget) => {
    const view = tableView(state);
    clear(tableArea);
    clear(footer);
    const body = renderBody(entity, state, view, h);
    if (body) tableArea.appendChild(body);
    for (const part of renderFooter(entity, state, view, h, record, onPage)) footer.appendChild(part);
    if (focusTarget) focusIn(footer, focusTarget);
  };
  function onPage(page, from) {
    state.page = page;
    update(from);
  }
  record.onInput = (value) => {
    state.filter = value;
    state.page = 1; // Requirement 9.3
    update(null);
  };

  container.appendChild(toolbar);
  container.appendChild(tableArea);
  container.appendChild(footer);
  update(null);

  if (filterHadFocus && input.isConnected) {
    input.focus();
    try {
      input.setSelectionRange(selStart, selEnd);
    } catch {
      // Some input types don't support selection; focus is enough.
    }
  }
  // After Load more finishes, return focus to the button (or the table if it's gone).
  if (record.pendingFocus === 'load-more' && !state.loading) {
    record.pendingFocus = null;
    const target = footer.querySelector('.load-more') || tableArea.querySelector('.table-wrap');
    if (target) target.focus();
  }
  // Refresh: keep focus on the button across re-renders, and put it back when the refresh ends
  // (the disabled button loses focus while loading). Only reclaim focus if the user has not moved
  // it somewhere else meanwhile and this panel is still visible.
  const { refreshButton: rb } = record;
  if (refreshHadFocus && !rb.disabled && rb.isConnected) {
    rb.focus();
  } else if (record.pendingFocus === 'refresh' && !state.loading) {
    record.pendingFocus = null;
    const active = doc && doc.activeElement;
    const focusFree = !active || active === doc.body || container.contains(active);
    if (focusFree && rb.isConnected && !rb.closest('[hidden]')) rb.focus();
  }
}

// Keep focus on the Previous/Next control the user pressed; if it's now disabled, use the other one.
function focusIn(footer, from) {
  const primary = footer.querySelector(from === 'prev' ? '.page-prev' : '.page-next');
  const other = footer.querySelector(from === 'prev' ? '.page-next' : '.page-prev');
  const target = primary && !primary.disabled ? primary : other && !other.disabled ? other : null;
  if (target) target.focus();
}

/** Columns for a loaded item list (Requirement 8.4). */
export function columnsFor(items, idField, entity) {
  return deriveColumns(items, idField, entity.preferredColumns, MAX_COLUMNS);
}
