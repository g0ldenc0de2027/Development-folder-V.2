// Read the first status field in a local task card. Keep each caller's
// existing fallback for missing metadata; this is not a Markdown renderer.
export function readTaskCardStatus(raw) {
  let fence = '';
  let afterHeading = false;
  for (const line of raw.split(/\r\n?|\n/)) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (delimiter && delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = '';
      continue;
    }
    if (delimiter) {
      fence = delimiter[1];
      afterHeading = false;
      continue;
    }

    const field = /^(?:[-*][ \t]+)?\*{0,2}Статус\*{0,2}[ \t]*:\*{0,2}[ \t]*(?:\*\*|`)?([a-z0-9_-]+)/i.exec(line);
    if (field) return field[1];
    if (afterHeading) {
      if (!line.trim()) continue;
      const value = /^([a-z0-9_-]+)/i.exec(line);
      if (value) return value[1];
    }
    afterHeading = /^##[ \t]*Статус[ \t]*$/i.test(line);
  }
  return '';
}
