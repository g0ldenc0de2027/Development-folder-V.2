#!/usr/bin/env node
import {
  getMimoDesktopSessionReply,
  listMimoDesktopContacts,
  reportMimoDesktopEvent,
  talkToMimoDesktopSession,
} from '../src/core/mimo-gateway-client.mjs';

function parseCliArgs(argv) {
  const opts = {
    contacts: false,
    replyRequestId: '',
    reportEvent: false,
    prompt: '',
    contact: '',
    contactId: '',
    mode: 'sync',
    requestId: '',
    source: 'df-control-center',
    type: 'task.event',
    subject: '',
    summary: '',
    timeoutMs: 0,
  };
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--contacts') {
      opts.contacts = true;
    } else if (a === '--report-event') {
      opts.reportEvent = true;
    } else if (a === '--reply') {
      opts.replyRequestId = argv[++i] || '';
    } else if (a === '--prompt' || a === '-p') {
      opts.prompt = argv[++i] || '';
    } else if (a === '--contact') {
      opts.contact = argv[++i] || '';
    } else if (a === '--contact-id') {
      opts.contactId = argv[++i] || '';
    } else if (a === '--mode') {
      opts.mode = argv[++i] === 'async' ? 'async' : 'sync';
    } else if (a === '--request-id') {
      opts.requestId = argv[++i] || '';
    } else if (a === '--source') {
      opts.source = argv[++i] || 'df-control-center';
    } else if (a === '--type') {
      opts.type = argv[++i] || 'task.event';
    } else if (a === '--subject') {
      opts.subject = argv[++i] || '';
    } else if (a === '--summary') {
      opts.summary = argv[++i] || '';
    } else if (a === '--timeout-ms') {
      opts.timeoutMs = Number(argv[++i] || 0) || 0;
    } else if (a === '--model' || a === '--variant' || a === '--effort') {
      // Accept metadata flags passed by generic multi-AI runners gracefully
      i += 1;
    } else if (!a.startsWith('-')) {
      positional.push(a);
    }
  }

  if (!opts.prompt && positional.length > 0) {
    opts.prompt = positional.join(' ');
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  let res;
  if (opts.contacts) {
    res = await listMimoDesktopContacts({
      timeoutMs: opts.timeoutMs || 15000,
    });
  } else if (opts.replyRequestId) {
    res = await getMimoDesktopSessionReply({
      requestId: opts.replyRequestId,
      timeoutMs: opts.timeoutMs || 15000,
    });
  } else if (opts.reportEvent) {
    res = await reportMimoDesktopEvent({
      source: opts.source,
      type: opts.type,
      subject: opts.subject,
      summary: opts.summary || opts.prompt,
      timeoutMs: opts.timeoutMs || 15000,
    });
  } else {
    if (!opts.prompt) {
      console.log(JSON.stringify({ ok: false, error: 'Missing --prompt (or --contacts / --reply / --report-event)' }));
      process.exit(1);
    }
    res = await talkToMimoDesktopSession({
      message: opts.prompt,
      contact: opts.contact,
      contactId: opts.contactId,
      mode: opts.mode,
      requestId: opts.requestId,
      timeoutMs: opts.timeoutMs || (opts.mode === 'async' ? 15000 : 135000),
    });
  }

  console.log(JSON.stringify(res, null, 2));
  process.exit(res?.ok ? 0 : 1);
}

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
