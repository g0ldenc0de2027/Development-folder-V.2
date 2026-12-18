import {
  computeHbmsDigest,
  deriveCockpitState,
  evaluatePrApproveGate,
} from '../../modules/fleet-cockpit.mjs';
import { SkillQuarantineManager } from '../../modules/skill-quarantine.mjs';
import { esc } from '../components.mjs';

const SHAPE_GLYPHS = {
  circle: '●',
  square: '■',
  diamond: '◆',
  hexagon: '⬡',
  triangle: '▲',
};

export function renderProvenanceBadge(badge = {}) {
  const glyph = SHAPE_GLYPHS[badge.shape] || '▲';
  const toneClass = badge.tone === 'success'
    ? 'pill-ok'
    : badge.tone === 'warning'
      ? 'pill-warn'
      : badge.tone === 'info' || badge.tone === 'accent'
        ? 'pill-info'
        : '';
  return `<span class="pill ${toneClass}" role="status" aria-label="${esc(badge.ariaLabel || `Provenance: ${badge.label || 'Unknown'}`)}"><span aria-hidden="true">${glyph}</span> ${esc(badge.label || 'Unknown')}</span>`;
}

export function renderExceptionCockpitPanel(dashboard = {}, state = {}) {
  const queue = dashboard.summaries?.['queue-workbenches'] || {};
  const prsSummary = dashboard.summaries['pr-release-gate'] || {};
  const kbSummary = dashboard.summaries['knowledge-base'] || {};
  const tasks = (queue.tickets || []).map((t) => ({
    id: t.ticketId || t.id || 'T-?',
    title: t.title || t.summary || t.ticketId || 'Untitled',
    effectState: t.effectState || null,
    budgetExceeded: Boolean(t.budgetExceeded),
    reviewOverdue: Boolean(t.reviewOverdue),
    hasConflict: Boolean(t.hasConflict),
    inReview: t.status === 'READY_FOR_CROSS_VENDOR_REVIEW' || t.status === 'IN_REVIEW',
    crossVendorReviewPassed: Boolean(t.crossVendorReviewPassed || t.crossVendorReview?.verdict === 'APPROVE'),
    activeRun: t.status === 'RUNNING' ? { terminal: false } : null,
    provenance: t.provenance || 'UNKNOWN',
  }));
  const repoPrs = (prsSummary.repos || []).flatMap((r) => (r.prs || []).map((p) => ({ ...p, repo: r.repo || p.repo })));
  const rawPrList = [...(prsSummary.pullRequests || []), ...repoPrs, ...(queue.pullRequests || [])];
  const rawPrs = rawPrList.map((pr) => {
    const id = pr.number || pr.id || 'PR';
    const recordedDigest = state.prDigests?.[id] ?? pr.visibleDigest ?? '';
    return {
      id,
      title: pr.title || `PR #${id}`,
      headSha: pr.headSha || pr.headRefOid || '',
      reviewedHeadSha: pr.reviewedHeadSha || '',
      baseSha: pr.baseSha || pr.baseRefOid || '',
      mergeResultSha: pr.mergeResultSha || '',
      suiteRunId: pr.suiteRunId || '',
      visibleDigest: recordedDigest,
    };
  });
  const rawBugs = queue.bugItems || prsSummary.bugItems || [];
  const rawSkills = kbSummary.skills || queue.skills || [];
  const baseline = dashboard.cockpitBaseline || queue.baseline || {};
  const cockpit = deriveCockpitState({
    tasks,
    events: queue.arbiterEvents || [],
    pullRequests: rawPrs,
    budgets: queue.budgets || {},
    bugItems: rawBugs,
    baseline,
  });

  const skillsMgr = new SkillQuarantineManager();
  const skillsRows = rawSkills.map((sk) => {
    const reg = skillsMgr.registerSkill({ id: sk.id, name: sk.name || sk.id, content: sk.content || '', domain: sk.domain || 'general', metadata: sk.metadata || {} });
    if (!reg.blocked && sk.sandboxReplayPassed === true) {
      skillsMgr.promoteToCandidate(sk.id, { sandboxReplayPassed: true });
      if (sk.stage === 'ACTIVE' && typeof sk.reuseCount === 'number' && typeof sk.gainScore === 'number') {
        skillsMgr.promoteToActive(sk.id, { reuseCount: sk.reuseCount, gainScore: sk.gainScore });
      }
    }
    const stored = skillsMgr.listSkills().find((s) => s.id === sk.id) || reg;
    return { ...sk, scan: { blocked: stored.blocked, findings: stored.findings }, effectiveStage: stored.stage };
  });
  const ctxPackActiveIds = new Set(skillsMgr.filterForCtxPack('all').map((s) => s.id));

  const oarLabel = cockpit.oar.status === 'NOT_ESTIMABLE'
    ? 'NOT_ESTIMABLE (нет базового плана)'
    : `${Math.round(cockpit.oar.percentComplete)}%`;
  const oarClass = !cockpit.oar.oarMeasured
    ? 'pill-warn'
    : (cockpit.oar.oarHealthy ? 'pill-ok' : 'pill-danger');
  const oarBadgeText = !cockpit.oar.oarMeasured
    ? 'OAR: не измерено'
    : `OAR ${cockpit.oar.oarMinutes}м / ${cockpit.oar.oarTargetMax}м${cockpit.oar.cpao !== null ? ` · CPAO ${cockpit.oar.cpao}м` : ''}`;

  const laneHtml = Object.entries(cockpit.lanes).map(([laneName, items]) => `
    <div class="sub-box" style="min-width:190px;flex:1;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong>${esc(laneName)}</strong>
        <span class="pill">${items.length}</span>
      </div>
      ${items.slice(0, 4).map((it) => `
        <div style="padding:4px 0;border-top:1px solid var(--border);font-size:12px;">
          <div><strong>${esc(it.id)}</strong> ${it.exceptionReason ? `<span class="pill pill-danger">${esc(it.exceptionReason)}</span>` : ''}</div>
          <div style="margin-top:2px;">${renderProvenanceBadge(it.provenanceBadge)}</div>
          ${it.whyChain?.length ? `<details style="margin-top:2px;"><summary class="section-sub">Why (${it.whyChain.length})</summary><div class="section-sub mono">${it.whyChain.map((w) => `${w.step}. ${esc(w.rule)} -> ${esc(w.eventType)}`).join('<br/>')}</div></details>` : ''}
        </div>`).join('') || '<div class="section-sub">Пусто</div>'}
    </div>`).join('');

  const prRowsHtml = cockpit.prs.length > 0
    ? cockpit.prs.map((pr) => {
      const gate = evaluatePrApproveGate(pr, pr.visibleDigest);
      return `
        <div class="alert-item ${gate.allowed ? '' : 'alert-warn'}">
          <div>
            <strong>${esc(pr.title)}</strong>
            <div class="section-sub mono">H/B/M/S digest: ${esc(pr.digest.slice(0, 16))}…</div>
            ${!gate.allowed ? `<div class="section-sub" style="color:var(--warn);">Блокировка Approve: ${esc(gate.reason)} — обновите дайджест после смены head_sha</div>` : ''}
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button class="btn btn-sm" data-action="refresh-pr-digest" data-pr="${esc(pr.id)}">Обновить H/B/M/S</button>
            <button class="btn btn-sm ${gate.allowed ? 'btn-primary' : ''}" data-action="approve-pr-gated" data-pr="${esc(pr.id)}" ${gate.allowed ? '' : 'disabled'}>Approve</button>
          </div>
        </div>`;
    }).join('')
    : '<div class="section-sub">Открытых PR на H/B/M/S-шлюзе нет.</div>';

  return `
    <div class="panel" id="t282-exception-cockpit">
      <div class="panel-head">
        <div class="panel-title">5-секундный Exception Cockpit &amp; Derived-Only Lanes</div>
        <div class="inline-actions">
          <span class="pill ${oarClass}">${esc(oarBadgeText)}</span>
          <span class="pill ${cockpit.oar.status === 'NOT_ESTIMABLE' ? 'pill-warn' : 'pill-info'}">ETA: ${esc(oarLabel)}</span>
          ${cockpit.releaseBlockedByP0 ? '<span class="pill pill-danger">RELEASE_BLOCKED (P0)</span>' : ''}
          <button class="btn btn-sm" data-action="jump-next-blocker" title="Ctrl+J">⏭ К блокерам (Ctrl+J · ${cockpit.blockers.length})</button>
        </div>
      </div>
      <div class="panel-body">
        ${cockpit.exceptionQueue.length > 0
          ? `<div class="alert-list" style="margin-bottom:10px;">${cockpit.exceptionQueue.map((ex) => `
              <div class="alert-item alert-danger">
                <div><strong>${esc(ex.id)}</strong> · ${esc(ex.exceptionReason)} ${renderProvenanceBadge(ex.provenanceBadge)}</div>
                <span class="pill pill-danger">${esc(ex.blockerPriority || 'HIGH')}</span>
              </div>`).join('')}</div>`
          : '<div class="section-sub" style="margin-bottom:8px;">Очередь исключений (Needs You / UNKNOWN_EFFECT / Бюджет) пуста.</div>'}
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          ${laneHtml}
        </div>
        <div class="sub-box" style="margin-bottom:8px;">
          <div style="font-weight:600;margin-bottom:4px;">PR Approve H/B/M/S Gate</div>
          ${prRowsHtml}
        </div>
        ${cockpit.bugs.length > 0 || skillsRows.length > 0 ? `
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            ${cockpit.bugs.length > 0 ? `<div class="sub-box" style="flex:1;"><strong>BUGS / IMPROVEMENTS</strong>${cockpit.bugs.map((b) => `<div class="section-sub">${esc(b.id || b.bugId)} · ${esc(b.priority || '')} · <strong>${esc(b.status)}</strong></div>`).join('')}</div>` : ''}
            ${skillsRows.length > 0 ? `<div class="sub-box" style="flex:1;"><strong>4-Stage Skill Quarantine (ctxpack=${ctxPackActiveIds.size})</strong>${skillsRows.map((s) => `<div class="section-sub">${esc(s.id)} · <span class="pill ${s.scan.blocked ? 'pill-danger' : 'pill-ok'}">${esc(s.effectiveStage)}</span></div>`).join('')}</div>` : ''}
          </div>` : ''}
      </div>
    </div>
  `;
}
