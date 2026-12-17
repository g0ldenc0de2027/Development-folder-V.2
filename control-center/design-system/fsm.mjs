/**
 * Framework-agnostic Finite State Machines (inspired by chakra-ui/zag)
 * for accessible UI behavior with full keyboard & RTL support.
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
  let open = false;
  let query = '';
  let highlightedIndex = -1;
  let selectedId = null;

  const filtered = () => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((it) => String(it.label || it.id).toLowerCase().includes(q)) : items;
  };

  return {
    getState: () => ({ open, query, highlightedIndex, selectedId, filteredCount: filtered().length }),
    send(event) {
      const list = filtered();
      if (event?.type === 'INPUT') {
        query = String(event.value || '');
        open = true;
        highlightedIndex = list.length > 0 ? 0 : -1;
      } else if (event?.type === 'OPEN') {
        open = true;
        highlightedIndex = list.length > 0 ? Math.max(0, highlightedIndex) : -1;
      } else if (event?.type === 'CLOSE' || event?.type === 'ESCAPE') {
        open = false;
      } else if (event?.type === 'ARROW_DOWN' && list.length > 0) {
        open = true;
        highlightedIndex = (highlightedIndex + 1) % list.length;
      } else if (event?.type === 'ARROW_UP' && list.length > 0) {
        open = true;
        highlightedIndex = (highlightedIndex - 1 + list.length) % list.length;
      } else if (event?.type === 'SELECT') {
        const chosen = event.id ? list.find((it) => it.id === event.id) : list[highlightedIndex];
        if (chosen) {
          selectedId = chosen.id;
          query = chosen.label || chosen.id;
          open = false;
        }
      }
      return { open, query, highlightedIndex, selectedId, filteredCount: filtered().length };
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
