/**
 * Framework-agnostic Finite State Machines (inspired by chakra-ui/zag & adobe/react-spectrum)
 * for accessible UI behavior with full keyboard & RTL support (DF Design Engine v3.0).
 */

export function createDialogMachine({ initialOpen = false } = {}) {
  let open = Boolean(initialOpen);
  let lastTriggerId = null;
  return {
    getState: () => ({ open, lastTriggerId }),
    send(event) {
      if (event?.type === 'OPEN') {
        open = true;
        lastTriggerId = event.triggerId || lastTriggerId;
      } else if (event?.type === 'CLOSE' || event?.type === 'ESCAPE' || event?.type === 'OUTSIDE_CLICK') {
        open = false;
      } else if (event?.type === 'TOGGLE') {
        open = !open;
        if (open && event.triggerId) lastTriggerId = event.triggerId;
      }
      return { open, lastTriggerId };
    },
  };
}

export function createTabsMachine({ tabs = [], initialTab = '', dir = 'ltr' } = {}) {
  const cleanTabs = tabs.filter((t) => t && !t.disabled);
  let activeId = cleanTabs.some((t) => t.id === initialTab) ? initialTab : (cleanTabs[0]?.id || '');
  let focusedId = activeId;

  const move = (delta) => {
    if (cleanTabs.length === 0) return;
    const effectiveDelta = dir === 'rtl' ? -delta : delta;
    const idx = Math.max(0, cleanTabs.findIndex((t) => t.id === focusedId));
    const nextIdx = (idx + effectiveDelta + cleanTabs.length) % cleanTabs.length;
    focusedId = cleanTabs[nextIdx].id;
  };

  return {
    getState: () => ({ activeId, focusedId, dir }),
    send(event) {
      if (event?.type === 'SELECT' && cleanTabs.some((t) => t.id === event.id)) {
        activeId = event.id;
        focusedId = event.id;
      } else if (event?.type === 'ARROW_RIGHT') {
        move(1);
      } else if (event?.type === 'ARROW_LEFT') {
        move(-1);
      } else if (event?.type === 'HOME' && cleanTabs.length > 0) {
        focusedId = cleanTabs[0].id;
      } else if (event?.type === 'END' && cleanTabs.length > 0) {
        focusedId = cleanTabs[cleanTabs.length - 1].id;
      } else if (event?.type === 'ACTIVATE_FOCUSED') {
        activeId = focusedId;
      }
      return { activeId, focusedId, dir };
    },
  };
}

export function createComboboxMachine({ items = [] } = {}) {
  let currentItems = Array.isArray(items) ? items : [];
  let open = false;
  let query = '';
  let highlightedIndex = -1;
  let selectedId = null;

  const filtered = () => {
    const src = Array.isArray(currentItems) ? currentItems : [];
    const q = query.trim().toLowerCase();
    return q ? src.filter((it) => String(it.label || it.id).toLowerCase().includes(q)) : src;
  };

  const clampIndex = (list, idx) => (list.length === 0 ? -1 : idx < 0 ? -1 : Math.min(idx, list.length - 1));

  return {
    getState: () => {
      const list = filtered();
      highlightedIndex = clampIndex(list, highlightedIndex);
      return { open, query, highlightedIndex, selectedId, filteredCount: list.length };
    },
    send(event) {
      if (event?.type === 'SET_OPTIONS' || event?.type === 'SET_ITEMS' || event?.type === 'OPTIONS_CHANGED') {
        if (Array.isArray(event.items)) {
          currentItems = event.items;
        } else if (Array.isArray(event.options)) {
          currentItems = event.options;
        }
        highlightedIndex = clampIndex(filtered(), highlightedIndex);
      } else {
        const list = filtered();
        if (event?.type === 'INPUT') {
          query = String(event.value || '');
          open = true;
          const nextList = filtered();
          highlightedIndex = nextList.length > 0 ? 0 : -1;
        } else if (event?.type === 'OPEN') {
          open = true;
          highlightedIndex = list.length > 0 ? clampIndex(list, Math.max(0, highlightedIndex)) : -1;
        } else if (event?.type === 'CLOSE' || event?.type === 'ESCAPE') {
          open = false;
        } else if (event?.type === 'ARROW_DOWN') {
          if (list.length > 0) {
            open = true;
            const base = clampIndex(list, highlightedIndex);
            highlightedIndex = (base + 1) % list.length;
          } else {
            highlightedIndex = -1;
          }
        } else if (event?.type === 'ARROW_UP') {
          if (list.length > 0) {
            open = true;
            const base = highlightedIndex < 0 ? 0 : Math.min(highlightedIndex, list.length - 1);
            highlightedIndex = (base - 1 + list.length) % list.length;
          } else {
            highlightedIndex = -1;
          }
        } else if (event?.type === 'SELECT') {
          highlightedIndex = clampIndex(list, highlightedIndex);
          const chosen = event.id ? list.find((it) => it.id === event.id) : list[highlightedIndex];
          if (chosen) {
            selectedId = chosen.id;
            query = chosen.label || chosen.id;
            open = false;
          }
        }
      }
      const after = filtered();
      highlightedIndex = clampIndex(after, highlightedIndex);
      return { open, query, highlightedIndex, selectedId, filteredCount: after.length };
    },
  };
}

export function createToastQueueMachine({ maxVisible = 3 } = {}) {
  let seq = 1;
  let items = [];
  return {
    getState: () => ({ items: [...items], visible: items.slice(-maxVisible) }),
    send(event) {
      if (event?.type === 'PUSH' && event.message) {
        items.push({ id: `toast-${seq++}`, kind: event.kind || 'info', message: String(event.message) });
      } else if (event?.type === 'DISMISS') {
        items = items.filter((t) => t.id !== event.id);
      } else if (event?.type === 'CLEAR') {
        items = [];
      }
      return { items: [...items], visible: items.slice(-maxVisible) };
    },
  };
}

export function createSplitterMachine({ min = 20, max = 80, initial = 50, step = 5, dir = 'ltr' } = {}) {
  const clamp = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  };
  let position = clamp(initial);
  const stepVal = Math.max(1, Number(step) || 5);
  const snapshot = () => ({ position, min, max, dir });
  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'INCREMENT') {
        position = clamp(position + stepVal);
      } else if (event?.type === 'DECREMENT') {
        position = clamp(position - stepVal);
      } else if (event?.type === 'ARROW_RIGHT') {
        position = clamp(position + (dir === 'rtl' ? -stepVal : stepVal));
      } else if (event?.type === 'ARROW_LEFT') {
        position = clamp(position + (dir === 'rtl' ? stepVal : -stepVal));
      } else if (event?.type === 'HOME') {
        position = min;
      } else if (event?.type === 'END') {
        position = max;
      } else if (event?.type === 'SET') {
        position = clamp(event.value);
      }
      return snapshot();
    },
  };
}

export function createButtonMachine({ disabled = false, loading = false } = {}) {
  let isDisabled = Boolean(disabled);
  let isLoading = Boolean(loading);
  let pressed = false;
  let activations = 0;
  const snapshot = () => ({
    disabled: isDisabled,
    loading: isLoading,
    pressed,
    activations,
    ariaDisabled: isDisabled || isLoading,
    ariaBusy: isLoading,
    status: isDisabled ? 'disabled' : (isLoading ? 'loading' : (pressed ? 'active' : 'default')),
  });
  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'SET_DISABLED') {
        isDisabled = Boolean(event.value);
        if (isDisabled) pressed = false;
      } else if (event?.type === 'SET_LOADING') {
        isLoading = Boolean(event.value);
        if (isLoading) pressed = false;
      } else if (event?.type === 'PRESS_START') {
        if (!isDisabled && !isLoading) pressed = true;
      } else if (event?.type === 'PRESS_END') {
        if (!isDisabled && !isLoading && pressed) activations += 1;
        pressed = false;
      } else if (event?.type === 'ACTIVATE') {
        if (!isDisabled && !isLoading) activations += 1;
      } else if (event?.type === 'RESET') {
        pressed = false;
        isLoading = false;
        isDisabled = false;
        activations = 0;
      }
      return snapshot();
    },
  };
}

export function createInputMachine({ initialValue = '', required = false, validate = null } = {}) {
  let value = String(initialValue ?? '');
  let dirty = false;
  let touched = false;
  let focused = false;
  let error = null;

  const runValidation = (nextVal) => {
    if (required && !String(nextVal).trim()) return 'REQUIRED';
    if (typeof validate === 'function') {
      const res = validate(nextVal);
      return res ? String(res) : null;
    }
    return null;
  };

  const snapshot = () => ({
    value,
    dirty,
    touched,
    focused,
    error,
    status: error ? 'error' : (focused ? 'focus-visible' : 'default'),
  });

  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'CHANGE') {
        value = String(event.value ?? '');
        dirty = true;
        if (touched) error = runValidation(value);
      } else if (event?.type === 'FOCUS') {
        focused = true;
      } else if (event?.type === 'BLUR') {
        focused = false;
        touched = true;
        error = runValidation(value);
      } else if (event?.type === 'SET_ERROR') {
        error = event.error ? String(event.error) : null;
      } else if (event?.type === 'CLEAR') {
        value = '';
        dirty = false;
        touched = false;
        error = null;
      } else if (event?.type === 'SUBMIT') {
        touched = true;
        error = runValidation(value);
      }
      return snapshot();
    },
  };
}

export function createTableMachine({ rows = [], sortBy = null, sortDir = 'asc', pageSize = 25 } = {}) {
  let dataRows = Array.isArray(rows) ? [...rows] : [];
  let activeSortBy = sortBy;
  let activeSortDir = sortDir === 'desc' ? 'desc' : 'asc';
  let filterQuery = '';
  let page = 1;
  const size = Math.max(1, Number(pageSize) || 25);
  let selected = new Set();
  let viewState = dataRows.length > 0 ? 'default' : 'empty';

  const getFiltered = () => {
    const q = filterQuery.trim().toLowerCase();
    const list = q
      ? dataRows.filter((r) => JSON.stringify(r).toLowerCase().includes(q))
      : [...dataRows];
    if (activeSortBy) {
      const mul = activeSortDir === 'desc' ? -1 : 1;
      list.sort((a, b) => {
        const va = a?.[activeSortBy];
        const vb = b?.[activeSortBy];
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * mul;
        return String(va ?? '').localeCompare(String(vb ?? '')) * mul;
      });
    }
    return list;
  };

  const snapshot = () => {
    const filtered = getFiltered();
    const totalPages = Math.max(1, Math.ceil(filtered.length / size));
    const safePage = Math.max(1, Math.min(totalPages, page));
    const start = (safePage - 1) * size;
    const effectiveState = viewState === 'default' && filtered.length === 0 ? 'empty' : viewState;
    return {
      status: effectiveState,
      sortBy: activeSortBy,
      sortDir: activeSortDir,
      filterQuery,
      page: safePage,
      totalPages,
      totalRows: filtered.length,
      selectedIds: [...selected],
      visibleRows: filtered.slice(start, start + size),
    };
  };

  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'SORT' && event.column) {
        if (activeSortBy === event.column) {
          activeSortDir = activeSortDir === 'asc' ? 'desc' : 'asc';
        } else {
          activeSortBy = event.column;
          activeSortDir = 'asc';
        }
        page = 1;
      } else if (event?.type === 'FILTER') {
        filterQuery = String(event.query ?? '');
        page = 1;
      } else if (event?.type === 'SELECT_ROW' && event.id !== undefined) {
        if (selected.has(event.id)) selected.delete(event.id);
        else selected.add(event.id);
      } else if (event?.type === 'SELECT_ALL') {
        selected = new Set(getFiltered().map((r) => r.id).filter((id) => id !== undefined));
      } else if (event?.type === 'CLEAR_SELECTION') {
        selected.clear();
      } else if (event?.type === 'SET_PAGE') {
        page = Math.max(1, Number(event.page) || 1);
      } else if (event?.type === 'SET_STATE' && ['default', 'loading', 'empty', 'error', 'partial', 'stale'].includes(event.status)) {
        viewState = event.status;
      } else if (event?.type === 'SET_ROWS' && Array.isArray(event.rows)) {
        dataRows = [...event.rows];
        page = 1;
        viewState = dataRows.length > 0 ? 'default' : 'empty';
      }
      return snapshot();
    },
  };
}

export function createStreamMachine({ initialStatus = 'default' } = {}) {
  let status = ['default', 'loading', 'partial', 'success', 'error'].includes(initialStatus) ? initialStatus : 'default';
  let chunks = [];
  let paused = false;
  let aborted = false;
  let errorCode = null;
  const snapshot = () => ({ status, chunkCount: chunks.length, chunks: [...chunks], paused, aborted, errorCode });
  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'START') {
        status = 'loading';
        chunks = [];
        paused = false;
        aborted = false;
        errorCode = null;
      } else if (event?.type === 'CHUNK' && !aborted && (status === 'loading' || status === 'partial')) {
        chunks.push(String(event.data ?? ''));
        status = 'partial';
      } else if (event?.type === 'PAUSE' && (status === 'loading' || status === 'partial')) {
        paused = true;
      } else if (event?.type === 'RESUME' && paused) {
        paused = false;
      } else if (event?.type === 'COMPLETE' && !aborted) {
        status = 'success';
        paused = false;
      } else if (event?.type === 'FAIL') {
        status = 'error';
        paused = false;
        errorCode = event.code ? String(event.code) : 'STREAM_ERROR';
      } else if (event?.type === 'ABORT') {
        aborted = true;
        paused = false;
        status = chunks.length > 0 ? 'partial' : 'default';
      } else if (event?.type === 'RESET') {
        status = 'default';
        chunks = [];
        paused = false;
        aborted = false;
        errorCode = null;
      }
      return snapshot();
    },
  };
}

export function createApprovalMachine({ hasPermission = true } = {}) {
  let permitted = Boolean(hasPermission);
  let status = permitted ? 'default' : 'no-permission';
  let decision = null;
  let errorCode = null;
  const snapshot = () => ({ status, hasPermission: permitted, decision, errorCode });
  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'SET_PERMISSION') {
        permitted = Boolean(event.value);
        status = permitted ? (decision ? 'success' : 'default') : 'no-permission';
      } else if (event?.type === 'REQUEST') {
        status = permitted ? 'default' : 'no-permission';
        decision = null;
        errorCode = null;
      } else if (event?.type === 'APPROVE') {
        if (!permitted) {
          status = 'no-permission';
          errorCode = 'FORBIDDEN';
        } else {
          decision = 'approved';
          status = event.optimistic ? 'optimistic' : 'success';
          errorCode = null;
        }
      } else if (event?.type === 'REJECT') {
        if (!permitted) {
          status = 'no-permission';
          errorCode = 'FORBIDDEN';
        } else {
          decision = 'rejected';
          status = event.optimistic ? 'optimistic' : 'success';
          errorCode = null;
        }
      } else if (event?.type === 'COMMIT' && status === 'optimistic') {
        status = 'success';
      } else if (event?.type === 'FAIL') {
        status = 'error';
        decision = null;
        errorCode = event.code ? String(event.code) : 'APPROVAL_FAILED';
      } else if (event?.type === 'RESET') {
        decision = null;
        errorCode = null;
        status = permitted ? 'default' : 'no-permission';
      }
      return snapshot();
    },
  };
}

export function createMenuMachine({ items = [], dir = 'ltr' } = {}) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  let open = false;
  let activeIndex = -1;
  let lastSelectedId = null;

  const enabledIndices = () => list.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);
  const move = (delta) => {
    const enabled = enabledIndices();
    if (enabled.length === 0) return;
    const pos = enabled.indexOf(activeIndex);
    if (pos < 0) {
      activeIndex = delta > 0 ? enabled[0] : enabled[enabled.length - 1];
    } else {
      activeIndex = enabled[(pos + delta + enabled.length) % enabled.length];
    }
  };

  const snapshot = () => ({ open, activeIndex, activeId: activeIndex >= 0 ? list[activeIndex]?.id ?? null : null, lastSelectedId, dir });
  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'OPEN') {
        open = true;
        if (activeIndex < 0) move(1);
      } else if (event?.type === 'CLOSE' || event?.type === 'ESCAPE') {
        open = false;
        activeIndex = -1;
      } else if (event?.type === 'ARROW_DOWN') {
        open = true;
        move(1);
      } else if (event?.type === 'ARROW_UP') {
        open = true;
        move(-1);
      } else if (event?.type === 'HOME') {
        const enabled = enabledIndices();
        if (enabled.length > 0) activeIndex = enabled[0];
      } else if (event?.type === 'END') {
        const enabled = enabledIndices();
        if (enabled.length > 0) activeIndex = enabled[enabled.length - 1];
      } else if (event?.type === 'SELECT') {
        const target = event.id ? list.find((it) => it.id === event.id && !it.disabled) : list[activeIndex];
        if (target && !target.disabled) {
          lastSelectedId = target.id;
          open = false;
          activeIndex = -1;
        }
      }
      return snapshot();
    },
  };
}

export function createAccordionMachine({ items = [], multiple = false, initialOpen = [] } = {}) {
  const validIds = new Set((Array.isArray(items) ? items : []).map((it) => (typeof it === 'string' ? it : it?.id)).filter(Boolean));
  let openIds = (Array.isArray(initialOpen) ? initialOpen : []).filter((id) => validIds.has(id));
  if (!multiple && openIds.length > 1) openIds = [openIds[0]];
  const snapshot = () => ({ openIds: [...openIds], multiple });
  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'TOGGLE' && validIds.has(event.id)) {
        if (openIds.includes(event.id)) {
          openIds = openIds.filter((x) => x !== event.id);
        } else {
          openIds = multiple ? [...openIds, event.id] : [event.id];
        }
      } else if (event?.type === 'OPEN' && validIds.has(event.id)) {
        if (!openIds.includes(event.id)) {
          openIds = multiple ? [...openIds, event.id] : [event.id];
        }
      } else if (event?.type === 'CLOSE' && validIds.has(event.id)) {
        openIds = openIds.filter((x) => x !== event.id);
      } else if (event?.type === 'OPEN_ALL' && multiple) {
        openIds = [...validIds];
      } else if (event?.type === 'CLOSE_ALL') {
        openIds = [];
      }
      return snapshot();
    },
  };
}

export function createTooltipMachine({ delayMs = 200 } = {}) {
  let open = false;
  let pending = false;
  let trigger = null;
  const delay = Math.max(0, Number(delayMs) || 0);
  const snapshot = () => ({ open, pending, trigger, delayMs: delay });
  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'POINTER_ENTER') {
        trigger = 'pointer';
        if (delay === 0) {
          open = true;
          pending = false;
        } else {
          pending = true;
        }
      } else if (event?.type === 'TIMER_FIRE' && pending) {
        open = true;
        pending = false;
      } else if (event?.type === 'FOCUS') {
        trigger = 'keyboard';
        open = true;
        pending = false;
      } else if (event?.type === 'POINTER_LEAVE' || event?.type === 'BLUR' || event?.type === 'ESCAPE') {
        open = false;
        pending = false;
        trigger = null;
      }
      return snapshot();
    },
  };
}

export function createDrawerMachine({ initialOpen = false, side = 'end' } = {}) {
  const validSides = ['start', 'end', 'bottom'];
  let open = Boolean(initialOpen);
  let activeSide = validSides.includes(side) ? side : 'end';
  let lastTriggerId = null;
  const snapshot = () => ({ open, side: activeSide, lastTriggerId });
  return {
    getState: snapshot,
    send(event) {
      if (event?.type === 'OPEN') {
        open = true;
        lastTriggerId = event.triggerId || lastTriggerId;
      } else if (event?.type === 'CLOSE' || event?.type === 'ESCAPE' || event?.type === 'OUTSIDE_CLICK') {
        open = false;
      } else if (event?.type === 'SET_SIDE' && validSides.includes(event.side)) {
        activeSide = event.side;
      }
      return snapshot();
    },
  };
}

export const FSM_REGISTRY = Object.freeze({
  'dialog-fsm': createDialogMachine,
  'tabs-fsm': createTabsMachine,
  'combobox-fsm': createComboboxMachine,
  'toast-fsm': createToastQueueMachine,
  'splitter-fsm': createSplitterMachine,
  'button-fsm': createButtonMachine,
  'input-fsm': createInputMachine,
  'table-fsm': createTableMachine,
  'stream-fsm': createStreamMachine,
  'approval-fsm': createApprovalMachine,
  'menu-fsm': createMenuMachine,
  'accordion-fsm': createAccordionMachine,
  'tooltip-fsm': createTooltipMachine,
  'drawer-fsm': createDrawerMachine,
});
