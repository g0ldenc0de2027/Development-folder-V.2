import fs from 'node:fs/promises';
import path from 'node:path';

export function createLogsScoreboardModule() {
  return {
    id: 'logs-scoreboard',
    tools: [],

    async getSummary(ctx) {
      const { roots, store, supervisor } = ctx;
      let logFiles = [];
      if (roots.hubRoot) {
        try {
          const logsDir = path.join(roots.hubRoot, 'logs');
          const entries = await fs.readdir(logsDir, { withFileTypes: true });
          const withStats = await Promise.all(
            entries
              .filter((e) => e.isFile() && /\.(log|txt)$/i.test(e.name) && e.name !== 'operator-audit.jsonl')
              .map(async (e) => {
                const full = path.join(logsDir, e.name);
                const st = await fs.stat(full).catch(() => null);
                return {
                  name: e.name,
                  sizeBytes: st?.size || 0,
                  modifiedUtc: st ? st.mtime.toISOString() : '',
                };
              }),
          );
          logFiles = withStats
            .sort((a, b) => (b.modifiedUtc > a.modifiedUtc ? 1 : -1))
            .slice(0, 60);
        } catch {}
      }

      const [telemetry, operatorAudit] = await Promise.all([
        store.readTelemetry(120),
        store.readOperatorAudit(80),
      ]);

      const scoreboard = ctx.scoreboard || (await store.readScoreboard());
      const jobs = supervisor.listJobs();

      return {
        descriptor: {
          id: 'logs-scoreboard',
          title: 'Logs & Scoreboard',
          shortTitle: 'Logs',
          order: 40,
          sprint: 1,
          status: 'active',
          badge: String(jobs.filter((j) => j.status === 'running').length || scoreboard.agents?.length || 0),
        },
        alerts: [],
        data: {
          jobs,
          logFiles,
          scoreboard,
          telemetry: [...telemetry].reverse(),
          operatorAudit: [...operatorAudit].reverse(),
        },
      };
    },
  };
}
