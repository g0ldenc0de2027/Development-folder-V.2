import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { discoverWorkspaceTargets, runDfCli } from '../core/df-runner.mjs';
import { resolveScopedPath } from '../core/redaction.mjs';
import {
  CANONICAL_SLUG_RE,
  buildWizardFileTreePreview,
  evaluateWizardReadiness,
  slugifyProjectName,
} from '../core/project-wizard-logic.mjs';
import {
  makeTempScaffoldParent,
  moveScaffoldEntriesIntoExistingDir,
  runWizardPreflight,
  runWizardRecommend,
  sanitizeWizardDraft,
  writeWizardEnrichmentArtifacts,
} from '../core/project-wizard-io.mjs';

const execFileAsync = promisify(execFile);

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_')) delete env[key];
  }
  env.GCM_INTERACTIVE = 'never';
  env.LC_ALL = 'C';
  return env;
}

const MAX_RECENT_WORKSPACES = 12;
const CLOUD_SYNC_SEGMENTS = ['onedrive', 'dropbox', 'google drive', 'googledrive', 'icloud', 'yandexdisk', 'yandex.disk'];
const GH_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function normalizeGithubRepo(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: true, empty: true, slug: '', url: '', webUrl: '' };
  if (/[\s\0;&|`$<>'"]/.test(s) || s.includes('..')) {
    return { ok: false, error: 'INVALID_GITHUB_REPO' };
  }
  let slug = '';
  const cleaned = s.replace(/\/+$/, '').replace(/\.git$/i, '');
  if (GH_SLUG_RE.test(cleaned)) {
    slug = cleaned;
  } else {
    const httpsMatch = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/i.exec(cleaned);
    const sshMatch = /^git@github\.com:([A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/i.exec(cleaned);
    slug = httpsMatch?.[1] || sshMatch?.[1] || '';
  }
  if (!slug || !GH_SLUG_RE.test(slug)) {
    return { ok: false, error: 'INVALID_GITHUB_REPO' };
  }
  return {
    ok: true,
    empty: false,
    slug,
    url: `https://github.com/${slug}.git`,
    webUrl: `https://github.com/${slug}`,
  };
}

export function detectGitOriginRepo(fullPath) {
  if (!fullPath) return null;
  try {
    const gitCfgPath = path.join(fullPath, '.git', 'config');
    const st = fsSync.statSync(gitCfgPath);
    if (!st.isFile()) return null;
    const raw = fsSync.readFileSync(gitCfgPath, 'utf8');
    const secMatch = /\[remote\s+"origin"\]([\s\S]*?)(?:\r?\n\[|$)/i.exec(raw);
    if (!secMatch) return null;
    const urlMatch = /^\s*url\s*=\s*(.+)$/m.exec(secMatch[1]);
    if (!urlMatch) return null;
    const norm = normalizeGithubRepo(urlMatch[1].trim());
    return norm.ok && !norm.empty ? { slug: norm.slug, url: norm.url, webUrl: norm.webUrl } : null;
  } catch {
    return null;
  }
}

export async function applyGitOriginRemote(projectPath, repoUrl, { initGit = true } = {}) {
  const norm = normalizeGithubRepo(repoUrl);
  if (!norm.ok || norm.empty) return { ok: false, reason: 'INVALID_GITHUB_REPO' };
  let initializedGit = false;
  const gitOpts = { cwd: projectPath, env: cleanGitEnv(), timeout: 6000, windowsHide: true };
  try {
    const hasGit = fsSync.existsSync(path.join(projectPath, '.git'));
    if (!hasGit) {
      if (!initGit) return { ok: false, reason: 'GIT_NOT_INITIALIZED' };
      await execFileAsync('git', ['-C', projectPath, 'init'], gitOpts);
      initializedGit = true;
    }
    let hasOrigin = false;
    try {
      await execFileAsync('git', ['-C', projectPath, 'remote', 'get-url', 'origin'], gitOpts);
      hasOrigin = true;
    } catch {}
    const action = hasOrigin ? 'set-url' : 'add';
    await execFileAsync('git', ['-C', projectPath, 'remote', action, 'origin', norm.url], gitOpts);
    return { ok: true, action, url: norm.url, initializedGit };
  } catch (err) {
    return { ok: false, reason: err?.message || 'GIT_REMOTE_FAILED', initializedGit };
  }
}

export const DESIGN_ARCHETYPES = Object.freeze([
  { id: 'ai-agent-workbench', label: 'AI Agent Workbench' },
  { id: 'industrial-precision', label: 'Industrial Precision' },
  { id: 'telemetry-finops', label: 'Telemetry & FinOps' },
  { id: 'clinical-calm', label: 'Clinical Calm' },
  { id: 'editorial-magazine', label: 'Editorial Magazine' },
  { id: 'commerce-luxury', label: 'Commerce Luxury' },
]);

const PRESET_DEFAULT_ARCHETYPE = Object.freeze({
  site: 'editorial-magazine',
  webapp: 'industrial-precision',
  service: 'ai-agent-workbench',
  mobile: 'clinical-calm',
  bot: 'ai-agent-workbench',
  empty: 'industrial-precision',
});

export const WORKSPACE_PRESETS = Object.freeze([
  { id: 'site', icon: 'globe', title: 'Сайт / Лендинг', desc: 'HTML/Vite, адаптив, SEO', profiles: ['ts-web'], archetype: 'editorial-magazine' },
  { id: 'webapp', icon: 'layout-sidebar', title: 'Веб-приложение', desc: 'TS/Web + API + тесты', profiles: ['ts-web', 'py-api'], archetype: 'industrial-precision' },
  { id: 'service', icon: 'terminal', title: 'Сервис / API', desc: 'Бэкенд Python/Node/Go', profiles: ['py-api'], archetype: 'ai-agent-workbench' },
  { id: 'mobile', icon: 'contrast', title: 'Мобильное', desc: 'Flutter кроссплатформа', profiles: ['flutter-app'], archetype: 'clinical-calm' },
  { id: 'bot', icon: 'bot', title: 'Бот / Автоматизация', desc: 'Скрипты, очереди, CLI', profiles: ['py-api'], archetype: 'ai-agent-workbench' },
  { id: 'empty', icon: 'folder', title: 'Пустая папка', desc: 'С нуля без шаблона', profiles: [], archetype: 'industrial-precision' },
]);

function isUncPath(p) {
  const s = String(p || '').trim();
  return s.startsWith('\\\\') || s.startsWith('//');
}

function detectFolderMarkers(fullPath) {
  const existsDir = (rel) => {
    try { return fsSync.statSync(path.join(fullPath, rel)).isDirectory(); } catch { return false; }
  };
  const existsFile = (rel) => {
    try { return fsSync.statSync(path.join(fullPath, rel)).isFile(); } catch { return false; }
  };
  const hasGit = existsDir('.git') || existsFile('.git');
  const hasTz = existsDir('spec') || existsFile('ТЗ.md') || existsFile('spec/spec.md');
  const hasDf = existsFile('AGENTS.md') || existsFile('.etalon.json') || existsFile('scripts/df.ps1');
  const hasPackageJson = existsFile('package.json');
  return { hasGit, hasTz, hasDf, hasPackageJson };
}

export function inspectWorkspaceFolder(rawPath) {
  const raw = String(rawPath || '').trim();
  if (!raw) {
    return { ok: false, reason: 'EMPTY_FOLDER_PATH', path: '', name: '', exists: false, isDirectory: false, warnings: [], markers: {} };
  }
  const warnings = [];
  if (isUncPath(raw)) warnings.push('UNC_NETWORK_PATH');
  if (CLOUD_SYNC_SEGMENTS.some((seg) => raw.toLowerCase().includes(seg))) warnings.push('CLOUD_SYNC_FOLDER_RISK');

  let fullPath = '';
  try {
    fullPath = path.resolve(raw);
  } catch {
    return { ok: false, reason: 'INVALID_FOLDER_PATH', path: raw, name: '', exists: false, isDirectory: false, warnings, markers: {} };
  }
  const name = path.basename(fullPath) || fullPath;

  let st = null;
  try {
    st = fsSync.statSync(fullPath);
  } catch {
    return { ok: false, reason: 'FOLDER_NOT_FOUND', path: fullPath, name, exists: false, isDirectory: false, warnings, markers: {} };
  }
  if (!st.isDirectory()) {
    return { ok: false, reason: 'PATH_NOT_DIRECTORY', path: fullPath, name, exists: true, isDirectory: false, warnings, markers: {} };
  }
  try {
    const lst = fsSync.lstatSync(fullPath);
    if (lst.isSymbolicLink()) warnings.push('SYMLINK_OR_JUNCTION_PATH');
  } catch {}

  return {
    ok: true,
    path: fullPath,
    name,
    exists: true,
    isDirectory: true,
    warnings,
    markers: detectFolderMarkers(fullPath),
    githubRepo: detectGitOriginRepo(fullPath),
  };
}

export async function pickWorkspaceFolderNativeWindows(initialPath = '') {
  if (process.platform !== 'win32') {
    return { ok: false, canceled: false, path: '', reason: 'NATIVE_PICKER_WINDOWS_ONLY' };
  }
  const safeInit = String(initialPath || '').trim();
  const script = [
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dlg.Description = "Выберите или создайте папку проекта"',
    '$dlg.UseDescriptionForTitle = $true',
    '$dlg.ShowNewFolderButton = $true',
    safeInit && fsSync.existsSync(safeInit) ? '$dlg.SelectedPath = $env:DF_WS_PICKER_INIT' : '',
    '$r = $dlg.ShowDialog()',
    'if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }',
  ].filter(Boolean).join('; ');
  try {
    const pwshBin = fsSync.existsSync('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
      ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
      : 'pwsh';
    const { stdout } = await execFileAsync(pwshBin, ['-NoLogo', '-NoProfile', '-STA', '-Command', script], {
      timeout: 120000,
      windowsHide: false,
      env: { ...process.env, DF_WS_PICKER_INIT: safeInit },
    });
    const picked = String(stdout || '').trim();
    if (!picked) return { ok: true, canceled: true, path: '' };
    return { ok: true, canceled: false, path: picked, inspected: inspectWorkspaceFolder(picked) };
  } catch (err) {
    return { ok: false, canceled: false, path: '', reason: err?.message || 'NATIVE_PICKER_FAILED' };
  }
}

export function createWorkspacePickerModule() {
  return {
    id: 'workspace-picker',
    tools: [
      {
        name: 'app_workspace_action',
        title: 'Workspace / Project Folder Picker & Creator',
        description: 'Pick, inspect, open an arbitrary project folder, or create a new project folder using a preset or df new profiles.',
        authPolicy: (args) => {
          const a = args?.action;
          if (a === 'pick_folder' || a === 'inspect_folder' || a === 'wizard_preflight' || a === 'wizard_recommend') return 'public-read';
          if (a === 'wizard_draft_load') return 'authenticated-read';
          if (a === 'create_project' && args?.dryRun === true) return 'public-read';
          if (a === 'create_project') return 'confirmed-write';
          return 'authenticated-write';
        },
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: {
              type: 'string',
              enum: [
                'pick_folder', 'inspect_folder', 'open_folder', 'create_project', 'bind_github_repo',
                'wizard_preflight', 'wizard_recommend', 'wizard_draft_save', 'wizard_draft_load', 'wizard_draft_clear',
              ],
            },
            folderPath: { type: 'string', maxLength: 1024 },
            folderMode: { type: 'string', enum: ['create_in_parent', 'use_existing_folder'] },
            existingFolderPath: { type: 'string', maxLength: 1024 },
            adoptExisting: { type: 'boolean' },
            parentDir: { type: 'string', maxLength: 1024 },
            name: { type: 'string', maxLength: 64 },
            displayTitle: { type: 'string', maxLength: 120 },
            preset: { type: 'string', enum: ['site', 'webapp', 'service', 'mobile', 'bot', 'empty'] },
            productType: { type: 'string', enum: ['webapp', 'site', 'service', 'desktop', 'mobile', 'bot'] },
            wizardMode: { type: 'string', enum: ['lite', 'standard', 'full'] },
            identityMode: { type: 'string', enum: ['bespoke', 'family', 'utility-lite'] },
            designArchetype: { type: 'string', enum: ['ai-agent-workbench', 'industrial-precision', 'telemetry-finops', 'clinical-calm', 'editorial-magazine', 'commerce-luxury', 'tactile-warmth', 'creator-audio-daw'] },
            profiles: { type: 'array', items: { type: 'string', maxLength: 32 }, maxItems: 12 },
            tier: { type: 'string', enum: ['C1', 'C2', 'C3'] },
            riskProfile: { type: 'string', enum: ['Lite', 'Standard', 'Full'] },
            ndaLevel: { type: 'string', maxLength: 48 },
            clientContour: { type: 'boolean' },
            githubRepo: { type: 'string', maxLength: 200 },
            initGitRemote: { type: 'boolean' },
            leadProviderId: { type: 'string', maxLength: 64 },
            leadModelId: { type: 'string', maxLength: 120 },
            brief: { type: 'string', maxLength: 8000 },
            answers: { type: 'object', additionalProperties: true },
            referenceDocs: { type: 'array', items: { type: 'string', maxLength: 260 }, maxItems: 20 },
            donorPaths: { type: 'array', items: { type: 'string', maxLength: 400 }, maxItems: 12 },
            wizardSpecPack: { type: 'object', additionalProperties: true },
            draft: { type: 'object', additionalProperties: true },
            startDate: { type: 'string', maxLength: 32 },
            plannedTasks: { type: 'integer', minimum: 1, maximum: 10000 },
            plannedHours: { type: 'number', minimum: 1, maximum: 50000 },
            rateRub: { type: 'number', minimum: 0, maximum: 1000000 },
            plannedAiUsd: { type: 'number', minimum: 0, maximum: 1000000 },
            riskBufferPct: { type: 'number', minimum: 0, maximum: 100 },
            dryRun: { type: 'boolean' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');

          if (action === 'pick_folder') {
            return await pickWorkspaceFolderNativeWindows(args?.folderPath || roots?.devFolderRoot || '');
          }

          if (action === 'inspect_folder') {
            return inspectWorkspaceFolder(args?.folderPath || '');
          }

          if (action === 'open_folder') {
            const inspected = inspectWorkspaceFolder(args?.folderPath || '');
            if (!inspected.ok) return inspected;
            await store.mutateControlConfig((cfg) => {
              const prev = Array.isArray(cfg.recentWorkspaces) ? cfg.recentWorkspaces : [];
              const entry = {
                path: inspected.path,
                name: inspected.name,
                markers: inspected.markers,
                warnings: inspected.warnings,
                openedAtUtc: new Date().toISOString(),
              };
              cfg.activeWorkspacePath = inspected.path;
              cfg.recentWorkspaces = [
                entry,
                ...prev.filter((r) => String(r?.path || '').toLowerCase() !== inspected.path.toLowerCase()),
              ].slice(0, MAX_RECENT_WORKSPACES);
            });
            await store.appendOperatorAudit('workspace_open', inspected.name, inspected.path);
            return { ok: true, activeWorkspace: inspected };
          }

          if (action === 'bind_github_repo') {
            const inspected = inspectWorkspaceFolder(args?.folderPath || '');
            if (!inspected.ok) return inspected;
            const normRepo = normalizeGithubRepo(args?.githubRepo || '');
            if (!normRepo.ok) throw new Error('INVALID_GITHUB_REPO');
            const repoObj = normRepo.empty ? null : { slug: normRepo.slug, url: normRepo.url, webUrl: normRepo.webUrl, updatedAtUtc: new Date().toISOString() };
            const pathKey = inspected.path.toLowerCase();
            await store.mutateControlConfig((cfg) => {
              const nextRepos = { ...(cfg.projectRepos || {}) };
              if (repoObj) nextRepos[pathKey] = repoObj;
              else delete nextRepos[pathKey];
              cfg.projectRepos = nextRepos;
              if (Array.isArray(cfg.recentWorkspaces)) {
                cfg.recentWorkspaces = cfg.recentWorkspaces.map((r) => (
                  String(r?.path || '').toLowerCase() === pathKey ? { ...r, githubRepo: repoObj ? { slug: repoObj.slug, url: repoObj.url, webUrl: repoObj.webUrl } : null } : r
                ));
              }
            });
            let gitRemote = null;
            if (repoObj && (inspected.markers?.hasGit || args?.initGitRemote)) {
              gitRemote = await applyGitOriginRemote(inspected.path, repoObj.url, { initGit: Boolean(args?.initGitRemote) });
            }
            await store.appendOperatorAudit('workspace_bind_github', inspected.name, repoObj ? repoObj.slug : 'unbound');
            return { ok: true, path: inspected.path, githubRepo: repoObj, gitRemote };
          }

          if (action === 'wizard_preflight') {
            return await runWizardPreflight({
              folderMode: args?.folderMode,
              parentDir: args?.parentDir || (roots?.devFolderRoot ? path.join(roots.devFolderRoot, 'Projects') : ''),
              existingFolderPath: args?.existingFolderPath || args?.folderPath || '',
              name: args?.name,
              displayTitle: args?.displayTitle,
              githubRepo: args?.githubRepo,
              adoptExisting: Boolean(args?.adoptExisting),
              profiles: args?.profiles,
            });
          }

          if (action === 'wizard_recommend') {
            return await runWizardRecommend({
              brief: args?.brief,
              productType: args?.productType || args?.preset || 'webapp',
              wizardMode: args?.wizardMode || 'standard',
              answers: args?.answers,
              ndaLevel: args?.ndaLevel || 'private-cloud-ai-ok',
              slug: args?.name,
              displayTitle: args?.displayTitle,
              identityMode: args?.identityMode || 'bespoke',
              referenceDocs: args?.referenceDocs,
              donorPaths: args?.donorPaths,
              clientContour: Boolean(args?.clientContour),
            });
          }

          if (action === 'wizard_draft_save') {
            const safeDraft = sanitizeWizardDraft(args?.draft || {});
            await store.mutateControlConfig((cfg) => {
              cfg.projectWizardDraft = safeDraft;
            });
            await store.appendOperatorAudit('wizard_draft_save', safeDraft.name || safeDraft.displayTitle || 'draft', `step=${safeDraft.activeStep}`);
            return { ok: true, draft: safeDraft };
          }

          if (action === 'wizard_draft_load') {
            const cfg = store.getConfig?.() || {};
            return { ok: true, draft: cfg.projectWizardDraft || null };
          }

          if (action === 'wizard_draft_clear') {
            await store.mutateControlConfig((cfg) => {
              delete cfg.projectWizardDraft;
            });
            await store.appendOperatorAudit('wizard_draft_clear', 'draft', 'cleared');
            return { ok: true };
          }

          if (action === 'create_project') {
            const folderMode = args?.folderMode === 'use_existing_folder' ? 'use_existing_folder' : 'create_in_parent';
            const rawName = String(args?.name || '').trim();
            const displayTitle = String(args?.displayTitle || rawName).trim();
            const presetObj = WORKSPACE_PRESETS.find((p) => p.id === args?.preset) || WORKSPACE_PRESETS[1];
            const profiles = Array.isArray(args?.profiles) && args.profiles.length > 0
              ? args.profiles.map((p) => String(p).trim()).filter((p) => /^[a-z0-9-]+$/.test(p))
              : presetObj.profiles;
            const isEmptyPreset = profiles.length === 0 || presetObj.id === 'empty';

            if (isEmptyPreset) {
              if (!/^[a-z0-9][a-z0-9_-]{1,48}$/i.test(rawName)) {
                throw new Error('INVALID_PROJECT_NAME: use 2-49 alphanumeric, dash, or underscore characters');
              }
            } else if (!CANONICAL_SLUG_RE.test(rawName)) {
              const suggestedSlug = slugifyProjectName(rawName || displayTitle);
              return {
                ok: false,
                recoverable: true,
                code: 'INVALID_PROJECT_SLUG',
                suggestedSlug,
                guidance: `Имя для профилей DF должно быть строчным ASCII (^[a-z][a-z0-9-]{1,48}$). Предложение: «${suggestedSlug}».`,
              };
            }
            const name = rawName;
            const normRepo = normalizeGithubRepo(args?.githubRepo || '');
            if (!normRepo.ok) throw new Error('INVALID_GITHUB_REPO');
            const repoEntry = normRepo.empty ? null : { slug: normRepo.slug, url: normRepo.url, webUrl: normRepo.webUrl };
            const leadProviderId = String(args?.leadProviderId || '').trim().slice(0, 64);
            const leadModelId = String(args?.leadModelId || '').trim().slice(0, 120);
            const briefText = typeof args?.brief === 'string' ? args.brief.trim().slice(0, 8000) : '';
            const initGitRemote = args?.initGitRemote !== false;
            const referenceDocs = Array.isArray(args?.referenceDocs) ? args.referenceDocs.map((s) => String(s).trim()).filter(Boolean).slice(0, 20) : [];
            const donorPaths = Array.isArray(args?.donorPaths) ? args.donorPaths.map((s) => String(s).trim()).filter(Boolean).slice(0, 12) : [];

            let parentDir = '';
            let targetPath = '';
            if (folderMode === 'use_existing_folder') {
              const exRaw = String(args?.existingFolderPath || '').trim();
              if (!exRaw) throw new Error('EXISTING_FOLDER_PATH_REQUIRED');
              targetPath = path.resolve(exRaw);
              parentDir = path.dirname(targetPath);
            } else {
              const defaultParent = roots?.devFolderRoot ? path.join(roots.devFolderRoot, 'Projects') : '';
              const parentRaw = String(args?.parentDir || defaultParent).trim();
              if (!parentRaw) throw new Error('PARENT_DIR_REQUIRED');
              parentDir = path.resolve(parentRaw);
              targetPath = resolveScopedPath(parentDir, name);
            }

            const allowedArchetypes = new Set([...DESIGN_ARCHETYPES.map((a) => a.id), 'tactile-warmth', 'creator-audio-daw']);
            const designArchetype = allowedArchetypes.has(args?.designArchetype)
              ? args.designArchetype
              : (PRESET_DEFAULT_ARCHETYPE[presetObj.id] || 'industrial-precision');
            const tier = ['C1', 'C2', 'C3'].includes(args?.tier) ? args.tier : 'C2';
            const riskProfile = ['Lite', 'Standard', 'Full'].includes(args?.riskProfile) ? args.riskProfile : 'Lite';
            const ndaLevel = String(args?.ndaLevel || 'private-cloud-ai-ok');
            const hasWizardPack = Boolean(args?.wizardSpecPack && typeof args.wizardSpecPack === 'object');

            const warnings = [];
            if (isUncPath(parentDir) || isUncPath(targetPath)) warnings.push('UNC_NETWORK_PATH');
            if (CLOUD_SYNC_SEGMENTS.some((seg) => targetPath.toLowerCase().includes(seg))) warnings.push('CLOUD_SYNC_FOLDER_RISK');

            if (args?.dryRun === true) {
              const fileTreePreview = buildWizardFileTreePreview({
                slug: name,
                profiles,
                clientContour: Boolean(args?.clientContour),
                hasBrief: Boolean(briefText),
                hasSpec: hasWizardPack,
                hasUi: profiles.includes('ts-web') || profiles.includes('flutter-app') || hasWizardPack,
                hasAdr: hasWizardPack,
                hasTasks: hasWizardPack,
              });
              const readiness = evaluateWizardReadiness({
                slug: name,
                displayTitle,
                profiles,
                preset: presetObj.id,
                githubParsed: normRepo,
                brief: briefText,
                ndaLevel,
                riskProfile,
                riskFloor: 'Lite',
                designArchetype,
              });
              return {
                ok: true,
                dryRun: true,
                name,
                slug: name,
                displayTitle,
                folderMode,
                parentDir,
                targetPath,
                preset: presetObj.id,
                designArchetype,
                profiles,
                tier,
                riskProfile,
                ndaLevel,
                githubRepo: repoEntry,
                initGitRemote,
                leadProviderId,
                leadModelId,
                hasBrief: Boolean(briefText),
                fileTreePreview,
                readiness,
                warnings,
              };
            }

            let createdProjectPlan = null;
            if (folderMode === 'use_existing_folder') {
              try {
                const st = await fs.lstat(targetPath);
                if (!st.isDirectory()) {
                  return { ok: false, recoverable: true, code: 'PROJECT_DIR_NOT_DIRECTORY', targetPath, guidance: 'По указанному пути находится файл, а не папка.' };
                }
                const existingEntries = await fs.readdir(targetPath);
                if (existingEntries.length > 0 && !args?.adoptExisting) {
                  return { ok: false, recoverable: true, code: 'PROJECT_DIR_ALREADY_EXISTS', targetPath, guidance: `Папка уже содержит ${existingEntries.length} элементов. Включите «Принять существующую папку» или выберите пустую.` };
                }
              } catch (err) {
                if (err?.code === 'ENOENT') {
                  return { ok: false, recoverable: true, code: 'PROJECT_DIR_NOT_FOUND', targetPath, guidance: 'Выбранная папка не существует.' };
                }
                throw err;
              }
            }

            if (isEmptyPreset) {
              if (folderMode !== 'use_existing_folder') {
                let exists = false;
                try {
                  const st = await fs.lstat(targetPath);
                  if (!st.isDirectory()) {
                    return { ok: false, recoverable: true, code: 'PROJECT_DIR_ALREADY_EXISTS', targetPath, guidance: 'По указанному пути уже существует файл.' };
                  }
                  const existingEntries = await fs.readdir(targetPath);
                  if (existingEntries.length > 0 && !args?.adoptExisting) {
                    return { ok: false, recoverable: true, code: 'PROJECT_DIR_ALREADY_EXISTS', targetPath, guidance: `Папка «${name}» уже существует и не пуста. Выберите другое имя или откройте её как существующий проект.` };
                  }
                  exists = true;
                } catch (err) {
                  if (err?.code !== 'ENOENT') throw err;
                }
                if (!exists) await fs.mkdir(targetPath, { recursive: true });
              }
            } else {
              const cliArgsBase = [
                'new',
                '-Name', name,
                '-Profiles', profiles.join(','),
                '-Tier', tier,
                '-RiskProfile', riskProfile,
                '-NdaLevel', ndaLevel,
                '-Json',
              ];
              if (args?.clientContour) cliArgsBase.push('-ClientContour');
              if (args?.startDate) cliArgsBase.push('-StartDate', String(args.startDate).slice(0, 32));
              if (Number.isFinite(Number(args?.plannedTasks)) && Number(args?.plannedTasks) > 0) cliArgsBase.push('-PlannedTasks', String(Math.round(Number(args.plannedTasks))));
              if (Number.isFinite(Number(args?.plannedHours)) && Number(args?.plannedHours) > 0) cliArgsBase.push('-PlannedHours', String(Number(args.plannedHours)));
              if (args?.rateRub !== undefined && args?.rateRub !== null && args?.rateRub !== '' && Number.isFinite(Number(args.rateRub))) cliArgsBase.push('-RateRub', String(Number(args.rateRub)));
              if (args?.plannedAiUsd !== undefined && args?.plannedAiUsd !== null && args?.plannedAiUsd !== '' && Number.isFinite(Number(args.plannedAiUsd))) cliArgsBase.push('-PlannedAiUsd', String(Number(args.plannedAiUsd)));
              if (args?.riskBufferPct !== undefined && args?.riskBufferPct !== null && args?.riskBufferPct !== '' && Number.isFinite(Number(args.riskBufferPct))) cliArgsBase.push('-RiskBufferPct', String(Number(args.riskBufferPct)));

              const matchesExistingBase = folderMode === 'use_existing_folder' && path.basename(targetPath).toLowerCase() === name.toLowerCase();
              const useTempMerge = folderMode === 'use_existing_folder' && (!matchesExistingBase || Boolean(args?.adoptExisting));
              if (useTempMerge) {
                const tmpParent = await makeTempScaffoldParent();
                try {
                  const res = await runDfCli(roots, [...cliArgsBase, '-Destination', tmpParent], { timeoutMs: 25000 });
                  if (!res?.ok) {
                    return { ok: false, targetPath, error: res?.error || 'DF_NEW_FAILED', warnings, cliResult: res };
                  }
                  createdProjectPlan = res.data?.projectPlan || null;
                  await moveScaffoldEntriesIntoExistingDir(path.join(tmpParent, name), targetPath);
                } finally {
                  await fs.rm(tmpParent, { recursive: true, force: true }).catch(() => {});
                }
              } else {
                const res = await runDfCli(roots, [...cliArgsBase, '-Destination', parentDir], { timeoutMs: 25000 });
                if (!res?.ok) {
                  return { ok: false, targetPath, error: res?.error || 'DF_NEW_FAILED', warnings, cliResult: res };
                }
                createdProjectPlan = res.data?.projectPlan || null;
              }
            }

            const nowIso = new Date().toISOString();
            const enriched = await writeWizardEnrichmentArtifacts({
              targetPath,
              slug: name,
              displayTitle,
              presetId: presetObj.id,
              designArchetype,
              designConcept: args?.wizardSpecPack?.designConcept || null,
              uiSpec: args?.wizardSpecPack?.uiSpec || null,
              profiles,
              tier,
              riskProfile,
              ndaLevel,
              githubRepo: repoEntry,
              leadProviderId,
              leadModelId,
              briefText,
              referenceDocs,
              donorPaths,
              wizardSpecPack: hasWizardPack ? args.wizardSpecPack : null,
              adoptExisting: folderMode === 'use_existing_folder' && Boolean(args?.adoptExisting),
              nowIso,
            });
            warnings.push(...enriched.warnings);

            let gitRemote = null;
            if (repoEntry && initGitRemote) {
              if (fsSync.existsSync(path.join(targetPath, '.git'))) {
                try {
                  const { stdout: curOrigin } = await execFileAsync('git', ['-C', targetPath, 'remote', 'get-url', 'origin'], {
                    cwd: targetPath,
                    env: cleanGitEnv(),
                    timeout: 5000,
                    windowsHide: true,
                  });
                  const curNorm = normalizeGithubRepo(String(curOrigin || '').trim());
                  if (!curNorm.ok || curNorm.empty || curNorm.slug.toLowerCase() !== repoEntry.slug.toLowerCase()) {
                    return {
                      ok: false,
                      recoverable: true,
                      code: 'GIT_REMOTE_CONFLICT',
                      targetPath,
                      existingOrigin: String(curOrigin || '').trim().slice(0, 160),
                      requestedOrigin: repoEntry.slug,
                      guidance: `В каталоге уже настроен origin (запрошен «${repoEntry.slug}»). Перезапись заблокирована.`,
                    };
                  }
                } catch {
                  // origin remote not yet configured — safe to proceed
                }
              }
              gitRemote = await applyGitOriginRemote(targetPath, repoEntry.url, { initGit: true });
              if (gitRemote && gitRemote.ok === false) {
                warnings.push(`GIT_REMOTE_FAILED:${gitRemote.reason || gitRemote.error || 'unknown'}`);
              }
            }

            const inspected = inspectWorkspaceFolder(targetPath);
            await store.mutateControlConfig((cfg) => {
              const prev = Array.isArray(cfg.recentWorkspaces) ? cfg.recentWorkspaces : [];
              const entry = {
                path: inspected.path || targetPath,
                name,
                markers: inspected.markers || {},
                warnings,
                githubRepo: repoEntry,
                openedAtUtc: nowIso,
              };
              cfg.activeWorkspacePath = entry.path;
              cfg.recentWorkspaces = [
                entry,
                ...prev.filter((r) => String(r?.path || '').toLowerCase() !== entry.path.toLowerCase()),
              ].slice(0, MAX_RECENT_WORKSPACES);
              if (repoEntry) {
                cfg.projectRepos = {
                  ...(cfg.projectRepos || {}),
                  [entry.path.toLowerCase()]: { ...repoEntry, updatedAtUtc: nowIso },
                };
              }
              if (createdProjectPlan) {
                cfg.projectPlans = { ...(cfg.projectPlans || {}), [name]: createdProjectPlan };
              }
            });
            await store.appendOperatorAudit('workspace_create', name, `preset=${presetObj.id}, profiles=${profiles.join(',')}${repoEntry ? `, repo=${repoEntry.slug}` : ''}`);
            return {
              ok: true,
              dryRun: false,
              slug: name,
              displayTitle,
              activeWorkspace: inspected,
              profiles,
              githubRepo: repoEntry,
              gitRemote,
              hasBrief: Boolean(briefText),
              filesWritten: enriched.filesWritten,
              verification: enriched.verification,
              warnings,
            };
          }

          throw new Error(`UNSUPPORTED_WORKSPACE_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const { roots, controlConfig } = ctx;
      const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(roots);
      const savedRepos = controlConfig?.projectRepos && typeof controlConfig.projectRepos === 'object' ? controlConfig.projectRepos : {};
      const resolveRepoForPath = (pPath, fallback = null) => {
        const key = String(pPath || '').trim().toLowerCase();
        if (key && savedRepos[key]?.slug) return { slug: savedRepos[key].slug, url: savedRepos[key].url || '', webUrl: savedRepos[key].webUrl || '' };
        if (fallback?.slug) return fallback;
        return pPath ? detectGitOriginRepo(pPath) : null;
      };
      const discoveredProjects = targets
        .filter((t) => t.kind === 'project' || t.kind === 'v2_main')
        .map((t) => ({
          id: t.id,
          name: t.name || t.label || t.id,
          path: t.path,
          kind: t.kind,
          markers: t.path ? detectFolderMarkers(t.path) : {},
          githubRepo: resolveRepoForPath(t.path),
        }));

      const activePath = String(controlConfig?.activeWorkspacePath || roots?.v2Root || discoveredProjects[0]?.path || '');
      const recentWorkspaces = (Array.isArray(controlConfig?.recentWorkspaces) ? controlConfig.recentWorkspaces : [])
        .map((r) => ({ ...r, githubRepo: resolveRepoForPath(r?.path, r?.githubRepo || null) }));
      const activeProject = activePath
        ? (discoveredProjects.find((p) => p.path?.toLowerCase() === activePath.toLowerCase())
          || recentWorkspaces.find((p) => p.path?.toLowerCase() === activePath.toLowerCase())
          || { name: path.basename(activePath) || activePath, path: activePath, markers: {}, githubRepo: resolveRepoForPath(activePath) })
        : null;

      return {
        data: {
          activeWorkspacePath: activePath,
          activeProject,
          recentWorkspaces,
          discoveredProjects,
          projectRepos: savedRepos,
          presets: WORKSPACE_PRESETS,
          designArchetypes: DESIGN_ARCHETYPES,
          defaultParentDir: roots?.devFolderRoot ? path.join(roots.devFolderRoot, 'Projects') : '',
        },
      };
    },
  };
}
