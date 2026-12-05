import fs from 'node:fs/promises';
import path from 'node:path';

async function exists(p) {
  if (!p) return false;
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Exposes Sprint-2 Extension Slots declared in capabilities.json together with real detected backend readiness.
 */
export function createRoadmapSlotsModule() {
  return {
    id: 'roadmap-slots',
    tools: [],

    async getSummary(ctx) {
      const cap = ctx.capabilities || { modules: [] };
      const plannedSpecs = (cap.modules || []).filter((m) => m.status === 'planned');
      const { roots } = ctx;

      const [hasDf, hasViewer, hasKbCheck] = await Promise.all([
        exists(roots.v2Root ? path.join(roots.v2Root, 'scripts', 'df.ps1') : ''),
        exists(roots.v2Root ? path.join(roots.v2Root, 'scripts', 'project-viewer.ps1') : ''),
        exists(roots.kbRoot ? path.join(roots.kbRoot, 'knowledge-base.json') : ''),
      ]);

      const slots = plannedSpecs.map((spec) => {
        let backendReady = false;
        if (spec.id === 'projects-factory') backendReady = hasDf && hasViewer;
        else if (spec.id === 'spec-gate-security' || spec.id === 'backup-handover') backendReady = hasDf;
        else if (spec.id === 'knowledge-base') backendReady = hasKbCheck || hasDf;

        return {
          ...spec,
          backendReady,
          backendSummary: backendReady ? 'CLI / backend scripts detected' : 'Root or CLI missing',
        };
      });

      return {
        descriptor: {
          id: 'extension-hub',
          title: 'Extension Hub (Sprint 2)',
          shortTitle: 'Extensions',
          order: 99,
          sprint: 2,
          status: 'active',
          badge: `${slots.length} slots`,
        },
        alerts: [],
        data: {
          slots,
          readiness: {
            hasDfCli: hasDf,
            hasProjectViewer: hasViewer,
            hasKnowledgeBase: hasKbCheck,
          },
        },
      };
    },
  };
}
