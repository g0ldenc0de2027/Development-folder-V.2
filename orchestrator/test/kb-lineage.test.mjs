import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openKbLineage } from '../../scripts/lib/kb-lineage.mjs';

test('T-528 kb_lineage records, withdraws with secure_delete/optimize/VACUUM, and verifies forget honestly', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-lineage-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dbPath = path.join(tmp, 'lineage.sqlite');
  const lineage = openKbLineage(dbPath);
  try {
    lineage.record({ recordId: 'rec-1', source: 'local-kb', contentSha256: 'a'.repeat(64), summary: 'first entry' });
    lineage.record({ recordId: 'rec-2', source: 'shared-obsidian', contentSha256: 'b'.repeat(64), parentId: 'rec-1', summary: 'second entry' });
    assert.equal(lineage.verifyForget('rec-1').ok, false);

    const wd = lineage.withdraw('rec-1');
    assert.equal(wd.ok, true);
    assert.equal(wd.deletedRows, 1);
    assert.equal(wd.secureDeleted, true);
    assert.equal(wd.ftsOptimized, true);
    assert.equal(wd.gitHistoryImmutableNotice, true);

    const vf = lineage.verifyForget('rec-1');
    assert.equal(vf.ok, true);
    assert.equal(vf.mainCount, 0);
    assert.equal(vf.ftsCount, 0);
    assert.equal(vf.gitHistoryImmutableNotice, true);
    assert.equal(lineage.verifyForget('rec-2').ok, false);
  } finally {
    lineage.close();
  }
});
