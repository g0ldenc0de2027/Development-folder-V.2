/**
 * Pure L1a multi-language symbol, import, call, and dynamic-boundary parser for Local DF Code Graph.
 * Zero IO, zero globals, zero nondeterminism (verified by G-01 verify-layer-boundaries.mjs).
 */

export const SUPPORTED_CODE_EXTS = Object.freeze([
  '.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.ps1', '.psm1', '.go', '.rs', '.sql',
]);

const SKIP_CALL_NAMES = new Set([
  'if', 'else', 'for', 'while', 'switch', 'case', 'return', 'throw', 'catch', 'finally', 'try',
  'new', 'typeof', 'void', 'delete', 'await', 'yield', 'function', 'class', 'import', 'export',
  'def', 'elif', 'with', 'from', 'as', 'print', 'len', 'range', 'str', 'int', 'list', 'dict', 'set',
  'super', 'this', 'true', 'false', 'null', 'undefined', 'none', 'and', 'or', 'not',
  'match', 'select', 'where', 'insert', 'update', 'create', 'table', 'index', 'values', 'param',
  'Write-Host', 'Write-Output', 'Write-Error', 'Write-Warning', 'Test-Path', 'Join-Path',
  'Get-Item', 'Get-Content', 'Set-Content', 'New-Item', 'Remove-Item', 'ForEach-Object', 'Where-Object',
]);

export function detectLanguage(relPath) {
  const p = String(relPath || '').toLowerCase();
  if (p.endsWith('.mjs') || p.endsWith('.js') || p.endsWith('.cjs') || p.endsWith('.jsx')) return 'js';
  if (p.endsWith('.ts') || p.endsWith('.tsx')) return 'ts';
  if (p.endsWith('.py')) return 'py';
  if (p.endsWith('.ps1') || p.endsWith('.psm1')) return 'ps1';
  if (p.endsWith('.go')) return 'go';
  if (p.endsWith('.rs')) return 'rs';
  if (p.endsWith('.sql')) return 'sql';
  return '';
}

export function stripCommentsAndStringsPreserveOffsets(source, lang = 'js') {
  const src = String(source || '');
  const n = src.length;
  let out = '';
  let i = 0;
  const hashComments = lang === 'py' || lang === 'ps1';
  const dashComments = lang === 'sql';
  const blockComments = lang === 'js' || lang === 'ts' || lang === 'go' || lang === 'rs' || lang === 'sql';
  const slashComments = lang === 'js' || lang === 'ts' || lang === 'go' || lang === 'rs';

  while (i < n) {
    const ch = src.charAt(i);
    const next = i + 1 < n ? src.charAt(i + 1) : '';

    if (slashComments && ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      while (i < n && src.charAt(i) !== '\n') { out += ' '; i += 1; }
      continue;
    }
    if (blockComments && ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i + 1 < n && !(src.charAt(i) === '*' && src.charAt(i + 1) === '/')) {
        out += src.charAt(i) === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i + 1 < n) { out += '  '; i += 2; }
      continue;
    }
    if (hashComments && ch === '#') {
      out += ' ';
      i += 1;
      while (i < n && src.charAt(i) !== '\n') { out += ' '; i += 1; }
      continue;
    }
    if (dashComments && ch === '-' && next === '-') {
      out += '  ';
      i += 2;
      while (i < n && src.charAt(i) !== '\n') { out += ' '; i += 1; }
      continue;
    }
    if (ch === '"' || ch === "'" || (ch === '`' && (lang === 'js' || lang === 'ts' || lang === 'go'))) {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < n) {
        const sc = src.charAt(i);
        if (sc === '\\' && lang !== 'sql' && i + 1 < n) {
          out += '  ';
          i += 2;
          continue;
        }
        if (sc === quote) {
          out += quote;
          i += 1;
          break;
        }
        out += sc === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function findBlockEndLine(cleanLines, startIdx, lang) {
  const maxScan = Math.min(cleanLines.length, startIdx + 260);
  if (lang === 'py') {
    const startLine = cleanLines.at(startIdx);
    const baseIndent = startLine.length - startLine.trimStart().length;
    let lastNonEmpty = startIdx;
    for (let i = startIdx + 1; i < maxScan; i += 1) {
      const ln = cleanLines.at(i);
      if (!ln.trim()) continue;
      const indent = ln.length - ln.trimStart().length;
      if (indent <= baseIndent) return lastNonEmpty + 1;
      lastNonEmpty = i;
    }
    return lastNonEmpty + 1;
  }
  let depth = 0;
  let seenOpen = false;
  for (let i = startIdx; i < maxScan; i += 1) {
    const ln = cleanLines.at(i);
    for (let j = 0; j < ln.length; j += 1) {
      const c = ln.charAt(j);
      if (c === '{') { depth += 1; seenOpen = true; }
      else if (c === '}') {
        depth -= 1;
        if (seenOpen && depth <= 0) return i + 1;
      }
    }
    if (!seenOpen && i > startIdx + 4 && ln.trim().endsWith(';')) return i + 1;
  }
  return Math.min(cleanLines.length, startIdx + 12);
}

function extractImports(origLines, lang) {
  const imports = [];
  for (let i = 0; i < origLines.length; i += 1) {
    const line = origLines.at(i).trim();
    if (!line) continue;
    if (lang === 'js' || lang === 'ts') {
      const m1 = /\bfrom\s+['"]([^'"]+)['"]/.exec(line);
      if (m1) { imports.push({ spec: m1.at(1), line: i + 1 }); continue; }
      const m2 = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/.exec(line);
      if (m2) { imports.push({ spec: m2.at(1), line: i + 1 }); continue; }
    } else if (lang === 'py') {
      const m = /^(?:from\s+([A-Za-z0-9_.]+)\s+import|import\s+([A-Za-z0-9_.]+))/.exec(line);
      if (m) imports.push({ spec: m.at(1) || m.at(2), line: i + 1 });
    } else if (lang === 'ps1') {
      const m = /Import-Module\s+(?:\(Join-Path\s+\$PSScriptRoot\s+)?['"]([^'"]+)['"]/i.exec(line);
      if (m) imports.push({ spec: m.at(1), line: i + 1 });
    } else if (lang === 'go') {
      const m = /^\s*(?:import\s+)?['"]([^'"]+)['"]\s*$/.exec(line);
      if (m) imports.push({ spec: m.at(1), line: i + 1 });
    } else if (lang === 'rs') {
      const m = /^(?:pub\s+)?use\s+([A-Za-z0-9_:]+)/.exec(line);
      if (m) imports.push({ spec: m.at(1), line: i + 1 });
    }
  }
  return imports;
}

function extractSymbols(origLines, cleanLines, lang) {
  const symbols = [];
  for (let i = 0; i < cleanLines.length; i += 1) {
    const clean = cleanLines.at(i);
    const tr = clean.trim();
    if (!tr) continue;
    let name = '';
    let kind = '';
    let exported = false;

    if (lang === 'js' || lang === 'ts') {
      const mFn = /^(export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(tr);
      const mCls = /^(export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)\b/.exec(tr);
      const mVar = /^(export\s+)(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/.exec(tr);
      if (mFn) { exported = Boolean(mFn.at(1)); name = mFn.at(2); kind = 'function'; }
      else if (mCls) { exported = Boolean(mCls.at(1)); name = mCls.at(2); kind = 'class'; }
      else if (mVar) { exported = true; name = mVar.at(2); kind = 'const'; }
    } else if (lang === 'py') {
      const mFn = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(tr);
      const mCls = /^class\s+([A-Za-z_]\w*)\b/.exec(tr);
      if (mFn) { name = mFn.at(1); kind = 'function'; exported = !name.startsWith('_'); }
      else if (mCls) { name = mCls.at(1); kind = 'class'; exported = !name.startsWith('_'); }
    } else if (lang === 'ps1') {
      const mFn = /^function\s+([A-Za-z][\w-]*)\b/i.exec(tr);
      if (mFn) { name = mFn.at(1); kind = 'function'; exported = true; }
    } else if (lang === 'go') {
      const mFn = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/.exec(tr);
      const mTyp = /^type\s+([A-Za-z_]\w*)\s+/.exec(tr);
      if (mFn) { name = mFn.at(1); kind = 'function'; exported = /^[A-Z]/.test(name); }
      else if (mTyp) { name = mTyp.at(1); kind = 'type'; exported = /^[A-Z]/.test(name); }
    } else if (lang === 'rs') {
      const mFn = /^(pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\s*[<(]/.exec(tr);
      const mTyp = /^(pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)\b/.exec(tr);
      if (mFn) { exported = Boolean(mFn.at(1)); name = mFn.at(2); kind = 'function'; }
      else if (mTyp) { exported = Boolean(mTyp.at(1)); name = mTyp.at(2); kind = 'type'; }
    } else if (lang === 'sql') {
      const mTbl = /^CREATE\s+(?:VIRTUAL\s+)?(?:TABLE|VIEW|FUNCTION|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w.]*)/i.exec(tr);
      if (mTbl) { name = mTbl.at(1); kind = 'sql_object'; exported = true; }
    }

    if (!name) continue;
    const endLine = lang === 'sql' ? i + 1 : findBlockEndLine(cleanLines, i, lang);
    symbols.push({
      localKey: `${kind}:${name}:${i + 1}`,
      name,
      kind,
      startLine: i + 1,
      endLine,
      exported,
      signature: origLines.at(i).trim().slice(0, 140),
    });
  }
  return symbols;
}

function extractCalls(cleanLines, symbols, lang) {
  const calls = [];
  const callRe = lang === 'ps1'
    ? /(?:^|[\s;|=(])([A-Z][a-z]+-[A-Za-z][\w-]*)(?=\s|$|[);])/g
    : /\b([A-Za-z_$][\w$]*)\s*\(/g;

  for (const sym of symbols) {
    const seen = new Set();
    for (let ln = sym.startLine; ln <= sym.endLine; ln += 1) {
      const lineText = cleanLines.at(ln - 1) || '';
      callRe.lastIndex = 0;
      let m;
      while ((m = callRe.exec(lineText)) !== null) {
        const callee = m.at(1);
        if (!callee || callee === sym.name || SKIP_CALL_NAMES.has(callee)) continue;
        if (ln === sym.startLine && lang !== 'ps1' && lineText.indexOf(callee) < 28 && /^(?:export|async|function|def|func|fn)\b/.test(lineText.trim())) {
          continue;
        }
        const key = `${sym.localKey}|${callee}|${ln}`;
        if (seen.has(key)) continue;
        seen.add(key);
        calls.push({ srcLocalKey: sym.localKey, calleeName: callee, line: ln });
        if (calls.length >= 2000) return calls;
      }
    }
  }
  return calls;
}

function extractDynamicBoundaries(origLines, cleanLines) {
  const out = [];
  const patterns = [
    { form: 'bracket-dispatch', re: /\b(?:handlers|routes|actions|registry|dispatch)\s*\[/i },
    { form: 'dynamic-import', re: /\bimport\s*\(/ },
    { form: 'dynamic-exec', re: /\b(?:Invoke-Expression|spawnSync|execFileSync)\s*\(/i },
    { form: 'event-bus', re: /\.(?:emit|addEventListener|on)\s*\(/ },
  ];
  for (let i = 0; i < cleanLines.length; i += 1) {
    const cl = cleanLines.at(i);
    if (!cl.trim()) continue;
    for (const p of patterns) {
      if (p.re.test(cl)) {
        out.push({ form: p.form, line: i + 1, snippet: origLines.at(i).trim().slice(0, 120) });
        if (out.length >= 60) return out;
      }
    }
  }
  return out;
}

const PD_TEXT_MAX = 512;
const PD_PROPS_MAX = 1536;

/**
 * Shared diagram-to-graph edge extractor for sequential and parallel indexers (DF-MEM-15).
 * Emits bounded Diagram/DiagramElement nodes plus DEFINES and DIAGRAM_ARROW edges from Mermaid fences.
 */
export function extractDiagramGraphEdges(sourceText, relPath = '') {
  const src = String(sourceText || '').replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  const diagrams = [];
  const elements = [];
  const arrows = [];
  const seenElements = new Set();
  let inMermaid = false;
  let curDiagramId = '';

  const clip = (s) => String(s || '').trim().slice(0, PD_TEXT_MAX);

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines.at(i);
    const trimmed = raw.trim();
    if (!inMermaid && /^```mermaid\b/i.test(trimmed)) {
      inMermaid = true;
      curDiagramId = `${relPath}::diagram:${i + 1}`;
      diagrams.push({ id: curDiagramId, label: 'Diagram', line: i + 1 });
      continue;
    }
    if (inMermaid && /^```/.test(trimmed)) {
      inMermaid = false;
      curDiagramId = '';
      continue;
    }
    if (!inMermaid || !curDiagramId) continue;

    const m = trimmed.match(/^([A-Za-z0-9_]+)(?:\[[^\]]*\])?\s*(-->|-\.->|==>|<-->)\s*(?:\|([^|]*)\|)?\s*([A-Za-z0-9_]+)(?:\[[^\]]*\])?/);
    if (!m) continue;
    const fromId = `${curDiagramId}::${m[1]}`;
    const style = clip(m[2]);
    const label = clip(m[3] || '');
    const toId = `${curDiagramId}::${m[4]}`;
    if (!seenElements.has(fromId)) {
      seenElements.add(fromId);
      elements.push({ id: fromId, parentId: curDiagramId, label: 'DiagramElement', name: clip(m[1]), edgeKind: 'DEFINES', line: i + 1 });
    }
    if (!seenElements.has(toId)) {
      seenElements.add(toId);
      elements.push({ id: toId, parentId: curDiagramId, label: 'DiagramElement', name: clip(m[4]), edgeKind: 'DEFINES', line: i + 1 });
    }
    const props = JSON.stringify({ ...(label ? { label } : {}), style, line: i + 1 });
    if (props.length <= PD_PROPS_MAX) {
      arrows.push({ fromId, toId, edgeKind: 'DIAGRAM_ARROW', style, label, line: i + 1 });
    }
  }
  return { diagrams, elements, arrows };
}

export function extractFileGraph(relPath, sourceText) {
  const lang = detectLanguage(relPath);
  const src = String(sourceText || '').replace(/\r\n/g, '\n');
  const diag = /\.md$/i.test(String(relPath || '')) ? extractDiagramGraphEdges(src, relPath) : { diagrams: [], elements: [], arrows: [] };
  if (!lang || !src.trim()) {
    return { lang, symbols: [], imports: [], calls: [], dynamicBoundaries: [], ...diag };
  }
  const origLines = src.split('\n');
  const cleanSrc = stripCommentsAndStringsPreserveOffsets(src, lang);
  const cleanLines = cleanSrc.split('\n');
  const symbols = extractSymbols(origLines, cleanLines, lang);
  const imports = extractImports(origLines, lang);
  const calls = extractCalls(cleanLines, symbols, lang);
  const dynamicBoundaries = extractDynamicBoundaries(origLines, cleanLines);
  return { lang, symbols, imports, calls, dynamicBoundaries, ...diag };
}

export function renderNumberedSnippet(sourceText, startLine = 1, endLine = 40, { maxLines = 80 } = {}) {
  const lines = String(sourceText || '').replace(/\r\n/g, '\n').split('\n');
  const lo = Math.max(1, Math.min(lines.length, Math.trunc(Number(startLine) || 1)));
  const hi = Math.max(lo, Math.min(lines.length, Math.trunc(Number(endLine) || lo), lo + maxLines - 1));
  const out = [];
  for (let i = lo; i <= hi; i += 1) {
    out.push(`L${i}: ${lines.at(i - 1)}`);
  }
  return out.join('\n');
}
