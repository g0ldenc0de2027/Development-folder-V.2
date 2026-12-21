import { esc } from '../components.mjs';

const bundled = typeof DF_SKILLS_RULES === 'undefined' ? null : DF_SKILLS_RULES;
const prefix = 'df-cc-skills-rules-v1:';
const limit = 32000;

export function entries(catalog) {
  return [
    ...catalog.skills.map(s => ({
      key: 'skill-' + s.id, group: 'Навык', title: s.title, source: 'skills-and-rules/skills.json · ' + s.id,
      text: [s.title, 'Когда применять\n' + s.when, 'Порядок работы\n' + s.steps,
        'Результат\n' + s.result, 'Правила DF · ' + s.rules.join(', ')].join('\n\n'),
    })),
    ...catalog.rules.map(r => ({
      key: 'rule-' + r.id, group: r.draft ? 'Черновик владельца' : 'Правило',
      title: '№' + r.id + ' · ' + r.title, source: r.path, text: r.title + '\n\n' + r.body,
    })),
  ];
}

function localEntries(state, storage) {
  if (!state.srLocal) {
    state.srLocal = new Set();
    try {
      const store = storage ?? window.localStorage;
      for (let i = 0; i < store.length; i++) {
        const name = store.key(i);
        if (name?.startsWith(prefix) && /^new-(skill|rule)-[a-f0-9-]{36}$/.test(name.slice(prefix.length))) {
          state.srLocal.add(name.slice(prefix.length));
        }
      }
    } catch {
      state.srStorageWarning = true;
    }
  }
  return Array.from(state.srLocal, key => {
    const skill = key.startsWith('new-skill-');
    const row = { key, group: 'Новый черновик', source: 'Только локально',
      text: skill ? 'Новый навык\n\nКогда применять\n\nПорядок работы\n\nРезультат' : 'Новое правило\n\nОбласть применения\n\nТребование\n\nПроверка' };
    const { record } = loadRevision(state, row, storage);
    const value = state.srDrafts.get(key) ?? record?.text ?? row.text;
    row.title = value.trim().split('\n')[0].slice(0, 90) || 'Без названия';
    return row;
  });
}

function loadRevision(state, row, storage) {
  state.srLoaded ??= new Map();
  state.srDrafts ??= new Map();
  if (!state.srLoaded.has(row.key)) {
    try {
      const raw = (storage ?? window.localStorage).getItem(prefix + row.key);
      const record = raw === null ? null : JSON.parse(raw);
      if (raw !== null && (typeof record?.text !== 'string' || typeof record?.base !== 'string'
        || record.text.length > limit || !record.text.trim())) throw new Error();
      state.srLoaded.set(row.key, { raw, record });
    } catch {
      return { unavailable: true };
    }
  }
  return state.srLoaded.get(row.key);
}

function selected(row, loaded) {
  if (loaded.unavailable || row.group === 'Черновик владельца') return false;
  return loaded.record?.enabled === true && loaded.record.base === row.text;
}

export function taskContext(state, catalog = bundled, storage) {
  if (!catalog) return [];
  return [...localEntries(state, storage), ...entries(catalog)].flatMap(row => {
    const loaded = loadRevision(state, row, storage);
    if (!selected(row, loaded)) return [];
    const local = row.key.startsWith('new-') || loaded.record.text !== row.text;
    return [{ key: row.key, title: loaded.record.text.split('\n')[0].slice(0, 100),
      text: '[' + (local ? 'Локальная инструкция' : 'DF ' + catalog.version) + ' · ' + row.key + ']\n' + loaded.record.text }];
  });
}

export function prepareOperatorTicket(state, catalog = bundled, storage) {
  const draft = (state.operatorDraft || '').trim();
  if (!draft) return null;
  const items = taskContext(state, catalog, storage);
  return { title: draft.split(/\r?\n/)[0], packet: [draft, ...items.map(i => i.text)].join('\n\n'), count: items.length };
}

export function taskContextHtml(state, catalog = bundled, storage) {
  const items = taskContext(state, catalog, storage);
  return `<details class="sr-panel"><summary>SKILLS and RULES · включено ${items.length}</summary>
    <p>К заданию добавляются сохранённые версии. Обязательные правила DF действуют всегда.</p>
    <ul>${items.map(item => `<li>${esc(item.title)}</li>`).join('')}</ul>
    <label>Задание с инструкциями для передачи исполнителю<textarea readonly class="input" rows="8" id="sr-package">${esc([state.operatorDraft, ...items.map(i => i.text)].filter(Boolean).join('\n\n'))}</textarea></label>
    <button type="button" class="btn" data-action="set-operator-screen" data-screen="skills-rules">Настроить инструкции</button></details>`;
}

export function handleSkillsRules(action, key, state, catalog = bundled, storage) {
  const local = localEntries(state, storage);
  if (action === 'sr-undo' && state.srUndo) {
    const saved = state.srUndo;
    try {
      const store = storage ?? window.localStorage;
      if (store.getItem(prefix + saved.key) !== null) throw new Error();
      if (saved.raw !== null) store.setItem(prefix + saved.key, saved.raw);
      if (saved.key.startsWith('new-')) state.srLocal.add(saved.key);
      state.srLoaded.delete(saved.key);
      if (saved.draft !== undefined) state.srDrafts.set(saved.key, saved.draft);
      state.srEntry = saved.key;
      state.srSearch = '';
      state.srUndo = null;
      state.srMessage = 'Черновик восстановлен.';
    } catch {
      state.srUndo.error = 'Восстановление не удалось. Проверьте доступ и изменения в другой вкладке.';
    }
    return;
  }
  if (action === 'sr-create' && ['skill', 'rule'].includes(key)) {
    state.srEntry = 'new-' + key + '-' + crypto.randomUUID();
    state.srLocal.add(state.srEntry);
    state.srSearch = '';
    state.srMessage = 'Укажите название в первой строке и заполните шаблон.';
    return;
  }
  const row = [...local, ...entries(catalog)].find(r => r.key === key);
  if (!row) return;
  state.srMessage = '';
  state.srEntry = key;
  if (action === 'sr-confirm-delete' && state.srConfirm !== key) return;
  state.srConfirm = action === 'sr-delete' ? key : null;
  if (action === 'sr-open' || action === 'sr-delete') return;
  const loaded = loadRevision(state, row, storage);
  const text = state.srDrafts.get(key) ?? loaded.record?.text ?? row.text;
  if (action === 'sr-export' || action === 'sr-retire') {
    const payload = JSON.stringify({ kind: 'df-proposal', status: 'draft', version: catalog.version,
      operation: action === 'sr-retire' ? 'remove' : key.startsWith('new-') ? 'add' : 'edit',
      key, source: row.source, base: loaded.record?.base ?? row.text, text }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = key + '.draft.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    state.srMessage = 'Экспорт запрошен. Проверьте загрузки браузера.';
    return;
  }
  if (!['sr-save', 'sr-confirm-delete', 'sr-toggle'].includes(action)) return;
  if (action === 'sr-toggle' && (row.group === 'Черновик владельца' || state.srDrafts.has(key)
    || (key.startsWith('new-') && !loaded.record) || (loaded.record && loaded.record.base !== row.text))) {
    state.srMessage = 'Проверьте и сохраните текст перед включением. Черновики владельца 9–11 недоступны для включения.';
    return;
  }
  if (action === 'sr-save' && (!text.trim() || text.length > limit)) {
    state.srMessage = 'Введите от 1 до 32 000 символов.';
    return;
  }
  try {
    if (loaded.unavailable) throw new Error();
    const store = storage ?? window.localStorage;
    const name = prefix + key;
    if (store.getItem(name) !== loaded.raw) {
      state.srMessage = 'Другая вкладка изменила запись. Выгрузите правки перед обновлением окна.';
      return;
    }
    if (action === 'sr-confirm-delete') {
      store.removeItem(name);
      state.srUndo = { key, raw: loaded.raw, draft: state.srDrafts.get(key) };
      state.srLocal.delete(key);
      state.srLoaded.delete(key);
      state.srDrafts.delete(key);
      state.srSearch = '';
      return;
    }
    const enabled = action === 'sr-toggle' ? !selected(row, loaded) : selected(row, loaded) && text === loaded.record.text;
    const record = { text, base: row.text, enabled };
    const raw = JSON.stringify(record);
    store.setItem(name, raw);
    if (store.getItem(name) !== raw) throw new Error();
    state.srLoaded.set(key, { raw, record });
    state.srDrafts.delete(key);
    state.srMessage = enabled ? 'Включено в пакет задачи.' : 'Сохранено локально. В пакет задачи не включено.';
  } catch {
    state.srMessage = 'Сохранение недоступно. Выгрузите правки в JSON.';
  }
}

export function renderSkillsRules(state, catalog = bundled, storage) {
  if (!catalog) return '<p role="status">Каталог недоступен. Проверьте сборку Control Center.</p>';
  const all = [...localEntries(state, storage), ...entries(catalog)];
  const q = (state.srSearch || '').trim().toLowerCase();
  const visible = all.filter(r => {
    const { record } = loadRevision(state, r, storage);
    return [r.title, r.source, r.group, r.text, state.srDrafts.get(r.key) ?? record?.text]
      .join(' ').toLowerCase().includes(q);
  });
  const row = visible.find(r => r.key === state.srEntry) ?? visible[0];
  const loaded = row && loadRevision(state, row, storage);
  const message = row && (state.srEntry === row.key && state.srMessage ||
    (state.srDrafts.has(row.key) ? 'Есть несохранённые изменения' :
      loaded.unavailable ? 'Нет доступа к локальным записям. Доступен экспорт.' :
      loaded.record ? 'Локальный черновик' : 'Исходная версия'));
  return `<section class="panel sr-panel" aria-label="SKILLS and RULES">
    <div class="section-sub">Каталог DF · ${catalog.skills.length} навыков · ${catalog.rules.length} правил · редакция правил ${esc(catalog.version)}</div>
    <p>Правки хранятся в этом браузере. Для публикации выгрузите черновик и передайте его на проверку. Не вводите секреты.</p>
    <div class="inline-actions">
      <button type="button" class="btn" data-action="sr-create" data-entry="skill">+ Новый навык</button>
      <button type="button" class="btn" data-action="sr-create" data-entry="rule">+ Новое правило</button>
    </div>
    ${state.srStorageWarning ? '<p role="alert">Браузер ограничил доступ к черновикам. Сохраните правки через экспорт.</p>' : ''}
    ${state.srUndo ? `<p role="status">${esc(state.srUndo.error || 'Локальный черновик удалён.')} <button type="button" class="btn" data-action="sr-undo">Восстановить</button></p>` : ''}
    <label>Поиск по названию, номеру или тексту
      <input class="input" type="text" id="sr-search" value="${esc(state.srSearch || '')}"></label>
    <p class="section-sub" role="status">Найдено · ${visible.length}</p>
    ${!row ? '<p>Совпадений нет. Измените запрос.</p>' : `<div class="sr-grid">
      <nav aria-label="Записи каталога">${visible.map(r => `<button type="button" class="btn"
        aria-pressed="${r.key === row.key}" data-action="sr-open" data-entry="${esc(r.key)}">
        <small>${selected(r, state.srLoaded.get(r.key) ?? {}) ? 'Вкл · ' : ''}${esc(r.group)}${state.srDrafts.has(r.key) ? ' · изменено' : state.srLoaded.get(r.key)?.record ? ' · локально' : ''}</small>
        ${esc(r.title)}</button>`).join('')}</nav>
      <article>
        <h3>${esc(row.title)}</h3><div class="section-sub">${esc(row.group)} · ${esc(row.source)}</div>
        ${loaded.record && loaded.record.base !== row.text ? '<p role="alert">Исходная запись обновлена. Сверьте правки с новой редакцией.</p>' : ''}
        <div class="inline-actions">
          <button type="button" class="btn" role="switch" aria-label="Включить в пакет задачи" aria-checked="${selected(row, loaded)}"
            data-action="sr-toggle" data-entry="${esc(row.key)}" ${row.group === 'Черновик владельца' ? 'disabled' : ''}>
            ${selected(row, loaded) ? 'Вкл' : 'Выкл'} · в пакете задачи</button>
          <button type="button" class="btn" data-action="set-operator-screen" data-screen="task">Открыть задачу</button>
        </div>
        <p class="section-sub">${row.group === 'Черновик владельца' ? 'Включение доступно после утверждения владельцем.' : 'Переключатель меняет текст пакета. Обязательные правила DF действуют всегда.'}</p>
        <details><summary>${row.key.startsWith('new-') ? 'Посмотреть шаблон' : 'Сверить с оригиналом DF'}</summary><pre>${esc(row.text)}</pre></details>
        <label>Текст для редактирования<textarea class="input" id="sr-editor" data-entry="${esc(row.key)}" rows="14" maxlength="${limit}">${esc(state.srDrafts.get(row.key) ?? loaded.record?.text ?? row.text)}</textarea></label>
        <div class="inline-actions">
          <button type="button" class="btn btn-primary" data-action="sr-save" data-entry="${esc(row.key)}">Сохранить черновик</button>
          <button type="button" class="btn" data-action="sr-export" data-entry="${esc(row.key)}">Выгрузить JSON</button>
        </div>
        <div class="inline-actions">
          ${!row.key.startsWith('new-') ? `<button type="button" class="btn" data-action="sr-retire" data-entry="${esc(row.key)}">Выгрузить запрос на удаление из DF</button>` : ''}
          ${state.srConfirm === row.key ? `<span>Удалить локальные правки?</span>
            <button type="button" class="btn" data-action="sr-confirm-delete" data-entry="${esc(row.key)}">Да, удалить</button>
            <button type="button" class="btn" data-action="sr-open" data-entry="${esc(row.key)}">Отмена</button>`
            : `<button type="button" class="btn" data-action="sr-delete" data-entry="${esc(row.key)}">Удалить черновик</button>`}
        </div>
        <p role="status" tabindex="-1" id="sr-status">${esc(message)}</p>
      </article></div>`}
  </section>`;
}
