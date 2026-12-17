import assert from 'node:assert/strict';
import { BugOutbox } from '../../src/verify/sealed-vault.mjs';

const [persistFile, severity] = process.argv.slice(2);
const writer = new BugOutbox({ persistFile });
process.once('message', (message) => {
  assert.equal(message, 'start');
  for (let i = 0; i < 500; i++) {
    const title = `${severity}/${i}`;
    const result = writer.createBug({ severity, title });
    assert.equal(result.title, title);
  }
  process.disconnect();
});
process.send('ready');
