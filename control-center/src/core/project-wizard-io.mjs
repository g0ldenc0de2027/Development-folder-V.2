import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildDnaFromArchetype } from '../../design-system/dna-compiler.mjs';
import { synthesizeConcepts } from '../../design-system/synthesizer.mjs';
import { validateUiSpec } from '../../design-system/uispec-validator.mjs';
import { redactSecrets, resolveScopedPath } from './redaction.mjs';
import { evaluateRiskProfile, lintSpecMarkdown } from './spec-studio-engine.mjs';
import {
  buildWizardFileTreePreview,
  buildWizardInterview,
  evaluateWizardReadiness,
  generateWizardAcceptanceFeature,
  generateWizardAdrMarkdown,
  generateWizardSpecMarkdown,
  generateWizardStarterTasks,
  generateWizardUiSpec,
  recommendProjectStack,
  slugifyProjectName,
  validateProjectSlug,
} from './project-wizard-logic.mjs';

const execFileAsync = promisify(execFile);

const TOOLCHAIN_BINS = ['git', 'pwsh', 'node', 'pnpm', 'uv', 'python', 'go', 'cargo', 'dotnet', 'docker', 'ffmpeg'];
const TOOLCHAIN_TTL_MS = 30000;
const CLOUD_SYNC_SEGMENTS = ['onedrive', 'dropbox', 'google drive', 'googledrive', 'icloud', 'yandexdisk', 'yandex.disk'];

let cachedToolchain = null;
let cachedToolchainAt = 0;

function isUncPath(p) {
  const s = String(p || '').trim();
  return s.startsWith('\\\\') || s.startsWith('//');
}

function findExistingAncestor(dirPath) {
  let cur = path.resolve(dirPath);
  for (let i = 0; i < 16; i += 1) {
    try {
      if (fsSync.existsSync(cur)) return cur;
    } catch {
      break;
    }
    const next = path.dirname(cur);
    if (!next || next === cur) break;
    cur = next;
  }
  return '';
}

async function probeSingleBin(name) {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const { stdout } = await execFileAsync(locator, [name], { timeout: 1500, windowsHide: true });
    const lines = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const filtered = name === 'python'
      ? lines.filter((l) => !/\\microsoft\\windowsapps\\/i.test(l))
      : lines;
    return filtered.length > 0;
  } catch {
    return false;
  }
}

export async function probeLocalToolchain({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cachedToolchain && (now - cachedToolchainAt) < TOOLCHAIN_TTL_MS) {
    return cachedToolchain;
  }
  const entries = await Promise.all(TOOLCHAIN_BINS.map(async (bin) => [bin, await probeSingleBin(bin)]));
  const result = {};
  for (const [k, v] of entries) result[k] = v;
  cachedToolchain = result;
  cachedToolchainAt = now;
  return result;
}

export async function checkWindowsIntegrityRisk(dirPath) {
  const raw = String(dirPath || '').trim();
  const warnings = [];
  if (!raw) return warnings;

  if (isUncPath(raw)) {
    warnings.push('UNC-сетевой путь: сборка и Git могут работать медленно или с ошибками прав.');
  }
  const lower = raw.toLowerCase();
  if (CLOUD_SYNC_SEGMENTS.some((seg) => lower.includes(seg))) {
    warnings.push('Папка находится внутри облачной синхронизации (OneDrive/Dropbox/etc.) — возможны блокировки node_modules и .git.');
  }
  if (raw.length > 180) {
    warnings.push(`Длина пути ${raw.length} симв. (> 180) — риск сбоя длинных путей в Windows.`);
  }
  try {
    if (fsSync.existsSync(raw) && fsSync.lstatSync(raw).isSymbolicLink()) {
      warnings.push('Путь является symlink/junction — убедитесь, что целевой том локальный.');
    }
  } catch {
    // ignore stat race
  }

  if (process.platform === 'win32') {
    const ancestor = findExistingAncestor(raw);
    if (ancestor) {
      try {
        const { stdout } = await execFileAsync('icacls', [ancestor], { timeout: 1500, windowsHide: true });
        if (/Low Mandatory Level|\(NW\)/i.test(String(stdout || ''))) {
          warnings.push('Обнаружена метка Windows Low Mandatory Level (NW): неподписанные бинарники из этой папки могут ограничиваться Defender.');
        }
      } catch {
        // advisory only — never fail or bypass ACL
      }
    }
  }
  return warnings;
}

function detectExtendedMarkers(fullPath) {
  const hasDir = (rel) => {
    try { return fsSync.statSync(path.join(fullPath, rel)).isDirectory(); } catch { return false; }
  };
  const hasFile = (rel) => {
    try { return fsSync.statSync(path.join(fullPath, rel)).isFile(); } catch { return false; }
  };
  return {
    hasGit: hasDir('.git') || hasFile('.git'),
    hasPackageJson: hasFile('package.json'),
    hasPyproject: hasFile('pyproject.toml'),
    hasCargo: hasFile('Cargo.toml'),
    hasDf: hasFile('AGENTS.md') || hasFile('.etalon.json') || hasFile('scripts/df.ps1'),
    hasTz: hasDir('spec') || hasFile('spec/SPEC.md') || hasFile('spec/spec.md') || hasFile('ТЗ.md'),
  };
}

function parseRepoSlugForPreflight(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: true, empty: true, slug: '', url: '' };
  if (/[\s\0;&|`$<>'"]/.test(s) || s.includes('..')) return { ok: false, empty: false, slug: '', url: '' };
  const cleaned = s.replace(/\/+$/, '').replace(/\.git$/i, '');
  const re = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
  const slug = re.test(cleaned)
    ? cleaned
    : (/^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/i.exec(cleaned)?.[1]
      || /^git@github\.com:([A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/i.exec(cleaned)?.[1]
      || '');
  if (!slug || !re.test(slug)) return { ok: false, empty: false, slug: '', url: '' };
  return { ok: true, empty: false, slug, url: `https://github.com/${slug}.git` };
}

export async function runWizardPreflight({
  folderMode = 'create_in_parent',
  parentDir = '',
  existingFolderPath = '',
  name = '',
  displayTitle = '',
  githubRepo = '',
  adoptExisting = false,
  profiles = [],
} = {}) {
  const mode = folderMode === 'use_existing_folder' ? 'use_existing_folder' : 'create_in_parent';
  const rawTitle = String(displayTitle || '').trim();
  const baseForSlug = String(name || '').trim() || rawTitle || (mode === 'use_existing_folder' && existingFolderPath ? path.basename(String(existingFolderPath).trim()) : '');
  const slugRes = validateProjectSlug(baseForSlug);
  const effectiveTitle = rawTitle || slugRes.slug || slugRes.suggestedSlug;
  const ghParsed = parseRepoSlugForPreflight(githubRepo);

  const blockers = [];
  const warnings = [];
  let targetPath = '';
  let folderState = 'new';
  let existingEntryCount = 0;
  let markers = {};

  if (!slugRes.ok) {
    blockers.push(`Имя slug «${slugRes.slug}» не соответствует формату ^[a-z][a-z0-9-]{1,48}$ (предложение: «${slugRes.suggestedSlug}»).`);
  }
  if (!ghParsed.ok) {
    blockers.push('Некорректный GitHub-репозиторий (укажите owner/repo, HTTPS или SSH URL github.com).');
  }

  if (mode === 'use_existing_folder') {
    const rawEx = String(existingFolderPath || '').trim();
    if (!rawEx) {
      blockers.push('Выберите существующую папку проекта.');
      folderState = 'not_found';
    } else {
      targetPath = path.resolve(rawEx);
      try {
        const st = await fs.lstat(targetPath);
        if (!st.isDirectory()) {
          folderState = 'not_directory';
          blockers.push('Указанный путь ведёт к файлу, а не к папке.');
        } else {
          const entries = await fs.readdir(targetPath);
          existingEntryCount = entries.length;
          markers = detectExtendedMarkers(targetPath);
          if (existingEntryCount === 0) {
            folderState = 'empty';
          } else {
            folderState = 'non_empty';
            if (!adoptExisting) {
              blockers.push(`Папка уже содержит ${existingEntryCount} элементов. Включите «Принять существующую папку» или выберите пустую папку.`);
            } else {
              warnings.push(`Режим принятия: в папке уже есть ${existingEntryCount} элементов — существующие файлы не будут удалены.`);
            }
          }
        }
      } catch (err) {
        if (err?.code === 'ENOENT') {
          folderState = 'not_found';
          blockers.push('Указанная папка не существует.');
        } else {
          folderState = 'not_found';
          blockers.push(`Не удалось проверить папку: ${err?.message || err}`);
        }
      }
    }
  } else {
    const rawParent = String(parentDir || '').trim();
    if (!rawParent) {
      blockers.push('Укажите родительскую папку для создания проекта.');
    } else {
      const resolvedParent = path.resolve(rawParent);
      const childName = slugRes.ok ? slugRes.slug : slugifyProjectName(baseForSlug);
      try {
        targetPath = resolveScopedPath(resolvedParent, childName);
      } catch {
        targetPath = path.join(resolvedParent, childName);
        blockers.push('Недопустимое имя подпапки (выход за пределы родительского каталога).');
      }
      if (targetPath) {
        try {
          const st = await fs.lstat(targetPath);
          if (!st.isDirectory()) {
            folderState = 'not_directory';
            blockers.push('По целевому пути уже существует файл.');
          } else {
            const entries = await fs.readdir(targetPath);
            existingEntryCount = entries.length;
            markers = detectExtendedMarkers(targetPath);
            if (existingEntryCount === 0) {
              folderState = 'empty';
            } else {
              folderState = 'non_empty';
              blockers.push(`Папка «${childName}» уже существует и содержит ${existingEntryCount} элементов.`);
            }
          }
        } catch (err) {
          if (err?.code === 'ENOENT') {
            folderState = 'new';
          } else {
            blockers.push(`Ошибка проверки целевой папки: ${err?.message || err}`);
          }
        }
      }
    }
  }

  const integrityWarnings = targetPath ? await checkWindowsIntegrityRisk(targetPath) : [];
  warnings.push(...integrityWarnings);

  const toolchain = await probeLocalToolchain();
  const selProfs = Array.isArray(profiles) ? profiles : [];
  if (selProfs.length > 0) {
    if (!toolchain.git) warnings.push('Git не найден в PATH — авто-инициализация репозитория будет пропущена.');
    if (!toolchain.pwsh) warnings.push('PowerShell 7 (pwsh) не найден в PATH — проверьте установку.');
    if (selProfs.includes('ts-web') && !toolchain.node) warnings.push('Для ts-web нужен Node.js 22+.');
    if (selProfs.includes('ts-web') && !toolchain.pnpm) warnings.push('pnpm не найден — можно установить через corepack enable pnpm.');
    if ((selProfs.includes('py-api') || selProfs.includes('py-data')) && !toolchain.python && !toolchain.uv) {
      warnings.push('Для Python-профилей установите uv или Python 3.12.');
    }
    if (selProfs.includes('go-service') && !toolchain.go) warnings.push('Go 1.23+ не найден в PATH.');
    if (selProfs.includes('rust-service') && !toolchain.cargo) warnings.push('Rust / Cargo не найден в PATH.');
    if (selProfs.includes('dotnet-api') && !toolchain.dotnet) warnings.push('.NET SDK 9.0 не найден в PATH.');
  }

  return {
    ok: blockers.length === 0,
    folderMode: mode,
    targetPath,
    slug: slugRes.slug,
    suggestedSlug: slugRes.suggestedSlug,
    slugValid: slugRes.ok,
    displayTitle: effectiveTitle,
    folderState,
    existingEntryCount,
    markers,
    githubRepo: ghParsed.ok && !ghParsed.empty ? { slug: ghParsed.slug, url: ghParsed.url } : null,
    githubValid: ghParsed.ok,
    toolchain,
    warnings: [...new Set(warnings)],
    blockers: [...new Set(blockers)],
  };
}

export async function runWizardRecommend({
  brief = '',
  productType = 'webapp',
  wizardMode = 'standard',
  answers = {},
  ndaLevel = 'private-cloud-ai-ok',
  existingMarkers = {},
  slug = '',
  displayTitle = '',
  identityMode = 'bespoke',
  referenceDocs = [],
  donorPaths = [],
  clientContour = false,
  createdDate = '',
} = {}) {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(createdDate || ''))
    ? String(createdDate)
    : new Date().toISOString().slice(0, 10);
  const safeSlug = validateProjectSlug(slug || displayTitle || 'new-project').ok
    ? String(slug || displayTitle).trim()
    : slugifyProjectName(slug || displayTitle || 'new-project');
  const safeTitle = String(displayTitle || safeSlug).trim();
  const toolchain = await probeLocalToolchain();

  const riskEval = evaluateRiskProfile(String(brief || ''), { manualProfile: 'Lite' });
  const interview = buildWizardInterview({ brief, productType, wizardMode, answers });
  const recommendation = recommendProjectStack({ brief, productType, answers, existingMarkers, ndaLevel, toolchain });

  const effectiveRiskFloor = (riskEval.riskFloor === 'Full' || recommendation.riskFloor === 'Full')
    ? 'Full'
    : ((riskEval.riskFloor === 'Standard' || recommendation.riskFloor === 'Standard') ? 'Standard' : 'Lite');
  const effectiveEscalations = [...new Set([...(riskEval.escalations || []), ...(recommendation.escalations || [])])];

  let designConcepts = [];
  try {
    const synth = synthesizeConcepts({
      project_id: safeSlug,
      domain: `${productType} ${String(brief || '').slice(0, 180)}`.trim() || 'software workbench',
      identity_mode: ['bespoke', 'family', 'utility-lite'].includes(identityMode) ? identityMode : 'bespoke',
    }, null);
    designConcepts = Array.isArray(synth?.concepts) ? synth.concepts : [];
  } catch {
    designConcepts = [];
  }

  const chosenArchetype = recommendation.designArchetype || designConcepts[0]?.archetype || 'industrial-precision';
  const specMarkdown = generateWizardSpecMarkdown({
    displayTitle: safeTitle,
    slug: safeSlug,
    brief,
    productType,
    profiles: recommendation.profiles,
    tier: recommendation.tier,
    riskProfile: effectiveRiskFloor,
    ndaLevel,
    answers,
    referenceDocs,
    donorPaths,
    createdDate: safeDate,
  });
  const acceptanceFeature = generateWizardAcceptanceFeature({ displayTitle: safeTitle, slug: safeSlug });
  const specLint = lintSpecMarkdown(specMarkdown, { profile: effectiveRiskFloor, acceptanceTexts: [acceptanceFeature] });
  const adrMarkdown = generateWizardAdrMarkdown({
    displayTitle: safeTitle,
    slug: safeSlug,
    profiles: recommendation.profiles,
    tier: recommendation.tier,
    riskProfile: effectiveRiskFloor,
    ndaLevel,
    rationale: recommendation.rationale,
    toolchainAlerts: recommendation.toolchainAlerts,
    createdDate: safeDate,
  });
  const hasUi = recommendation.profiles.includes('ts-web') || recommendation.profiles.includes('flutter-app');
  const starterTasks = generateWizardStarterTasks({
    displayTitle: safeTitle,
    slug: safeSlug,
    profiles: recommendation.profiles,
    tier: recommendation.tier,
    hasUi,
    hasSpec: true,
    createdDate: safeDate,
  });
  const uiSpec = generateWizardUiSpec({
    slug: safeSlug,
    archetype: chosenArchetype,
    directionLockId: `dna-lock-${safeSlug}`,
  });
  const uiSpecValidation = validateUiSpec(uiSpec);
  const fileTreePreview = buildWizardFileTreePreview({
    slug: safeSlug,
    profiles: recommendation.profiles,
    clientContour: Boolean(clientContour || recommendation.clientContourSuggested),
    hasBrief: Boolean(String(brief || '').trim()),
    hasSpec: true,
    hasUi,
    hasAdr: true,
    hasTasks: true,
  });
  const readiness = evaluateWizardReadiness({
    slug: safeSlug,
    displayTitle: safeTitle,
    profiles: recommendation.profiles,
    preset: productType,
    githubParsed: { ok: true, empty: true, slug: '' },
    brief,
    ndaLevel,
    riskProfile: effectiveRiskFloor,
    riskFloor: effectiveRiskFloor,
    designArchetype: chosenArchetype,
    specLintScore: specLint.score,
  });

  return {
    ok: true,
    slug: safeSlug,
    displayTitle: safeTitle,
    toolchain,
    interview,
    recommendation: {
      ...recommendation,
      riskFloor: effectiveRiskFloor,
      riskProfile: effectiveRiskFloor,
      escalations: effectiveEscalations,
    },
    designConcepts,
    specMarkdown,
    acceptanceFeature,
    specLint,
    adrMarkdown,
    starterTasks,
    uiSpec,
    uiSpecValidation,
    fileTreePreview,
    readiness,
  };
}

async function writeTextAtomicLf(filePath, content, { skipIfExists = false } = {}) {
  if (skipIfExists && fsSync.existsSync(filePath)) return false;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const normalized = `${String(content ?? '').replace(/\r\n/g, '\n').trimEnd()}\n`;
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, normalized, 'utf8');
  await fs.rename(tmp, filePath);
  return true;
}

async function writeJsonAtomicLf(filePath, value, opts = {}) {
  return await writeTextAtomicLf(filePath, JSON.stringify(value, null, 2), opts);
}

function redactStringList(list, maxItems) {
  if (!Array.isArray(list)) return [];
  return list.map((s) => redactSecrets(String(s ?? '')).trim()).filter(Boolean).slice(0, maxItems);
}

function redactStringMap(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (/^[a-z0-9_-]{1,40}$/i.test(k)) {
      out[k] = redactSecrets(String(v ?? '')).slice(0, 400);
    }
  }
  return out;
}

export async function writeWizardEnrichmentArtifacts({
  targetPath,
  slug,
  displayTitle = '',
  presetId = 'webapp',
  designArchetype = 'industrial-precision',
  designConcept = null,
  uiSpec = null,
  profiles = [],
  tier = 'C2',
  riskProfile = 'Standard',
  ndaLevel = 'private-cloud-ai-ok',
  githubRepo = null,
  leadProviderId = '',
  leadModelId = '',
  briefText = '',
  referenceDocs = [],
  donorPaths = [],
  wizardSpecPack = null,
  adoptExisting = false,
  nowIso = '',
} = {}) {
  const ts = nowIso || new Date().toISOString();
  const safeDate = ts.slice(0, 10);
  const effectiveTitle = redactSecrets(String(displayTitle || slug).trim());
  const filesWritten = [];
  const warnings = [];
  const safeBrief = redactSecrets(String(briefText || '').trim());
  const safeRefDocs = redactStringList(referenceDocs, 20);
  const safeDonors = redactStringList(donorPaths, 12);
  const safeAnswers = redactStringMap(wizardSpecPack?.answers);
  const writeOpts = { skipIfExists: Boolean(adoptExisting) };

  let dnaObj = designConcept && typeof designConcept === 'object' && designConcept.schema_id === 'design.dna.v1'
    ? { ...designConcept, project_id: slug }
    : null;
  if (!dnaObj) {
    try {
      dnaObj = buildDnaFromArchetype(designArchetype);
      dnaObj.project_id = slug;
    } catch {
      dnaObj = {
        schema_id: 'design.dna.v1',
        project_id: slug,
        archetype: designArchetype,
        direction_lock: true,
        iconography: { library: 'df-stroke-24', stroke_width_px: 1.75, allow_emoji_in_ui: false },
        themes: ['light', 'dark', 'high-contrast'],
        created_at_utc: ts,
      };
    }
  }

  const effectiveUiSpec = (uiSpec && typeof uiSpec === 'object' && uiSpec.schema_id === 'design.uispec.v1')
    ? { ...uiSpec, project_id: slug }
    : generateWizardUiSpec({ slug, archetype: designArchetype, directionLockId: `dna-lock-${slug}` });
  const uiSpecValidation = validateUiSpec(effectiveUiSpec);

  const metaSeed = {
    schema_id: 'project.meta.v1',
    name: slug,
    slug,
    displayTitle: effectiveTitle,
    wizardVersion: 2,
    preset: presetId,
    profiles: Array.isArray(profiles) ? profiles : [],
    tier,
    riskProfile,
    ndaLevel,
    designArchetype,
    githubRepo: githubRepo || null,
    leadProviderId: String(leadProviderId || ''),
    leadModelId: String(leadModelId || ''),
    donorPaths: safeDonors,
    referenceDocs: safeRefDocs,
    created_at_utc: ts,
  };

  try {
    if (await writeJsonAtomicLf(path.join(targetPath, '.df-design-dna.json'), dnaObj, writeOpts)) filesWritten.push('.df-design-dna.json');
    if (await writeJsonAtomicLf(path.join(targetPath, '.df-project-meta.json'), metaSeed, writeOpts)) filesWritten.push('.df-project-meta.json');
    if (await writeJsonAtomicLf(path.join(targetPath, 'design', 'design-dna.json'), dnaObj, writeOpts)) filesWritten.push('design/design-dna.json');
    if (await writeJsonAtomicLf(path.join(targetPath, 'design', 'design-uispec.json'), effectiveUiSpec, writeOpts)) filesWritten.push('design/design-uispec.json');
    if (await writeJsonAtomicLf(path.join(targetPath, 'design', 'design-brief.json'), {
      schema_id: 'design.brief.v1',
      project_id: slug,
      displayTitle: effectiveTitle,
      archetype: designArchetype,
      created_at_utc: ts,
    }, writeOpts)) filesWritten.push('design/design-brief.json');
    if (await writeJsonAtomicLf(path.join(targetPath, 'design', 'ux-states.json'), {
      schema_id: 'design.ux-states.v1',
      project_id: slug,
      required: ['default', 'loading', 'empty', 'error', 'focus-visible', 'disabled', 'success'],
      created_at_utc: ts,
    }, writeOpts)) filesWritten.push('design/ux-states.json');

    if (safeBrief) {
      if (await writeTextAtomicLf(path.join(targetPath, 'spec', 'BRIEF.md'), `# ${effectiveTitle} — Стартовый бриф\n\n${safeBrief}`, writeOpts)) {
        filesWritten.push('spec/BRIEF.md');
      }
    }
  } catch (err) {
    warnings.push(`METADATA_WRITE_FAILED:${err?.message || err}`);
  }

  let specScore = null;
  let specGateEligible = null;

  if (wizardSpecPack && typeof wizardSpecPack === 'object') {
    try {
      const safeSpecMd = redactSecrets(
        String(wizardSpecPack.specMarkdown || '').trim()
          || generateWizardSpecMarkdown({
            displayTitle: effectiveTitle,
            slug,
            brief: safeBrief,
            productType: presetId,
            profiles,
            tier,
            riskProfile,
            ndaLevel,
            answers: wizardSpecPack.answers || {},
            referenceDocs,
            donorPaths,
            createdDate: safeDate,
          }),
      );
      const featureMd = String(wizardSpecPack.acceptanceFeature || '').trim()
        || generateWizardAcceptanceFeature({ displayTitle: effectiveTitle, slug });
      const lint = lintSpecMarkdown(safeSpecMd, { profile: riskProfile, acceptanceTexts: [featureMd] });
      specScore = lint.score;
      specGateEligible = lint.gateEligible;

      if (await writeTextAtomicLf(path.join(targetPath, 'spec', 'SPEC.md'), safeSpecMd, writeOpts)) filesWritten.push('spec/SPEC.md');
      if (await writeTextAtomicLf(path.join(targetPath, 'spec', 'acceptance', '01-core-journey.feature'), featureMd, writeOpts)) filesWritten.push('spec/acceptance/01-core-journey.feature');

      if (await writeJsonAtomicLf(path.join(targetPath, '.df-spec-studio.json'), {
        preset: wizardSpecPack.wizardMode || 'standard',
        productType: presetId === 'empty' ? 'webapp' : presetId,
        manualProfile: riskProfile,
        answers: safeAnswers,
        updatedAtUtc: ts,
      }, writeOpts)) filesWritten.push('.df-spec-studio.json');

      const adrMd = redactSecrets(
        String(wizardSpecPack.adrMarkdown || '').trim()
          || generateWizardAdrMarkdown({
            displayTitle: effectiveTitle,
            slug,
            profiles,
            tier,
            riskProfile,
            ndaLevel,
            createdDate: safeDate,
          }),
      );
      if (await writeTextAtomicLf(path.join(targetPath, 'docs', 'adr', '0001-stack-selection.md'), adrMd, writeOpts)) filesWritten.push('docs/adr/0001-stack-selection.md');

      const hasUi = Array.isArray(profiles) && (profiles.includes('ts-web') || profiles.includes('flutter-app'));
      const tasksPack = generateWizardStarterTasks({
        displayTitle: effectiveTitle,
        slug,
        profiles,
        tier,
        hasUi,
        hasSpec: true,
        createdDate: safeDate,
      });
      if (await writeTextAtomicLf(path.join(targetPath, 'tasks', 'INDEX.md'), tasksPack.indexMd, writeOpts)) filesWritten.push('tasks/INDEX.md');
      for (const card of tasksPack.cards) {
        const cardPath = path.join(targetPath, 'tasks', card.filename);
        if (await writeTextAtomicLf(cardPath, card.content, writeOpts)) filesWritten.push(`tasks/${card.filename}`);
      }

      const manifest = {
        schema_id: 'df.wizard-manifest.v1',
        slug,
        displayTitle: effectiveTitle,
        wizardMode: String(wizardSpecPack.wizardMode || 'standard'),
        preset: presetId,
        profiles: Array.isArray(profiles) ? profiles : [],
        tier,
        riskProfile,
        ndaLevel,
        designArchetype,
        specLintScore: lint.score,
        specGateEligible: lint.gateEligible,
        uiSpecPass: Boolean(uiSpecValidation?.pass),
        briefPreview: safeBrief.slice(0, 400),
        referenceDocs: safeRefDocs,
        donorPaths: safeDonors,
        createdAtUtc: ts,
      };
      if (await writeJsonAtomicLf(path.join(targetPath, 'intake', 'wizard-manifest.v1.json'), manifest, writeOpts)) filesWritten.push('intake/wizard-manifest.v1.json');
    } catch (err) {
      warnings.push(`WIZARD_PACK_WRITE_FAILED:${err?.message || err}`);
    }
  }

  return {
    filesWritten,
    warnings,
    verification: {
      specScore,
      specGateEligible,
      uiSpecPass: Boolean(uiSpecValidation?.pass),
      uiSpecBlockers: Number(uiSpecValidation?.blockerCount || 0),
    },
  };
}

export function sanitizeWizardDraft(rawDraft = {}) {
  const src = rawDraft && typeof rawDraft === 'object' ? rawDraft : {};
  const str = (v, max = 1024) => redactSecrets(String(v ?? '')).slice(0, max);
  const cleanAnswers = {};
  if (src.answers && typeof src.answers === 'object') {
    for (const [k, v] of Object.entries(src.answers)) {
      if (/^[a-z0-9_-]{1,40}$/i.test(k)) {
        cleanAnswers[k] = redactSecrets(String(v ?? '')).slice(0, 400);
      }
    }
  }
  return {
    activeStep: Math.max(1, Math.min(6, Math.round(Number(src.activeStep) || 1))),
    wizardViewMode: src.wizardViewMode === 'all' ? 'all' : 'wizard',
    wizardMode: ['lite', 'standard', 'full'].includes(src.wizardMode) ? src.wizardMode : 'standard',
    folderMode: src.folderMode === 'use_existing_folder' ? 'use_existing_folder' : 'create_in_parent',
    parentDir: str(src.parentDir, 1024),
    existingFolderPath: str(src.existingFolderPath, 1024),
    adoptExisting: Boolean(src.adoptExisting),
    displayTitle: str(src.displayTitle, 120),
    name: str(src.name, 64),
    preset: str(src.preset || 'webapp', 32),
    productType: str(src.productType || 'webapp', 32),
    profiles: Array.isArray(src.profiles) ? src.profiles.map((p) => String(p)).filter((p) => /^[a-z0-9-]+$/.test(p)).slice(0, 12) : [],
    tier: ['C1', 'C2', 'C3'].includes(src.tier) ? src.tier : 'C2',
    riskProfile: ['Lite', 'Standard', 'Full'].includes(src.riskProfile) ? src.riskProfile : 'Standard',
    ndaLevel: ['private-cloud-ai-ok', 'strict-local-only', 'public'].includes(src.ndaLevel) ? src.ndaLevel : 'private-cloud-ai-ok',
    designArchetype: str(src.designArchetype || 'industrial-precision', 64),
    identityMode: ['bespoke', 'family', 'utility-lite'].includes(src.identityMode) ? src.identityMode : 'bespoke',
    githubRepo: str(src.githubRepo, 200),
    initGitRemote: src.initGitRemote !== false,
    leadProviderId: str(src.leadProviderId, 64),
    leadModelId: str(src.leadModelId, 120),
    brief: redactSecrets(String(src.brief ?? '')).slice(0, 8000),
    refDocsRaw: redactSecrets(String(src.refDocsRaw ?? '')).slice(0, 2000),
    answers: cleanAnswers,
    startDate: str(src.startDate, 32),
    plannedTasks: str(src.plannedTasks, 16),
    plannedHours: str(src.plannedHours, 16),
    rateRub: str(src.rateRub ?? '1500', 16),
    plannedAiUsd: str(src.plannedAiUsd, 16),
    riskBufferPct: str(src.riskBufferPct, 16),
    clientContour: Boolean(src.clientContour),
    savedAtUtc: new Date().toISOString(),
  };
}

export async function moveScaffoldEntriesIntoExistingDir(stagingProjectDir, targetDir) {
  const entries = await fs.readdir(stagingProjectDir);
  for (const entry of entries) {
    const src = path.join(stagingProjectDir, entry);
    const dst = path.join(targetDir, entry);
    if (fsSync.existsSync(dst)) {
      continue;
    }
    try {
      await fs.rename(src, dst);
    } catch (err) {
      if (err?.code === 'EXDEV') {
        await fs.cp(src, dst, { recursive: true, force: false, errorOnExist: false });
      } else {
        throw err;
      }
    }
  }
}

export async function makeTempScaffoldParent() {
  return await fs.mkdtemp(path.join(os.tmpdir(), 'df-wiz-stage-'));
}
