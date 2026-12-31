/**
 * DF Design Studio v3.0 (Wave 4, T-573) — Safe Video Dispatch Planner,
 * ffprobe Media Inspector & Atomic Shot Pack Exporter.
 * Never returns API secrets; rejects symlink paths; zero shell interpolation.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hardenNtfsDaclSync } from './ntfs-acl.mjs';
import { execFileSync } from 'node:child_process';
import { probeLocalMediaRuntime } from './look-ledger.mjs';
import { computeVideoPlanHash, validateVideoShotPlan } from './video-shotcraft-logic.mjs';

const AUDIO_ONLY_PROVIDERS = new Set(['elevenlabs-tts']);

function assertSafePathAncestors(targetPath, errCode) {
  const raw = String(targetPath || '').trim();
  if (!raw) throw new Error(errCode);
  const resolved = path.resolve(raw);
  let cur = resolved;
  while (true) {
    if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
      throw new Error(errCode);
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return resolved;
}

function findExecutableOnPath(cmd) {
  const pathRaw = String(process.env.PATH || '');
  const dirs = pathRaw.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.ps1', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${cmd}${ext}`);
      try {
        if (fs.existsSync(candidate)) return true;
      } catch {
        // ignore unreadable PATH segment
      }
    }
  }
  return false;
}

function hasFfprobeAvailable(runtime) {
  if (runtime && runtime.probes && Object.prototype.hasOwnProperty.call(runtime.probes, 'hasFfprobe')) {
    return Boolean(runtime.probes.hasFfprobe);
  }
  if (runtime) return false;
  return findExecutableOnPath('ffprobe');
}

function writeAllBytes(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    const written = fs.writeSync(fd, buf, offset, buf.length - offset);
    if (written <= 0) throw new Error('VIDEO_EXPORT_SHORT_WRITE');
    offset += written;
  }
}

function writeFileExclusive(filePath, content) {
  const buf = Buffer.from(String(content), 'utf8');
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'wx', 0o600);
    writeAllBytes(fd, buf);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    hardenNtfsDaclSync(filePath, { fresh: true });
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    throw err;
  }
}

function parseFrameRate(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const parts = text.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
    return null;
  }
  const single = Number(text);
  return Number.isFinite(single) && single > 0 ? Math.round(single * 100) / 100 : null;
}

export function buildVideoDispatchPlan({ videoPlan, runtime = null } = {}) {
  if (!videoPlan || typeof videoPlan !== 'object' || !videoPlan.providerPayloads) {
    return { ok: false, error: 'VIDEO_PLAN_REQUIRED' };
  }
  const rt = runtime || probeLocalMediaRuntime();
  const statusMap = new Map((rt?.providers?.items || []).map((it) => [it.id, it.status]));
  const entries = Object.keys(videoPlan.providerPayloads).map((id) => ({
    providerId: id,
    role: AUDIO_ONLY_PROVIDERS.has(id) ? 'audio' : 'video',
    status: statusMap.get(id) || 'not_configured',
    executable: statusMap.get(id) === 'ready' || statusMap.get(id) === 'host_tool',
  }));
  const ffprobeReady = hasFfprobeAvailable(runtime);
  const ffmpegReady = Boolean(rt?.probes?.hasFfmpeg || statusMap.get('remotion-ffmpeg') === 'ready');
  const mmxReady = Boolean(rt?.probes?.hasMmx || statusMap.get('minimax-mmx') === 'ready');

  if (videoPlan.ok === false || videoPlan.validation?.ok === false) {
    return {
      ok: true,
      recommendedProvider: '',
      recommendedStatus: 'validation_failed',
      ffprobeReady,
      ffmpegReady,
      mmxReady,
      entries,
    };
  }

  const videoEntries = entries.filter((e) => e.role === 'video');
  const preferred = videoEntries.find((e) => e.status === 'ready')
    || videoEntries.find((e) => e.executable)
    || null;
  return {
    ok: true,
    recommendedProvider: preferred ? preferred.providerId : '',
    recommendedStatus: preferred ? preferred.status : 'none_executable',
    ffprobeReady,
    ffmpegReady,
    mmxReady,
    entries,
  };
}

export function probeVideoMediaFile({ filePath = '', ffprobeRunner = null, runtime = null } = {}) {
  const raw = String(filePath || '').trim();
  if (!raw) return { ok: false, error: 'VIDEO_PROBE_PATH_REQUIRED' };

  let resolved;
  try {
    resolved = assertSafePathAncestors(raw, 'VIDEO_PROBE_UNSAFE_SYMLINK');
  } catch (err) {
    return { ok: false, error: String(err?.message || 'VIDEO_PROBE_UNSAFE_SYMLINK') };
  }

  if (!fs.existsSync(resolved)) return { ok: false, error: 'VIDEO_PROBE_NOT_FOUND' };
  const oNoFollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  let fd = null;
  try {
    fd = fs.openSync(resolved, fs.constants.O_RDONLY | oNoFollow);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { ok: false, error: 'VIDEO_PROBE_NOT_FILE' };
  } catch (err) {
    if (err && err.code === 'ELOOP') return { ok: false, error: 'VIDEO_PROBE_UNSAFE_SYMLINK' };
    return { ok: false, error: 'VIDEO_PROBE_OPEN_FAILED' };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }

  if (typeof ffprobeRunner !== 'function' && !hasFfprobeAvailable(runtime)) {
    return {
      ok: false,
      status: 'NOT_COVERED',
      reason: 'FFPROBE_NOT_INSTALLED',
      measuredAudio: false,
      measuredFrames: false,
    };
  }

  try {
    // Re-check immediately prior to path-based ffprobe invocation
    assertSafePathAncestors(resolved, 'VIDEO_PROBE_UNSAFE_SYMLINK');
  } catch (err) {
    return { ok: false, error: String(err?.message || 'VIDEO_PROBE_UNSAFE_SYMLINK') };
  }

  let parsed = null;
  try {
    const out = typeof ffprobeRunner === 'function'
      ? ffprobeRunner(resolved)
      : execFileSync('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', resolved], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10_000,
        windowsHide: true,
      });
    parsed = typeof out === 'string' ? JSON.parse(out) : out;
  } catch (err) {
    return { ok: false, error: 'VIDEO_PROBE_EXEC_FAILED', detail: String(err?.message || err).slice(0, 160) };
  }

  const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s?.codec_type === 'video') || null;
  const audioStream = streams.find((s) => s?.codec_type === 'audio') || null;
  const durationSec = Number(parsed?.format?.duration ?? videoStream?.duration ?? 0);

  return {
    ok: true,
    status: 'PROBED',
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    width: videoStream ? Number(videoStream.width || 0) : 0,
    height: videoStream ? Number(videoStream.height || 0) : 0,
    fps: videoStream ? parseFrameRate(videoStream.r_frame_rate || videoStream.avg_frame_rate) : null,
    durationSec: Number.isFinite(durationSec) ? Math.round(durationSec * 1000) / 1000 : 0,
    measuredAudio: Boolean(parsed?.audioStats),
    measuredFrames: Boolean(parsed?.frameStats),
    ...(parsed?.audioStats ? { audioStats: parsed.audioStats } : {}),
    ...(parsed?.frameStats ? { frameStats: parsed.frameStats } : {}),
  };
}

export function exportVideoShotPack({ videoPlan, outDir } = {}) {
  if (!videoPlan || typeof videoPlan !== 'object' || !videoPlan.motionDna || !Array.isArray(videoPlan.timeline)) {
    return { ok: false, error: 'VIDEO_PLAN_REQUIRED' };
  }
  if (!videoPlan.planHash || typeof videoPlan.planHash !== 'string' || !/^[0-9a-f]{64}$/.test(videoPlan.planHash)) {
    return { ok: false, error: 'VIDEO_PLAN_HASH_REQUIRED' };
  }

  // Re-validate independently — never trust caller-supplied ok/validation flags
  const recheck = validateVideoShotPlan({
    formatId: videoPlan.format?.id || 'reels_9x16',
    timeline: videoPlan.timeline,
    motionDna: videoPlan.motionDna,
    srtText: videoPlan.srtText || '',
  });
  if (!recheck.ok) {
    return { ok: false, error: 'VIDEO_PLAN_VALIDATION_FAILED', validation: recheck };
  }

  const expectedHash = computeVideoPlanHash(videoPlan);
  if (videoPlan.planHash !== expectedHash) {
    return { ok: false, error: 'VIDEO_PLAN_HASH_MISMATCH' };
  }

  let safeDir;
  try {
    safeDir = assertSafePathAncestors(outDir, 'VIDEO_EXPORT_UNSAFE_SYMLINK');
    fs.mkdirSync(safeDir, { recursive: true });
    safeDir = assertSafePathAncestors(safeDir, 'VIDEO_EXPORT_UNSAFE_SYMLINK');
  } catch (err) {
    return { ok: false, error: String(err?.message || 'VIDEO_EXPORT_UNSAFE_SYMLINK') };
  }

  const fileEntries = [
    ['motion-dna.json', `${JSON.stringify(videoPlan.motionDna, null, 2)}\n`],
    ['shot-plan.json', `${JSON.stringify({
      schema_id: videoPlan.schema_id,
      title: videoPlan.title,
      format: videoPlan.format,
      soundProfile: videoPlan.soundProfile,
      bpm: videoPlan.bpm,
      totalDurationSec: videoPlan.totalDurationSec,
      totalFrames: videoPlan.totalFrames,
      timeline: videoPlan.timeline,
      remotionSpec: videoPlan.remotionSpec,
      ffmpegArgs: videoPlan.ffmpegArgs,
      planHash: expectedHash,
    }, null, 2)}\n`],
    ['captions.srt', String(videoPlan.srtText || '')],
  ];

  // Stage all three files together before committing with backup/rollback on failure.
  const stageDir = path.join(safeDir, `.stage-${process.pid}-${crypto.randomUUID()}`);
  const hashes = {};
  const committed = [];
  const backups = [];
  try {
    fs.mkdirSync(stageDir, { mode: 0o700 });
    for (const [name, content] of fileEntries) {
      const target = path.join(safeDir, name);
      if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
        throw new Error('VIDEO_EXPORT_UNSAFE_SYMLINK');
      }
      hashes[name] = writeFileExclusive(path.join(stageDir, name), content);
    }

    assertSafePathAncestors(safeDir, 'VIDEO_EXPORT_UNSAFE_SYMLINK');

    for (const [name] of fileEntries) {
      const target = path.join(safeDir, name);
      if (fs.existsSync(target)) {
        if (fs.lstatSync(target).isSymbolicLink()) throw new Error('VIDEO_EXPORT_UNSAFE_SYMLINK');
        const bak = path.join(stageDir, `${name}.bak`);
        fs.renameSync(target, bak);
        backups.push([bak, target]);
      }
      fs.renameSync(path.join(stageDir, name), target);
      committed.push(target);
    }
  } catch (err) {
    for (const target of committed.reverse()) {
      try { fs.unlinkSync(target); } catch { /* ignore */ }
    }
    for (const [bak, target] of backups.reverse()) {
      try { fs.renameSync(bak, target); } catch { /* ignore */ }
    }
    return { ok: false, error: String(err?.message || 'VIDEO_EXPORT_FAILED') };
  } finally {
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  return {
    ok: true,
    outDir: safeDir,
    files: {
      motionDnaPath: path.join(safeDir, 'motion-dna.json'),
      shotPlanPath: path.join(safeDir, 'shot-plan.json'),
      srtPath: path.join(safeDir, 'captions.srt'),
    },
    hashes: {
      motionDnaSha256: hashes['motion-dna.json'],
      shotPlanSha256: hashes['shot-plan.json'],
      srtSha256: hashes['captions.srt'],
    },
  };
}
