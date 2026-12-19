export function buildTodoExportJson(snap) {
  return {
    schemaVersion: 1,
    exportedAtUtc: new Date().toISOString(),
    lists: snap.lists,
    tasks: snap.tasks,
    focusStats: snap.focusStats,
    stats: snap.stats,
  };
}

export function buildTodoExportMarkdown(snap) {
    const groups = new Map([['__inbox__', '📥 Входящие и идеи']]);
    for (const l of snap.lists) groups.set(l.id, `${l.icon} ${l.name}`);

    const lines = [
      `# Планировщик и Идеи DF Control Center`,
      ``,
      `Экспорт: ${new Date().toISOString()} · Всего задач: ${snap.tasks.length} · Фокус сегодня: ${snap.focusStats.todayMinutes} мин · Стрик: ${snap.stats.streakDays} дн.`,
      ``,
    ];

    for (const [gid, heading] of groups.entries()) {
      const subset = snap.tasks.filter((t) => (gid === '__inbox__' ? !t.listId : t.listId === gid));
      if (subset.length === 0) continue;
      lines.push(`## ${heading}`, ``);
      for (const t of subset) {
        const mark = t.status === 'done' ? 'x' : ' ';
        const meta = [
          `P${t.priority}`,
          t.important ? '★' : '',
          t.inMyDay ? '☀ Мой день' : '',
          t.dueDate ? `📅 ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}` : '',
          t.recurrence !== 'none' ? `🔁 ${t.recurrence}` : '',
          t.tags.length ? t.tags.map((x) => `#${x}`).join(' ') : '',
        ].filter(Boolean).join(' · ');
        lines.push(`- [${mark}] **${t.title}**${meta ? ` (${meta})` : ''}`);
        for (const s of t.steps) {
          lines.push(`  - [${s.completed ? 'x' : ' '}] ${s.title}`);
        }
        if (t.notes) {
          lines.push(`  > ${t.notes.replace(/\r?\n/g, '\n  > ')}`);
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  }

export function buildDfIdeaPayload(task) {
    const stepsMd = task.steps.length > 0
      ? task.steps.map((s) => `- [${s.completed ? 'x' : ' '}] ${s.title}`).join('\n')
      : '- [ ] Определить точные критерии приёмки и шаги';
    const tagsLine = task.tags.length ? task.tags.map((t) => `#${t}`).join(' ') : '#idea';
    const kbText = [
      `Задача/идея из планировщика DF Control Center (${task.id}).`,
      `Приоритет: P${task.priority}${task.important ? ' (Важно)' : ''}. Теги: ${tagsLine}.`,
      task.dueDate ? `Срок: ${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ''}.` : '',
      task.notes ? `\nЗаметки:\n${task.notes}` : '',
      task.steps.length ? `\nШаги:\n${stepsMd}` : '',
    ].filter(Boolean).join('\n');

    const taskCardMarkdown = [
      `# T-XXX — ${task.title}`,
      ``,
      `Статус: open`,
      ``,
      `## Контекст`,
      ``,
      task.notes || `Перенесено из личного планировщика идей (источник: \`${task.id}\`, приоритет: \`P${task.priority}\`, теги: ${tagsLine}).`,
      ``,
      `## Зона файлов`,
      ``,
      `- \`tasks/T-XXX-slug.md\``,
      ``,
      `## Приёмка`,
      ``,
      stepsMd,
      ``,
    ].join('\n');

    return {
      taskId: task.id,
      title: task.title,
      kbDraft: {
        title: task.title.slice(0, 120),
        text: kbText,
        source: 'control-center-todo',
        scope: 'local',
        author: 'operator',
        runtime: 'control-center',
      },
      taskCardMarkdown,
    };
  }
