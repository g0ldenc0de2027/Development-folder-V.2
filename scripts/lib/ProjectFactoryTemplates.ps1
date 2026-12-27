#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Add-FactoryStackTemplates {
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$files,
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][System.Collections.Generic.HashSet[string]]$seenProf,
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [Parameter(Mandatory)][string]$Tier,
        [Parameter(Mandatory)][string]$NdaLevel,
        [Parameter(Mandatory)][string]$IdentityMode,
        [Parameter(Mandatory)][string]$PaletteMode,
        [AllowEmptyString()][string]$DesignArchetype = ''
    )
    if ($seenProf.Contains('ts-web')) {
        $files['.npmrc'] = "# pnpm 7-day release quarantine (minutes); npm 12+ uses min-release-age=7`nminimum-release-age=10080`nsave-exact=true"
        $pkg = [ordered]@{
            name            = $Name
            version         = '0.1.0'
            private         = $true
            scripts         = [ordered]@{ test = 'vitest run'; typecheck = 'tsc --noEmit' }
            devDependencies = [ordered]@{
                typescript = '5.7.3'
                vitest     = '3.0.0'
            }
        }
        $files['package.json'] = (($pkg | ConvertTo-Json -Depth 6) -replace "`r`n", "`n")
        $tsconfigObj = [ordered]@{
            compilerOptions = [ordered]@{
                target           = 'ES2022'
                module           = 'ESNext'
                moduleResolution = 'bundler'
                strict           = $true
                noEmit           = $true
                skipLibCheck     = $true
            }
            include = @('src', 'tests')
        }
        $files['tsconfig.json'] = (($tsconfigObj | ConvertTo-Json -Depth 6) -replace "`r`n", "`n")
        $files['src/index.ts'] = "export function health(): string {`n  return 'ok';`n}"
        $files['src/i18n.ts'] = @'
export const SUPPORTED_LOCALES = ['ru', 'en', 'de', 'fr', 'es', 'it', 'pt', 'zh', 'ja', 'ar'] as const;
export type LocaleCode = (typeof SUPPORTED_LOCALES)[number];
export type TextDirection = 'ltr' | 'rtl';

export const LOCALE_DIR: Record<LocaleCode, TextDirection> = {
  ru: 'ltr',
  en: 'ltr',
  de: 'ltr',
  fr: 'ltr',
  es: 'ltr',
  it: 'ltr',
  pt: 'ltr',
  zh: 'ltr',
  ja: 'ltr',
  ar: 'rtl',
};

export const MESSAGES: Record<LocaleCode, { appReady: string; statusOk: string }> = {
  ru: { appReady: 'Готово', statusOk: 'ОК' },
  en: { appReady: 'Ready', statusOk: 'OK' },
  de: { appReady: 'Bereit', statusOk: 'OK' },
  fr: { appReady: 'Prêt', statusOk: 'OK' },
  es: { appReady: 'Listo', statusOk: 'OK' },
  it: { appReady: 'Pronto', statusOk: 'OK' },
  pt: { appReady: 'Pronto', statusOk: 'OK' },
  zh: { appReady: '就绪', statusOk: 'OK' },
  ja: { appReady: '準備完了', statusOk: 'OK' },
  ar: { appReady: 'جاهز', statusOk: 'حسناً' },
};

export function normalizeLocale(input: string | null | undefined, fallback: LocaleCode = 'ru'): LocaleCode {
  const base = String(input ?? '').trim().toLowerCase().split(/[-_]/)[0];
  return (SUPPORTED_LOCALES as readonly string[]).includes(base) ? (base as LocaleCode) : fallback;
}

export function translate(locale: LocaleCode, key: keyof (typeof MESSAGES)['en']): string {
  return MESSAGES[locale]?.[key] ?? MESSAGES.en[key];
}
'@
        $files['src/preferences.ts'] = @'
import { type LocaleCode, normalizeLocale } from './i18n';

export const THEME_MODES = ['system', 'light', 'dark'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export interface UserPreferences {
  locale: LocaleCode;
  theme: ThemeMode;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  locale: 'ru',
  theme: 'system',
};

export function normalizeTheme(input: string | null | undefined): ThemeMode {
  const candidate = String(input ?? '').trim().toLowerCase();
  return (THEME_MODES as readonly string[]).includes(candidate) ? (candidate as ThemeMode) : 'system';
}

export function parsePreferences(raw: string | null | undefined): UserPreferences {
  if (!raw) return { ...DEFAULT_PREFERENCES };
  try {
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return {
      locale: normalizeLocale(parsed?.locale, DEFAULT_PREFERENCES.locale),
      theme: normalizeTheme(parsed?.theme),
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}
'@
        $files['tests/index.test.ts'] = "import { describe, expect, it } from 'vitest';`nimport { health } from '../src/index';`ndescribe('health', () => {`n  it('returns ok', () => {`n    expect(health()).toBe('ok');`n  });`n});"
        if ($seenProf.Contains('py-api')) {
            $files['src/api-client.ts'] = @'
export interface RequestItem {
  id: string;
  org_id: string;
  title: string;
  amount: number;
  created_date: string;
}

export interface ApiResult<T> {
  ok: boolean;
  retryable: boolean;
  data: T | null;
  error: string | null;
}

export async function fetchRequests(
  baseUrl: string,
  orgId: string,
  period: { from?: string; to?: string } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult<RequestItem[]>> {
  const qs = new URLSearchParams();
  if (period.from) qs.set('date_from', period.from);
  if (period.to) qs.set('date_to', period.to);
  const url = `${baseUrl.replace(/\/+$/, '')}/api/requests${qs.toString() ? `?${qs.toString()}` : ''}`;
  try {
    const res = await fetchImpl(url, { headers: { 'X-Org-Id': orgId } });
    if (!res.ok) {
      return { ok: false, retryable: res.status >= 500, data: null, error: `HTTP_${res.status}` };
    }
    const body = (await res.json()) as { items?: RequestItem[] };
    return { ok: true, retryable: false, data: Array.isArray(body.items) ? body.items : [], error: null };
  } catch (err) {
    return { ok: false, retryable: true, data: null, error: err instanceof Error ? err.message : 'NETWORK_ERROR' };
  }
}

export async function exportRequestsCsv(
  baseUrl: string,
  orgId: string,
  period: { from?: string; to?: string } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult<string>> {
  const qs = new URLSearchParams();
  if (period.from) qs.set('date_from', period.from);
  if (period.to) qs.set('date_to', period.to);
  const url = `${baseUrl.replace(/\/+$/, '')}/api/requests/export${qs.toString() ? `?${qs.toString()}` : ''}`;
  try {
    const res = await fetchImpl(url, { headers: { 'X-Org-Id': orgId } });
    if (!res.ok) {
      return { ok: false, retryable: res.status >= 500, data: null, error: `HTTP_${res.status}` };
    }
    return { ok: true, retryable: false, data: await res.text(), error: null };
  } catch (err) {
    return { ok: false, retryable: true, data: null, error: err instanceof Error ? err.message : 'NETWORK_ERROR' };
  }
}

export async function createRequestIdempotent(
  baseUrl: string,
  orgId: string,
  idempotencyKey: string,
  payload: { title: string; amount: number; created_date: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult<RequestItem>> {
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Org-Id': orgId,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return { ok: false, retryable: res.status >= 500, data: null, error: `HTTP_${res.status}` };
    }
    return { ok: true, retryable: false, data: (await res.json()) as RequestItem, error: null };
  } catch (err) {
    return { ok: false, retryable: true, data: null, error: err instanceof Error ? err.message : 'NETWORK_ERROR' };
  }
}
'@
            $files['tests/integration.test.ts'] = @'
import { describe, expect, it } from 'vitest';
import { createRequestIdempotent, exportRequestsCsv, fetchRequests } from '../src/api-client';

describe('ts-web + py-api pilot contract', () => {
  it('surfaces retryable error without fake success when API is unreachable', async () => {
    const failFetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const res = await fetchRequests('http://127.0.0.1:8000', 'org-a', { from: '2026-12-01' }, failFetch);
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(true);
    expect(res.data).toBeNull();
  });

  it('forwards X-Org-Id and Idempotency-Key cleanly for export and retries', async () => {
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers['X-Org-Id']).toBe('org-a');
      if (String(url).includes('/export')) {
        return new Response('id,org_id,title,amount,created_date\n1,org-a,Заявка,100,2026-12-10\n', { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'req-1', org_id: 'org-a', title: 'Заявка', amount: 100, created_date: '2026-12-10' }), { status: 200 });
    }) as unknown as typeof fetch;
    const csv = await exportRequestsCsv('http://127.0.0.1:8000', 'org-a', {}, mockFetch);
    const created = await createRequestIdempotent('http://127.0.0.1:8000', 'org-a', 'key-1', { title: 'Заявка', amount: 100, created_date: '2026-12-10' }, mockFetch);
    expect(csv.ok).toBe(true);
    expect(csv.data).toContain('Заявка');
    expect(created.ok).toBe(true);
    expect(created.data?.id).toBe('req-1');
  });
});
'@
        }
    }
    if ($seenProf.Contains('ts-web') -or $seenProf.Contains('flutter-app')) {
        $chosenArch = if ([string]::IsNullOrWhiteSpace($DesignArchetype)) {
            if ($IdentityMode -ceq 'utility-lite') { 'industrial-precision' } elseif ($seenProf.Contains('flutter-app')) { 'expressive-consumer' } else { 'industrial-precision' }
        } else { $DesignArchetype }

        $matchedArch = $null
        $archCatalogPath = Join-Path $ControlPlaneRoot 'control-center\design-system\archetypes.json'
        if (Test-Path -LiteralPath $archCatalogPath -PathType Leaf) {
            try {
                $archCatalog = [IO.File]::ReadAllText($archCatalogPath, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
                $matchedArch = @($archCatalog.archetypes | Where-Object { $_.id -ceq $chosenArch }) | Select-Object -First 1
            } catch {
                $matchedArch = $null
            }
        }

        $dnaAxes = if ($null -ne $matchedArch) {
            [ordered]@{
                domain_mood = @($matchedArch.domainMood)
                grid        = [ordered]@{ system = [string]$matchedArch.grid.system; columns_desktop = [int]$matchedArch.grid.columns_desktop; max_nav_depth = [int]$matchedArch.grid.max_nav_depth }
                density     = if ($IdentityMode -ceq 'utility-lite') { 'compact' } else { [string]$matchedArch.density }
                typography  = [ordered]@{ display_family = [string]$matchedArch.typography.display_family; ui_family = [string]$matchedArch.typography.ui_family; mono_family = [string]$matchedArch.typography.mono_family; tabular_nums = [bool]$matchedArch.typography.tabular_nums; scale_ratio = [double]$matchedArch.typography.scale_ratio }
                color       = [ordered]@{ space = 'oklch'; neutral_hue = [double]$matchedArch.color.neutral_hue; neutral_chroma = [double]$matchedArch.color.neutral_chroma; accent_hue = [double]$matchedArch.color.accent_hue; themes = @('light', 'dark', 'high-contrast') }
                surfaces    = [ordered]@{ elevation_model = [string]$matchedArch.surfaces.elevation_model; glass_chrome = [string]$matchedArch.surfaces.glass_chrome; max_card_nesting_depth = [int]$matchedArch.surfaces.max_card_nesting_depth }
                iconography = [ordered]@{ library = 'df-stroke-24'; stroke_width_px = $(if ([string]$matchedArch.density -ceq 'compact') { 1.75 } else { 1.5 }); allow_emoji_in_ui = $false }
                motion      = [ordered]@{ view_transitions = $true; starting_style = $true; anchor_positioning = $true; reduced_motion_fallback = $true }
            }
        } else {
            [ordered]@{
                domain_mood = @('focused', 'verifiable')
                grid        = [ordered]@{ system = 'master-detail-subgrid'; columns_desktop = 12; max_nav_depth = 3 }
                density     = if ($IdentityMode -ceq 'utility-lite') { 'compact' } else { 'comfortable' }
                typography  = [ordered]@{ display_family = 'Space Grotesk Variable'; ui_family = 'IBM Plex Sans'; mono_family = 'JetBrains Mono'; tabular_nums = $true; scale_ratio = 1.2 }
                color       = [ordered]@{ space = 'oklch'; neutral_hue = 250; neutral_chroma = 0.009; accent_hue = 250; themes = @('light', 'dark', 'high-contrast') }
                surfaces    = [ordered]@{ elevation_model = 'tonal-plus-hairline'; glass_chrome = 'none'; max_card_nesting_depth = 2 }
                iconography = [ordered]@{ library = 'df-stroke-24'; stroke_width_px = 1.5; allow_emoji_in_ui = $false }
                motion      = [ordered]@{ view_transitions = $true; starting_style = $true; anchor_positioning = $true; reduced_motion_fallback = $true }
            }
        }

        $dnaCanonicalJson = ([ordered]@{ archetype = $chosenArch; axes = $dnaAxes } | ConvertTo-Json -Depth 8 -Compress)
        $dnaHashBytes = [Security.Cryptography.SHA256]::HashData([Text.UTF8Encoding]::new($false).GetBytes($dnaCanonicalJson))
        $dnaVectorHash = ([BitConverter]::ToString($dnaHashBytes)).Replace('-', '').ToLowerInvariant()

        $locales10 = @('ru', 'en', 'zh-Hans', 'hi', 'es', 'ar', 'fr', 'bn', 'pt-BR', 'de')
        $localeCatalog = [ordered]@{
            'ru'      = @{ loading = 'Загрузка...'; empty = 'Пока нет данных'; error = 'Ошибка операции'; success = 'Выполнено' }
            'en'      = @{ loading = 'Loading...'; empty = 'No items yet'; error = 'Operation failed'; success = 'Completed' }
            'zh-Hans' = @{ loading = '正在加载...'; empty = '暂无数据'; error = '操作失败'; success = '已完成' }
            'hi'      = @{ loading = 'लोड हो रहा है...'; empty = 'अभी कोई डेटा नहीं'; error = 'कार्रवाई विफल'; success = 'पूर्ण' }
            'es'      = @{ loading = 'Cargando...'; empty = 'Sin elementos'; error = 'Error de operación'; success = 'Completado' }
            'ar'      = @{ loading = 'جاري التحميل...'; empty = 'لا توجد عناصر بعد'; error = 'تعذر إتمام العملية'; success = 'تم بنجاح' }
            'fr'      = @{ loading = 'Chargement...'; empty = 'Aucun élément'; error = 'Échec de l''opération'; success = 'Terminé' }
            'bn'      = @{ loading = 'লোড হচ্ছে...'; empty = 'এখনো কোনো তথ্য নেই'; error = 'কার্যক্রম ব্যর্থ'; success = 'সম্পন্ন' }
            'pt-BR'   = @{ loading = 'Carregando...'; empty = 'Nenhum item ainda'; error = 'Falha na operação'; success = 'Concluído' }
            'de'      = @{ loading = 'Wird geladen...'; empty = 'Noch keine Einträge'; error = 'Vorgang fehlgeschlagen'; success = 'Abgeschlossen' }
        }
        $briefObj = [ordered]@{
            schema_id             = 'design.brief.v1'
            project_id            = $Name
            base_sha              = '0000000000000000000000000000000000000000'
            identity_mode         = $IdentityMode
            palette_mode          = $PaletteMode
            freedom_mode          = if ($IdentityMode -ceq 'utility-lite') { 'strict' } else { 'balanced' }
            form_factor           = if ($seenProf.Contains('flutter-app')) { 'mobile-app' } else { 'web-saas' }
            tier                  = $Tier
            nda_level             = $NdaLevel
            ia_max_depth          = [int]$dnaAxes.grid.max_nav_depth
            primary_cta_per_zone  = 1
            locales               = $locales10
            assumptions           = @()
        }
        $dnaObj = [ordered]@{
            schema_id             = 'design.dna.v1'
            project_id            = $Name
            archetype             = $chosenArch
            direction_lock        = $true
            axes                  = $dnaAxes
            portfolio_fingerprint = [ordered]@{
                vector_hash    = $dnaVectorHash
                max_similarity = 0
            }
        }
        $states15 = [ordered]@{
            schema_id = 'design.states.v1'
            control   = @('default', 'hover', 'active', 'focus-visible', 'disabled')
            data      = @('loading', 'empty', 'error', 'partial', 'success', 'no-permission', 'offline', 'stale', 'optimistic', 'rate-limited')
        }
        $files['design/design-brief.json'] = (($briefObj | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
        $files['design/design-dna.json'] = (($dnaObj | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
        $files['design/ux-states.json'] = (($states15 | ConvertTo-Json -Depth 6) -replace "`r`n", "`n")

        # Compile bespoke W3C DTCG / Tailwind v4 / TS / Flutter tokens strictly in memory (zero disk writes for -DryRun)
        $dnaCompilerPath = Join-Path $ControlPlaneRoot 'control-center\design-system\dna-compiler.mjs'
        $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
        if ($null -eq $nodeCmd -or -not (Test-Path -LiteralPath $dnaCompilerPath -PathType Leaf)) {
            throw 'FACTORY_DNA_COMPILER_UNAVAILABLE'
        }
        $targetList = if ($seenProf.Contains('ts-web') -and $seenProf.Contains('flutter-app')) {
            'tailwind-v4,ts,flutter,variables'
        } elseif ($seenProf.Contains('flutter-app')) {
            'flutter,variables'
        } else {
            'tailwind-v4,ts,variables'
        }
        $psi = [Diagnostics.ProcessStartInfo]::new()
        $psi.FileName = $nodeCmd.Source
        $psi.WorkingDirectory = $ControlPlaneRoot
        $psi.RedirectStandardInput = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
        $psi.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
        foreach ($a in @($dnaCompilerPath, '--stdin', '--targets', $targetList, '--json-files')) {
            $psi.ArgumentList.Add($a)
        }
        $proc = [Diagnostics.Process]::Start($psi)
        try {
            $inBytes = [Text.UTF8Encoding]::new($false).GetBytes($files['design/design-dna.json'])
            $proc.StandardInput.BaseStream.Write($inBytes, 0, $inBytes.Length)
            $proc.StandardInput.Close()
            $outTask = $proc.StandardOutput.ReadToEndAsync()
            $errTask = $proc.StandardError.ReadToEndAsync()
            if (-not $proc.WaitForExit(30000)) {
                try { $proc.Kill($true) } catch {}
                throw 'FACTORY_DNA_COMPILER_TIMEOUT'
            }
            [Threading.Tasks.Task]::WaitAll(@($outTask, $errTask))
            $errTail = $errTask.Result.Trim()
            if ($errTail.Length -gt 1000) { $errTail = $errTail.Substring($errTail.Length - 1000) }
            if ($proc.ExitCode -ne 0) {
                throw "FACTORY_DNA_COMPILER_FAILED:$($proc.ExitCode)`: $errTail"
            }
            try { $compiled = $outTask.Result | ConvertFrom-Json -ErrorAction Stop } catch { throw 'FACTORY_DNA_COMPILER_INCOMPLETE' }
            $requiredTokens = [Collections.Generic.List[string]]::new()
            $requiredTokens.Add('df-variables.dtcg.json')
            if ($seenProf.Contains('ts-web')) {
                $requiredTokens.Add('df-theme.tailwind.css')
                $requiredTokens.Add('df-tokens.ts')
            }
            if ($seenProf.Contains('flutter-app')) { $requiredTokens.Add('df_tokens.g.dart') }
            $filesProp = $compiled.PSObject.Properties['files']
            if ($null -eq $filesProp -or $null -eq $filesProp.Value) { throw 'FACTORY_DNA_COMPILER_INCOMPLETE' }
            foreach ($relName in $requiredTokens) {
                $prop = $filesProp.Value.PSObject.Properties[$relName]
                if ($null -eq $prop -or $null -eq $prop.Value -or [string]::IsNullOrWhiteSpace([string]$prop.Value)) {
                    throw 'FACTORY_DNA_COMPILER_INCOMPLETE'
                }
            }
            if ($seenProf.Contains('ts-web')) {
                $files['design/tokens/df-theme.tailwind.css'] = ([string]$compiled.files.'df-theme.tailwind.css' -replace "`r`n", "`n")
                $files['design/tokens/df-tokens.ts'] = ([string]$compiled.files.'df-tokens.ts' -replace "`r`n", "`n")
            }
            if ($seenProf.Contains('flutter-app')) {
                $files['lib/theme/df_tokens.g.dart'] = ([string]$compiled.files.'df_tokens.g.dart' -replace "`r`n", "`n")
            }
            $files['design/tokens/df-variables.dtcg.json'] = ([string]$compiled.files.'df-variables.dtcg.json' -replace "`r`n", "`n")
        } finally {
            $proc.Dispose()
        }

        if ($seenProf.Contains('ts-web')) {
            $componentsCfg = [ordered]@{
                '$schema' = 'https://ui.shadcn.com/schema.json'
                style     = 'df-design-os-v3'
                tsx       = $true
                tailwind  = [ordered]@{
                    config       = ''
                    css          = 'design/tokens/df-theme.tailwind.css'
                    baseColor    = 'neutral'
                    cssVariables = $true
                    prefix       = 'df-'
                }
                aliases   = [ordered]@{
                    components = '@/components'
                    ui         = '@/components/ui'
                    lib        = '@/lib'
                    tokens     = '@/design/tokens'
                }
                dfDesign  = [ordered]@{
                    archetype    = $chosenArch
                    identityMode = $IdentityMode
                    paletteMode  = $PaletteMode
                    locales      = $locales10
                }
            }
            $files['components.json'] = (($componentsCfg | ConvertTo-Json -Depth 6) -replace "`r`n", "`n")
            $iconsScriptPath = Join-Path $ControlPlaneRoot 'control-center\design-system\icons.mjs'
            if ($null -eq $nodeCmd -or -not (Test-Path -LiteralPath $iconsScriptPath -PathType Leaf)) {
                throw 'FACTORY_ICONS_UNAVAILABLE'
            }
            $icPsi = [Diagnostics.ProcessStartInfo]::new()
            $icPsi.FileName = $nodeCmd.Source
            $icPsi.WorkingDirectory = $ControlPlaneRoot
            $icPsi.RedirectStandardOutput = $true
            $icPsi.RedirectStandardError = $true
            $icPsi.UseShellExecute = $false
            $icPsi.CreateNoWindow = $true
            $icPsi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
            $icPsi.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
            foreach ($a in @($iconsScriptPath, '--sprite', '--ids', 'home,search,settings,check,alert-triangle,close,sun,moon,globe,command,sparkles,refresh')) {
                $icPsi.ArgumentList.Add($a)
            }
            $icProc = [Diagnostics.Process]::Start($icPsi)
            try {
                $icOut = $icProc.StandardOutput.ReadToEndAsync()
                $icErr = $icProc.StandardError.ReadToEndAsync()
                if (-not $icProc.WaitForExit(15000)) {
                    try { $icProc.Kill($true) } catch {}
                    throw 'FACTORY_ICONS_TIMEOUT'
                }
                [Threading.Tasks.Task]::WaitAll(@($icOut, $icErr))
                $icErrTail = $icErr.Result.Trim()
                if ($icErrTail.Length -gt 1000) { $icErrTail = $icErrTail.Substring($icErrTail.Length - 1000) }
                if ($icProc.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($icOut.Result)) {
                    throw "FACTORY_ICONS_FAILED:$($icProc.ExitCode)`: $icErrTail"
                }
                $files['assets/icons/df-core-icons.svg'] = ($icOut.Result -replace "`r`n", "`n")
            } finally {
                $icProc.Dispose()
            }
            $files['src/design-shell.ts'] = @'
export type UiDataState =
  | 'loading'
  | 'empty'
  | 'error'
  | 'partial'
  | 'success'
  | 'no-permission'
  | 'offline'
  | 'stale'
  | 'optimistic'
  | 'rate-limited';

export type UiControlState = 'default' | 'hover' | 'active' | 'focus-visible' | 'disabled';

export interface DesignShellState<T> {
  state: UiDataState;
  data: T | null;
  errorMessage: string | null;
  retryable: boolean;
}

export function createInitialShellState<T>(): DesignShellState<T> {
  return { state: 'loading', data: null, errorMessage: null, retryable: false };
}

export function toErrorShellState<T>(message: string, retryable = true): DesignShellState<T> {
  return { state: 'error', data: null, errorMessage: message, retryable };
}

export function toReadyShellState<T>(data: T | null): DesignShellState<T> {
  if (data === null || (Array.isArray(data) && data.length === 0)) {
    return { state: 'empty', data, errorMessage: null, retryable: false };
  }
  return { state: 'success', data, errorMessage: null, retryable: false };
}
'@ -replace "`r`n", "`n"
        }
        foreach ($loc in $locales10) {
            $locObj = [ordered]@{
                locale  = $loc
                dir     = if ($loc -ceq 'ar') { 'rtl' } else { 'ltr' }
                appName = $Name
                status  = $localeCatalog[$loc]
            }
            if ($loc -in @('ar', 'hi', 'bn')) {
                $locObj['scriptPolicy'] = [ordered]@{ lineHeightMin = 1.5; letterSpacing = 0 }
            }
            $files["locales/$loc.json"] = (($locObj | ConvertTo-Json -Depth 5) -replace "`r`n", "`n")
        }
    }
    if ($seenProf.Contains('py-api') -or $seenProf.Contains('py-data')) {
        $pyDepsList = [Collections.Generic.List[string]]::new()
        if ($seenProf.Contains('py-api')) {
            $pyDepsList.Add('"fastapi>=0.115.0"')
            $pyDepsList.Add('"uvicorn>=0.34.0"')
        }
        if ($seenProf.Contains('py-data')) {
            $pyDepsList.Add('"polars>=1.18.0"')
            $pyDepsList.Add('"duckdb>=1.1.3"')
        }
        $files['pyproject.toml'] = @(
            '[project]',
            "name = `"$Name`"",
            'version = "0.1.0"',
            'requires-python = ">=3.12"',
            ('dependencies = [' + ($pyDepsList -join ', ') + ']'),
            '',
            '[dependency-groups]',
            $(if ($seenProf.Contains('py-api')) { 'dev = ["pytest>=8.3.0", "ruff>=0.9.0", "httpx>=0.28.0"]' }
              else { 'dev = ["pytest>=8.3.0", "ruff>=0.9.0"]' }),
            '',
            '[tool.pytest.ini_options]',
            'pythonpath = ["."]',
            '',
            '[tool.ruff]',
            'line-length = 100'
        ) -join "`n"
    }
    if ($seenProf.Contains('py-api')) {
        if ($seenProf.Contains('ts-web')) {
            $files['src/app.py'] = @'
import csv
import io
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from fastapi import FastAPI, Header, HTTPException, Response
from pydantic import BaseModel

app = FastAPI()


def _db_path() -> Path:
    return Path(os.environ.get("REQUESTS_DB_PATH", "data/requests.db"))


def _init_db(conn: sqlite3.Connection) -> None:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS requests ("
        "id INTEGER PRIMARY KEY AUTOINCREMENT, "
        "org_id TEXT NOT NULL, "
        "idempotency_key TEXT, "
        "title TEXT NOT NULL, "
        "amount REAL NOT NULL, "
        "created_date TEXT NOT NULL, "
        "UNIQUE(org_id, idempotency_key))"
    )


@contextmanager
def _connect() -> Iterator[sqlite3.Connection]:
    db_path = _db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30, isolation_level=None)
    try:
        _init_db(conn)
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _row_to_item(row: tuple[object, ...]) -> dict[str, object]:
    return {
        "id": f"req-{row[0]}",
        "org_id": row[1],
        "title": row[3],
        "amount": row[4],
        "created_date": row[5],
    }


class RequestCreate(BaseModel):
    title: str
    amount: float
    created_date: str


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/requests")
def list_requests(
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    date_from: str | None = None,
    date_to: str | None = None,
) -> dict[str, object]:
    if not x_org_id:
        raise HTTPException(status_code=403, detail="ORG_HEADER_REQUIRED")
    with _connect() as conn:
        rows = conn.execute(
            "SELECT id, org_id, idempotency_key, title, amount, created_date FROM requests "
            "WHERE org_id = ? "
            "AND (? IS NULL OR created_date >= ?) "
            "AND (? IS NULL OR created_date <= ?) ORDER BY id",
            (x_org_id, date_from, date_from, date_to, date_to),
        ).fetchall()
    items = [_row_to_item(tuple(row)) for row in rows]
    return {"org_id": x_org_id, "items": items}


@app.post("/api/requests")
def create_request(
    payload: RequestCreate,
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> dict[str, object]:
    if not x_org_id:
        raise HTTPException(status_code=403, detail="ORG_HEADER_REQUIRED")
    key = (idempotency_key or "").strip() or None
    with _connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if key is not None:
            existing = conn.execute(
                "SELECT id, org_id, idempotency_key, title, amount, created_date FROM requests "
                "WHERE org_id = ? AND idempotency_key = ?",
                (x_org_id, key),
            ).fetchone()
            if existing is not None:
                return _row_to_item(tuple(existing))
        cursor = conn.execute(
            "INSERT INTO requests (org_id, idempotency_key, title, amount, created_date) VALUES (?, ?, ?, ?, ?)",
            (x_org_id, key, payload.title, payload.amount, payload.created_date),
        )
        row_id = cursor.lastrowid
    return {
        "id": f"req-{row_id}",
        "org_id": x_org_id,
        "title": payload.title,
        "amount": payload.amount,
        "created_date": payload.created_date,
    }


def _csv_safe(value: object) -> object:
    if isinstance(value, str):
        stripped = value.lstrip()
        if value.startswith(("=", "+", "-", "@", "\t", "\r", "\n", "\v", "\f")) or (
            stripped and stripped[0] in ("=", "+", "-", "@")
        ):
            return "'" + value
    return value


@app.get("/api/requests/export")
def export_requests(
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    date_from: str | None = None,
    date_to: str | None = None,
) -> Response:
    scoped = list_requests(x_org_id=x_org_id, date_from=date_from, date_to=date_to)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["id", "org_id", "title", "amount", "created_date"])
    for item in scoped["items"]:  # type: ignore[index]
        writer.writerow([_csv_safe(item[col]) for col in ("id", "org_id", "title", "amount", "created_date")])
    return Response(content=buf.getvalue(), media_type="text/csv; charset=utf-8")
'@
            $files['tests/test_app.py'] = @'
import csv
import io

from fastapi.testclient import TestClient

from src.app import app


def test_health() -> None:
    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_tenant_isolation_idempotent_post_and_cyrillic_export() -> None:
    with TestClient(app) as client:
        headers_a = {"X-Org-Id": "org-a", "Idempotency-Key": "k-1"}
        r1 = client.post("/api/requests", json={"title": "Заявка Альфа", "amount": 42.5, "created_date": "2026-12-10"}, headers=headers_a)
        r2 = client.post("/api/requests", json={"title": "Заявка Альфа", "amount": 42.5, "created_date": "2026-12-10"}, headers=headers_a)
        assert r1.status_code == 200 and r2.status_code == 200
        assert r1.json()["id"] == r2.json()["id"]

        client.post("/api/requests", json={"title": "Секрет Бета", "amount": 99.0, "created_date": "2026-12-10"}, headers={"X-Org-Id": "org-b"})
        csv_a = client.get("/api/requests/export", headers={"X-Org-Id": "org-a"}).text
        assert "Заявка Альфа" in csv_a
        assert "Секрет Бета" not in csv_a

        empty_csv = client.get("/api/requests/export?date_from=2099-01-01", headers={"X-Org-Id": "org-a"}).text
        assert empty_csv.strip() == "id,org_id,title,amount,created_date"


def test_csv_formula_injection_is_escaped() -> None:
    payloads = ["=1+1", "+cmd", "-2+3", "@SUM(1)", "\t=1", "\r=1", "Заявка Альфа"]
    with TestClient(app) as client:
        for index, title in enumerate(payloads):
            response = client.post(
                "/api/requests",
                json={"title": title, "amount": 10.0, "created_date": "2026-12-11"},
                headers={"X-Org-Id": "org-csv-injection", "Idempotency-Key": f"csv-{index}"},
            )
            assert response.status_code == 200
        export = client.get("/api/requests/export", headers={"X-Org-Id": "org-csv-injection"})
    rows = {row[2] for row in csv.reader(io.StringIO(export.text)) if row and row[0] != "id"}
    for title in payloads[:6]:
        assert "'" + title in rows
    assert "Заявка Альфа" in rows
'@
        } else {
            $files['src/app.py'] = @'
from fastapi import FastAPI

app = FastAPI()


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
'@
            $files['tests/test_app.py'] = @'
from fastapi.testclient import TestClient

from src.app import app


def test_health() -> None:
    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
'@
        }
    }
    if ($seenProf.Contains('py-data')) {
        $files['src/pipeline.py'] = @(
            'def summarize(values: list[int]) -> dict[str, int]:',
            '    return {''count'': len(values), ''total'': sum(values)}'
        ) -join "`n"
        $files['tests/test_pipeline.py'] = @(
            'from src.pipeline import summarize',
            '',
            'def test_summarize() -> None:',
            '    assert summarize([1, 2, 3]) == {''count'': 3, ''total'': 6}'
        ) -join "`n"
    }
    if ($seenProf.Contains('go-service')) {
        if (-not $files.Contains('.env.example')) {
            $files['.env.example'] = "# Windows/CI toolchain hygiene (no auto-downloads)`nGOTOOLCHAIN=local`n"
        } elseif (-not ([string]$files['.env.example']).Contains('GOTOOLCHAIN=local')) {
            $files['.env.example'] = ([string]$files['.env.example']).TrimEnd() + "`nGOTOOLCHAIN=local`n"
        }
        $files['go.mod'] = "module example.invalid/$Name`n`ngo 1.23"
        $files['cmd/server/main.go'] = @'
package main

import (
	"encoding/json"
	"log"
	"net/http"
)

func routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	})
	return mux
}

func main() {
	log.Fatal(http.ListenAndServe("127.0.0.1:8080", routes()))
}
'@
        $files['cmd/server/main_test.go'] = @'
package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHealth(t *testing.T) {
	recorder := httptest.NewRecorder()
	routes().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/health", nil))
	var body map[string]string
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusOK || body["status"] != "ok" {
		t.Fatalf("unexpected response: %d %v", recorder.Code, body)
	}
}
'@
    }
    if ($seenProf.Contains('dotnet-api')) {
        $dotnetHygiene = "DOTNET_ADD_GLOBAL_TOOLS_TO_PATH=0`nDOTNET_NOLOGO=true`n"
        if (-not $files.Contains('.env.example')) {
            $files['.env.example'] = "# Windows/CI toolchain hygiene`n$dotnetHygiene"
        } elseif (-not ([string]$files['.env.example']).Contains('DOTNET_ADD_GLOBAL_TOOLS_TO_PATH=0')) {
            $files['.env.example'] = ([string]$files['.env.example']).TrimEnd() + "`n$dotnetHygiene"
        }
    }
    if ($seenProf.Contains('flutter-app')) {
        $pkgName = $Name.Replace('-', '_')
        $files['pubspec.yaml'] = "name: $pkgName`ndescription: Product workspace`npublish_to: 'none'`nversion: 0.1.0+1`nenvironment:`n  sdk: '>=3.5.0 <4.0.0'`ndependencies:`n  flutter: {sdk: flutter}`ndev_dependencies:`n  flutter_test: {sdk: flutter}"
        $files['lib/main.dart'] = @'
import 'package:flutter/widgets.dart';

void main() => runApp(const StarterApp());

class StarterApp extends StatelessWidget {
  const StarterApp({super.key});

  @override
  Widget build(BuildContext context) => const Directionality(
        textDirection: TextDirection.ltr,
        child: Center(child: Text('Ready')),
      );
}
'@
        $files['test/main_test.dart'] = @"
import 'package:flutter_test/flutter_test.dart';
import 'package:$pkgName/main.dart';

void main() {
  testWidgets('renders ready status', (tester) async {
    await tester.pumpWidget(const StarterApp());
    expect(find.text('Ready'), findsOneWidget);
  });
}
"@
    }
}
