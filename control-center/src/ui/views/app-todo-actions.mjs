export async function handleTodoClickAction(action, btn, ev, ctx) {
  const {
    state,
    callTodo,
    render,
    addToast,
    addLocalIsoOffsetDays,
    stopPomodoroInterval,
    startPomodoroInterval,
    todoSubmitBusy,
    lastNotesSave,
    transport,
  } = ctx;
  const bad = (r) => { const s = r?.structuredContent ?? r; return s?.ok === false || r?.isError ? (addToast(String(s?.guidance || s?.error || s?.code || 'Err').slice(0, 120), 'err'), 1) : 0; };

  if (action === 'todo-switch-smart') {
    state.todo.listId = null;
    state.todo.smartList = btn.dataset.smart || 'my_day';
    state.todo.selectedTaskId = null;
    state.todo.selectedIds = [];
    await callTodo('query', {});
    return true;
  }
  if (action === 'todo-switch-list') {
    state.todo.listId = btn.dataset.listId || null;
    state.todo.selectedTaskId = null;
    state.todo.selectedIds = [];
    await callTodo('query', {});
    return true;
  }
  if (action === 'todo-toggle-new-list') {
    state.todo.newListOpen = !state.todo.newListOpen;
    render(); return true;
  }
  if (action === 'todo-pick-list-icon') {
    state.todo.newListIcon = btn.dataset.icon || '📋';
    render(); return true;
  }
  if (action === 'todo-pick-list-color') {
    state.todo.newListColor = btn.dataset.color || '#38bdf8';
    render(); return true;
  }
  if (action === 'todo-create-list') {
    const name = (document.getElementById('todo-new-list-name')?.value || state.todo.newListName || '').trim();
    if (!name) return addToast('Введите название списка', 'err');
    const res = await callTodo('create_list', {
      name,
      icon: state.todo.newListIcon || '📋',
      color: state.todo.newListColor || '#38bdf8',
    });
    if (bad(res)) return true;
    state.todo.newListOpen = false;
    state.todo.newListName = '';
    if (res?.result?.id) {
      state.todo.listId = res.result.id;
      await callTodo('query', {});
    }
    addToast(`Список «${name}» создан`); return true;
  }
  if (action === 'todo-delete-list') {
    ev.stopPropagation();
    const lid = btn.dataset.listId;
    const lname = btn.dataset.listName || 'список';
    if (!lid) return;
    state.confirmModal = {
      title: `Удалить список «${lname}»?`,
      message: 'Задачи из этого списка останутся во «Входящих» (действие можно отменить через Ctrl+Z).',
      onConfirm: async () => {
        await callTodo('delete_list', { listId: lid });
        if (state.todo.listId === lid) {
          state.todo.listId = null;
          await callTodo('query', {});
        }
        addToast(`Список «${lname}» удалён`);
      },
    };
    render(); return true;
  }
  if (action === 'todo-start-edit-list') {
    ev.stopPropagation();
    const lid = btn.dataset.listId || '';
    const listObj = (state.todo.data?.lists || []).find((l) => l.id === lid);
    if (!listObj) return;
    state.todo.editingListId = state.todo.editingListId === lid ? '' : lid;
    state.todo.editListName = listObj.name;
    state.todo.editListIcon = listObj.icon;
    state.todo.editListColor = listObj.color;
    render(); return true;
  }
  if (action === 'todo-cancel-edit-list') {
    state.todo.editingListId = '';
    render(); return true;
  }
  if (action === 'todo-pick-edit-icon') {
    state.todo.editListIcon = btn.dataset.icon || '📋';
    render(); return true;
  }
  if (action === 'todo-pick-edit-color') {
    state.todo.editListColor = btn.dataset.color || '#38bdf8';
    render(); return true;
  }
  if (action === 'todo-save-edit-list') {
    const lid = btn.dataset.listId;
    const cleanName = (document.getElementById('todo-edit-list-name')?.value || state.todo.editListName || '').trim();
    if (!lid || !cleanName) return addToast('Введите название списка', 'err');
    await callTodo('update_list', {
      listId: lid,
      name: cleanName,
      icon: state.todo.editListIcon || '📋',
      color: state.todo.editListColor || '#38bdf8',
    }, { renderAfter: false });
    state.todo.editingListId = '';
    render();
    addToast(`Список «${cleanName}» обновлён`); return true;
  }
  if (action === 'todo-filter-tag') {
    ev.stopPropagation();
    const tg = btn.dataset.tag || '';
    state.todo.tag = state.todo.tag === tg ? '' : tg;
    state.todo.selectedIds = [];
    if (state.todo.tag && !state.todo.listId && state.todo.smartList === 'my_day') {
      state.todo.smartList = 'all';
    }
    await callTodo('query', {});
    return true;
  }
  if (action === 'todo-clear-tag') {
    state.todo.tag = '';
    state.todo.selectedIds = [];
    await callTodo('query', {});
    return true;
  }
  if (action === 'todo-filter-priority') {
    state.todo.priority = Number(btn.dataset.priority) || 0;
    state.todo.selectedIds = [];
    await callTodo('query', {});
    return true;
  }
  if (action === 'todo-set-viewmode') {
    state.todo.viewMode = btn.dataset.mode === 'kanban' ? 'kanban' : 'list';
    render(); return true;
  }
  if (action === 'todo-toggle-suggestions') {
    state.todo.showSuggestions = !state.todo.showSuggestions;
    render(); return true;
  }
  if (action === 'todo-toggle-completed-group') {
    state.todo.completedCollapsed = !state.todo.completedCollapsed;
    render(); return true;
  }
  if (action === 'todo-quick-add') {
    const inp = document.getElementById('todo-capture-input');
    const raw = (inp?.value ?? state.todo.captureText ?? '').trim();
    if (!raw) return addToast('Введите текст задачи или идеи', 'err');
    if (todoSubmitBusy.capture) return;
    todoSubmitBusy.capture = true;
    try {
      const presetListId = state.todo.listId || '';
      const presetMyDay = !state.todo.listId && (state.todo.smartList === 'my_day');
      const presetImportant = !state.todo.listId && (state.todo.smartList === 'important');
      const res = await callTodo('create_task', {
        rawInput: raw,
        ...(presetListId ? { listId: presetListId } : {}),
        ...(presetMyDay ? { inMyDay: true } : {}),
        ...(presetImportant ? { important: true } : {}),
      }, { renderAfter: false });
      state.todo.captureText = '';
      if (res?.result?.id) state.todo.selectedTaskId = res.result.id;
      render();
    } finally {
      todoSubmitBusy.capture = false;
    }
    return true;
  }
  if (action === 'todo-select-task') {
    state.todo.selectedTaskId = btn.dataset.taskId || null;
    render(); return true;
  }
  if (action === 'todo-close-detail') {
    state.todo.selectedTaskId = null;
    render(); return true;
  }
  if (action === 'todo-toggle-complete') {
    ev.stopPropagation();
    const res = await callTodo('toggle_complete', { taskId: btn.dataset.taskId });
    if (res?.result?.nextRecurringTask) {
      addToast(`Создан следующий повтор: ${res.result.nextRecurringTask.dueDate || 'по расписанию'}`);
    }
    return true;
  }
  if (action === 'todo-toggle-important') {
    ev.stopPropagation();
    const curr = btn.dataset.important === '1';
    await callTodo('update_task', { taskId: btn.dataset.taskId, important: !curr });
    return true;
  }
  if (action === 'todo-toggle-myday') {
    const curr = btn.dataset.myday === '1';
    await callTodo('update_task', { taskId: btn.dataset.taskId, inMyDay: !curr });
    return true;
  }
  if (action === 'todo-add-suggestion') {
    await callTodo('update_task', { taskId: btn.dataset.taskId, inMyDay: true });
    addToast('Добавлено в «Мой день»'); return true;
  }
  if (action === 'todo-set-status') {
    ev.stopPropagation();
    await callTodo('update_task', { taskId: btn.dataset.taskId, status: btn.dataset.status });
    return true;
  }
  if (action === 'todo-set-priority') {
    await callTodo('update_task', { taskId: btn.dataset.taskId, priority: Number(btn.dataset.priority) || 3 });
    return true;
  }
  if (action === 'todo-set-due-quick') {
    const off = btn.dataset.offset;
    const dueDate = off === 'clear' ? '' : addLocalIsoOffsetDays(Number(off) || 0);
    await callTodo('update_task', { taskId: btn.dataset.taskId, dueDate });
    return true;
  }
  if (action === 'todo-add-step') {
    const inp = document.getElementById('todo-new-step-input');
    const stepTitle = inp?.value?.trim();
    if (!stepTitle) return addToast('Введите текст шага', 'err');
    await callTodo('add_step', { taskId: btn.dataset.taskId, title: stepTitle });
    document.getElementById('todo-new-step-input')?.focus();
    return true;
  }
  if (action === 'todo-toggle-step') {
    await callTodo('toggle_step', { stepId: btn.dataset.stepId });
    return true;
  }
  if (action === 'todo-delete-step') {
    await callTodo('delete_step', { stepId: btn.dataset.stepId });
    return true;
  }
  if (action === 'todo-save-notes') {
    const el = document.getElementById('todo-detail-notes');
    if (!el) return;
    const tid = btn.dataset.taskId;
    const notes = el.value ?? '';
    const currentTask = (state.todo.data?.tasks || []).find((t) => t.id === tid);
    if ((currentTask && currentTask.notes === notes) || (lastNotesSave.taskId === tid && lastNotesSave.notes === notes && Date.now() - lastNotesSave.atMs < 1500)) {
      addToast('Заметка уже актуальна'); return true;
    }
    if (todoSubmitBusy.notes) return;
    todoSubmitBusy.notes = true;
    try {
      await callTodo('update_task', { taskId: tid, notes });
      lastNotesSave.taskId = tid; lastNotesSave.notes = notes; lastNotesSave.atMs = Date.now();
      addToast('Заметка сохранена'); return true;
    } finally {
      todoSubmitBusy.notes = false;
    }
  }
  if (action === 'todo-toggle-notes-preview') {
    state.todo.notesPreview = !state.todo.notesPreview;
    render(); return true;
  }
  if (action === 'todo-toggle-bulk') {
    state.todo.bulkMode = !state.todo.bulkMode;
    if (!state.todo.bulkMode) state.todo.selectedIds = [];
    render(); return true;
  }
  if (action === 'todo-bulk-toggle-one') {
    ev.stopPropagation();
    const tid = btn.dataset.taskId;
    if (!tid) return;
    const set = new Set(state.todo.selectedIds || []);
    if (set.has(tid)) set.delete(tid); else set.add(tid);
    state.todo.selectedIds = [...set];
    render(); return true;
  }
  if (action === 'todo-bulk-select-all') {
    const allTasks = state.todo.data?.tasks || [];
    const hideDone = state.todo.viewMode !== 'kanban' && state.todo.completedCollapsed && state.todo.smartList !== 'completed';
    const visibleIds = (hideDone ? allTasks.filter((t) => t.status !== 'done') : allTasks).map((t) => t.id);
    state.todo.selectedIds = visibleIds.length > 0 && visibleIds.every((id) => state.todo.selectedIds.includes(id)) ? [] : visibleIds;
    render(); return true;
  }
  if (action === 'todo-bulk-run') {
    const op = btn.dataset.op;
    const ids = [...(state.todo.selectedIds || [])];
    if (!op || ids.length === 0) return;
    const res = await callTodo('bulk_action', { taskIds: ids, bulkOperation: op }, { renderAfter: false });
    if (bad(res)) return true;
    state.todo.selectedIds = [];
    state.todo.bulkMode = false;
    render();
    addToast(`Пакетно обработано: ${res?.result?.affectedCount ?? ids.length}`); return true;
  }
  if (action === 'todo-reschedule-overdue') {
    const res = await callTodo('bulk_action', { bulkOperation: 'reschedule_overdue_today' });
    addToast(`Перенесено на сегодня: ${res?.result?.affectedCount ?? 0}`); return true;
  }
  if (action === 'todo-open-import') {
    state.todoImportModal = true;
    render(); return true;
  }
  if (action === 'todo-submit-import') {
    const rawJson = (document.getElementById('todo-import-json')?.value || '').trim();
    if (!rawJson) return addToast('Вставьте JSON для импорта', 'err');
    state.todoImportModal = false;
    state.confirmModal = {
      title: 'Подтвердить импорт задач JSON',
      message: 'Импортировать списки и задачи из вставленного JSON в локальную базу планировщика?',
      onConfirm: async () => {
        const res = await callTodo('import_json', { importPayload: rawJson, confirmAction: true });
        const r = res?.result || {};
        addToast(`Импортировано: ${r.importedTasks || 0} зад., ${r.importedLists || 0} списк. (пропущено ${r.skippedTasks || 0})`);
      },
    };
    render(); return true;
  }
  if (action === 'todo-delete-task') {
    const tid = btn.dataset.taskId;
    const res = await callTodo('delete_task', { taskId: tid }, { renderAfter: false });
    if (bad(res)) return true;
    if (state.todo.selectedTaskId === tid) state.todo.selectedTaskId = null;
    state.todo.selectedIds = (state.todo.selectedIds || []).filter((id) => id !== tid);
    render();
    addToast('Задача удалена (можно вернуть через ↶ Отменить)'); return true;
  }
  if (action === 'todo-undo') {
    const res = await callTodo('undo', {});
    addToast(res?.result?.undone ? `Отменено: ${res.result.label || 'действие'}` : 'Нечего отменять'); return true;
  }
  if (action === 'todo-export') {
    const fmt = btn.dataset.format === 'markdown' ? 'markdown' : 'json';
    const res = await transport.callTool('app_todo_action', {
      action: fmt === 'markdown' ? 'export_markdown' : 'export_json',
    });
    if (bad(res)) return true;
    const payload = fmt === 'markdown'
      ? (typeof res?.markdown === 'string' ? res.markdown : null)
      : (res?.exportData ? JSON.stringify(res.exportData, null, 2) : null);
    if (payload === null) return addToast('Err', 'err');
    const mime = fmt === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8';
    const ext = fmt === 'markdown' ? 'md' : 'json';
    const blob = new Blob([payload], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `df-todo-planner.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    addToast(`Экспортировано в ${ext.toUpperCase()}`); return true;
  }
  if (action === 'todo-pomo-mode') {
    const mins = Number(btn.dataset.minutes) || 25;
    stopPomodoroInterval();
    state.todo.pomodoro = {
      mode: btn.dataset.mode || 'pomodoro',
      durationSeconds: mins * 60,
      secondsLeft: mins * 60,
      running: false,
      taskId: btn.dataset.taskId || null,
    };
    render(); return true;
  }
  if (action === 'todo-pomo-toggle') {
    const p = state.todo.pomodoro;
    const targetTaskId = btn.dataset.taskId || null;
    if (p.running && p.taskId === targetTaskId) {
      stopPomodoroInterval();
      render(); return true;
    }
    // If switching from another task while running, reassign cleanly without stopping.
    p.taskId = targetTaskId;
    if (!p.running) {
      startPomodoroInterval();
    }
    render(); return true;
  }
  if (action === 'todo-pomo-reset') {
    stopPomodoroInterval();
    state.todo.pomodoro.secondsLeft = state.todo.pomodoro.durationSeconds || 1500;
    render(); return true;
  }
  if (action === 'todo-pomo-log') {
    const p = state.todo.pomodoro;
    const mins = Math.max(1, Math.round((p.durationSeconds || 1500) / 60));
    await callTodo('log_focus', {
      taskId: btn.dataset.taskId || '',
      mode: p.mode || 'pomodoro',
      minutes: mins,
    });
    const isBreak = p.mode === 'short_break' || p.mode === 'long_break';
    addToast(isBreak ? `☕ Записана пауза (${mins} мин)` : `🍅 Засчитано +${mins} мин фокуса`); return true;
  }
  if (action === 'todo-df-card') {
    const res = await transport.callTool('app_todo_action', { action: 'format_df_draft', taskId: btn.dataset.taskId });
    state.artifactModal = {
      title: `Шаблон карточки DF для: ${res?.idea?.title || ''}`,
      content: res?.idea?.taskCardMarkdown || '',
    };
    render(); return true;
  }
  if (action === 'todo-df-kb') {
    const tid = btn.dataset.taskId;
    state.confirmModal = {
      title: 'Отправить идею в DF Knowledge Base Inbox',
      message: 'Создать локальный черновик знания в DF через df kb capture для выбранной задачи?',
      onConfirm: async () => {
        const res = await callTodo('send_to_df_kb', { taskId: tid, confirmAction: true });
        addToast(res?.ok ? 'Идея отправлена в DF KB inbox' : 'Создать черновик KB не удалось (см. настройки окружения)', res?.ok ? 'ok' : 'err');
      },
    };
    render(); return true;
  }
  if (action === 'todo-hotkey-start') {
    const hotkey = document.getElementById('todo-hotkey-select')?.value || state.todo.selectedHotkey || 'Ctrl+Alt+Space';
    state.todo.selectedHotkey = hotkey;
    state.confirmModal = {
      title: `Запустить системный вброс (${hotkey})`,
      message: `Будет запущен фоновый процесс Windows-трея с глобальной клавишей ${hotkey}, который открывает всплывающее окно быстрого вброса поверх любых приложений.`,
      onConfirm: async () => {
        const res = await callTodo('hotkey_start', { hotkey, confirmAction: true });
        const ok = Boolean(res?.hotkeyStatus?.running);
        addToast(ok ? `Хоткей ${hotkey} активен (PID ${res.hotkeyStatus.pid})` : `Хоткей ${hotkey} не запустился`, ok ? 'ok' : 'err');
      },
    };
    render(); return true;
  }
  if (action === 'todo-hotkey-stop') {
    const res = await callTodo('hotkey_stop', {});
    if (bad(res)) return true;
    addToast('Системный хоткей вброса остановлен'); return true;
  }
  if (action === 'todo-hotkey-cmd') {
    const res = await transport.callTool('app_todo_action', { action: 'hotkey_status' });
    const hs = res?.hotkeyStatus || state.todo.data?.hotkeyStatus || {};
    state.artifactModal = {
      title: 'Команды системного вброса Windows',
      content: [
        '# Запуск всплывающего окна вброса (Windows 10/11, PowerShell 7 -STA):',
        hs.launchCommand || '',
        '',
        '# Установить в автозапуск Windows (Startup folder):',
        hs.startupCommand || '',
      ].join('\n'),
    };
    render(); return true;
  }
  return true;
}
