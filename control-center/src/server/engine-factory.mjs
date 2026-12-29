import crypto from 'node:crypto';
import { ControlConfigStore } from '../core/config-store.mjs';
import { ProcessSupervisor } from '../core/process-supervisor.mjs';
import { ProjectViewerBridge } from '../core/project-viewer-bridge.mjs';
import { createLocalSessionSecurity } from '../core/local-session-security.mjs';
import { createBackupHandoverModule } from '../modules/backup-handover.mjs';
import { createDesignSystemModule } from '../modules/design-system.mjs';
import { createExtensionsSystemModule } from '../modules/extensions-system.mjs';
import { createFleetModelsModule } from '../modules/fleet-models.mjs';
import { createKnowledgeBaseModule } from '../modules/knowledge-base.mjs';
import { createLogsScoreboardModule } from '../modules/logs-scoreboard.mjs';
import { createMissionControlModule } from '../modules/mission-control.mjs';
import { createPrReleaseGateModule } from '../modules/pr-release-gate.mjs';
import { createProjectAnalyticsModule } from '../modules/project-analytics.mjs';
import { createProjectsFactoryModule } from '../modules/projects-factory.mjs';
import { createQueueWorkbenchesModule } from '../modules/queue-workbenches.mjs';
import { createModuleRegistry } from '../modules/registry.mjs';
import { createSpecGateSecurityModule } from '../modules/spec-gate-security.mjs';
import { createTemplateEvolutionModule } from '../modules/template-evolution.mjs';
import { createTodoPlannerModule } from '../modules/todo-planner.mjs';
import { createUsageEconomicsModule } from '../modules/usage-economics.mjs';
import { createWorkspacePickerModule } from '../modules/workspace-picker.mjs';
import { createAiDialogModule } from '../modules/ai-dialog.mjs';
import { createSpecStudioModule } from '../modules/spec-studio.mjs';
import { createImprovementJournalModule } from '../modules/improvement-journal.mjs';

export const CONTROL_CENTER_MINIMAL_TABS = Object.freeze([
  'fleet',
  'chat',
  'today',
  'todo',
  'projects',
  'create-project',
  'spec-studio',
  'improvements',
  'review',
]);

export function createControlCenterContext(roots, { sessionToken = '' } = {}) {
  const store = new ControlConfigStore({ roots });
  const supervisor = new ProcessSupervisor();
  const projectViewer = new ProjectViewerBridge({ roots, supervisor });
  const registry = createModuleRegistry([
    createWorkspacePickerModule(),
    createAiDialogModule(),
    createSpecStudioModule(),
    createMissionControlModule(),
    createTodoPlannerModule(),
    createProjectAnalyticsModule(),
    createFleetModelsModule(),
    createUsageEconomicsModule(),
    createQueueWorkbenchesModule(),
    createLogsScoreboardModule(),
    createPrReleaseGateModule(),
    createProjectsFactoryModule(),
    createSpecGateSecurityModule(),
    createKnowledgeBaseModule(),
    createImprovementJournalModule(),
    createBackupHandoverModule(),
    createTemplateEvolutionModule(),
    createDesignSystemModule(),
    createExtensionsSystemModule(),
  ]);
  const token = (typeof sessionToken === 'string' && sessionToken.length >= 32)
    ? sessionToken
    : crypto.randomBytes(24).toString('hex');
  const localSessionSecurity = createLocalSessionSecurity({ nowFn: () => Date.now() });
  const stats = { startedAtUtc: new Date().toISOString(), toolCalls: 0, lazyInit: true };
  return { roots, store, supervisor, projectViewer, registry, sessionToken: token, localSessionSecurity, stats };
}
