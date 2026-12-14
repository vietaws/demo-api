// Main screen: WAI-ARIA tab bar, one tab panel per entity, per-tab TabState in the app's in-memory
// cache, lazy first load, URL hash sync. Data loading lives here; table.js only renders.
//
// Extension points for later tasks:
// - Task 10.3 (Load more): controller.load(key, { query: { next_token }, append: true }).
// - Task 11.3 (Refresh): done. The table's Refresh button calls load(key, { refresh: true });
//   applyListResult() (table.js) stores the diff marks. No timers: refresh is manual only.
// - Task 12 (detail modal): pass options.onOpenDetail(entity, id, button).
// - Task 13 (balance): done. load() also calls loadBalance() for entities with balancePath
//   (not on Load more) and renders state.balance into the `.balance-slot` via balance.js.

import { el } from '../dom.js';
import { ENTITIES, entityByKey } from '../entities.js';
import { createTabState, renderEntityTable, applyListResult } from './table.js';
import { showError } from './banner.js';
import { renderBalance } from './balance.js';

function keyFromHash(hash) {
  return entityByKey(String(hash || '').replace(/^#/, '')).key;
}

function logFailure(err) {
  // kind, status, and path only (Requirement 14.4).
  console.error('API request failed', { kind: err && err.kind, status: err && err.status, path: err && err.path });
}

/**
 * Render the main screen into `container`.
 * @param {HTMLElement} container
 * @param {{
 *   cache: {tabs: Record<string, object>},
 *   apiGet: (path: string, query?: object) => Promise<any>,
 *   onOpenDetail?: (entity: object, id: string, button: HTMLButtonElement) => void,
 * }} options
 * @returns {{
 *   destroy: () => void,
 *   activate: (key: string, opts?: {focus?: boolean}) => void,
 *   load: (key: string, opts?: {query?: object, append?: boolean, refresh?: boolean}) => Promise<void>,
 *   render: (key: string) => void,
 *   stateFor: (key: string) => object,
 *   balanceSlot: (key: string) => HTMLElement | null,
 * }}
 */
export function renderMainView(container, { cache, apiGet, onOpenDetail = () => {} }) {
  let destroyed = false;
  let activeKey = null;
  const tabs = new Map();
  const panels = new Map();

  const stateFor = (key) => {
    if (!cache.tabs[key]) cache.tabs[key] = createTabState();
    return cache.tabs[key];
  };

  const render = (key) => {
    if (destroyed) return;
    const panel = panels.get(key);
    if (!panel) return;
    renderBalanceSlot(key);
    renderEntityTable(panel.tableArea, {
      entity: entityByKey(key),
      state: stateFor(key),
      hooks: {
        onOpenDetail,
        onStateChange: () => render(key),
        onRefresh: () => load(key, { refresh: true }),
        onLoadMore: () => {
          const s = stateFor(key);
          if (s.nextToken) load(key, { query: { next_token: s.nextToken }, append: true });
        },
      },
    });
  };

  function renderBalanceSlot(key) {
    if (destroyed) return;
    const panel = panels.get(key);
    if (!panel || !panel.balanceSlot) return;
    renderBalance(panel.balanceSlot, stateFor(key).balance);
  }

  // Balance for tabs with entity.balancePath (Requirement 12). Runs alongside the list request and
  // renders on its own; a failure stays inside the balance panel (Requirement 12.3).
  async function loadBalance(key, entity, state) {
    if (state.balance && state.balance.loading) return;
    const previous = state.balance;
    // Keep the previous data visible while reloading, like the table rows.
    state.balance = { loading: true, data: previous ? previous.data : undefined, error: undefined };
    renderBalanceSlot(key);
    let data;
    let error;
    try {
      data = await apiGet(entity.balancePath);
    } catch (err) {
      error = err;
    }
    // A stale request (view gone or cache reset) shows nothing.
    if (destroyed || cache.tabs[key] !== state) return;
    if (error) {
      logFailure(error);
      // No top banner here; 'unauthorized' already went through onSessionExpired.
      state.balance = { loading: false, data: state.balance.data, error };
    } else {
      state.balance = { loading: false, data, error: undefined };
    }
    renderBalanceSlot(key);
  }

  // Refresh (refresh: true) is a plain reload without a query: Employees gets its first page again
  // and applyListResult() replaces the items, discarding pages added by Load more.
  async function load(key, { query, append = false, refresh = false } = {}) {
    const entity = entityByKey(key);
    const state = stateFor(key);
    if (state.loading) return;
    state.loading = true;
    state.loadingMode = append ? 'append' : refresh ? 'refresh' : 'load';
    render(key);

    // Balance loads in parallel with the list on first load and refresh, not on Load more.
    const balancePromise = entity.balancePath && !append ? loadBalance(key, entity, state) : null;
    let response;
    try {
      response = await apiGet(entity.listPath, query);
    } catch (err) {
      state.loading = false;
      state.loadingMode = undefined;
      state.error = err;
      // A stale request (view gone or cache reset) shows nothing.
      if (destroyed || cache.tabs[key] !== state) return;
      logFailure(err);
      // 'unauthorized' already went through onSessionExpired (Requirement 6.7).
      if (!err || err.kind !== 'unauthorized') showError(err);
      render(key); // previous rows stay (Requirement 10.7)
      await balancePromise; // load() settles once list and balance are both done
      return;
    }

    state.loading = false;
    state.loadingMode = undefined;
    // Items, marks (diff on reload, none on first load, unchanged on append), lastUpdated.
    applyListResult(state, response, entity, { append });
    if (destroyed || cache.tabs[key] !== state) return;
    render(key);
    await balancePromise;
  }

  function activate(key, { focus = false } = {}) {
    if (destroyed) return;
    const target = entityByKey(key).key;
    if (target !== activeKey) {
      activeKey = target;
      for (const [k, tab] of tabs) {
        const selected = k === target;
        tab.setAttribute('aria-selected', selected ? 'true' : 'false');
        tab.tabIndex = selected ? 0 : -1;
        panels.get(k).panel.hidden = !selected;
      }
      const state = stateFor(target);
      if (!state.loaded && !state.loading) load(target);
      else render(target); // cached data, no API call (Requirement 7.3)
    }
    if (`#${target}` !== globalThis.location.hash) {
      globalThis.history.replaceState(null, '', `#${target}`);
    }
    if (focus) tabs.get(target).focus();
  }

  const onTabKeydown = (event) => {
    const keys = ENTITIES.map((e) => e.key);
    const i = keys.indexOf(activeKey);
    let next = null;
    if (event.key === 'ArrowRight') next = keys[(i + 1) % keys.length];
    else if (event.key === 'ArrowLeft') next = keys[(i - 1 + keys.length) % keys.length];
    else if (event.key === 'Home') next = keys[0];
    else if (event.key === 'End') next = keys[keys.length - 1];
    if (!next) return;
    event.preventDefault();
    selectTab(next, true);
  };

  // User-driven change: add a history entry so Back returns to the previous tab.
  function selectTab(key, focus) {
    if (key !== activeKey) globalThis.location.hash = key; // hashchange runs activate()
    activate(key, { focus });
  }

  const tablist = el('div', { class: 'tablist', role: 'tablist', 'aria-label': 'HR data' });
  const panelsRoot = el('div', { class: 'tab-panels' });

  for (const entity of ENTITIES) {
    const tabId = `tab-${entity.key}`;
    const panelId = `panel-${entity.key}`;
    const tab = el(
      'button',
      {
        type: 'button',
        id: tabId,
        class: 'tab',
        role: 'tab',
        'aria-selected': 'false',
        'aria-controls': panelId,
        tabindex: '-1',
        on: { click: () => selectTab(entity.key, false), keydown: onTabKeydown },
      },
      entity.label,
    );
    const balanceSlot = entity.balancePath ? el('div', { class: 'balance-slot' }) : null;
    const tableArea = el('div', { class: 'entity-table' });
    const panel = el(
      'section',
      { id: panelId, class: 'panel tab-panel', role: 'tabpanel', 'aria-labelledby': tabId, tabindex: '0', hidden: true },
      balanceSlot,
      tableArea,
    );
    tabs.set(entity.key, tab);
    panels.set(entity.key, { panel, tableArea, balanceSlot });
    tablist.appendChild(tab);
    panelsRoot.appendChild(panel);
  }

  container.appendChild(el('div', { class: 'main-view' }, tablist, panelsRoot));

  const onHashChange = () => activate(keyFromHash(globalThis.location.hash));
  globalThis.addEventListener('hashchange', onHashChange);

  activate(keyFromHash(globalThis.location.hash));

  return {
    destroy() {
      destroyed = true;
      globalThis.removeEventListener('hashchange', onHashChange);
    },
    activate,
    load,
    render,
    stateFor,
    balanceSlot: (key) => (panels.get(key) && panels.get(key).balanceSlot) || null,
  };
}
