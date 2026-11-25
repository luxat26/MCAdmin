import path from 'node:path';

function formatRelFile(filePath) {
  if (!filePath) return 'unknown';
  const rel = path.isAbsolute(filePath) ? path.relative(process.cwd(), filePath) : filePath;
  return rel.replace(/\\/g, '/');
}

/**
 * Compact node:test custom reporter outputting only failing leaf tests and a 1-line summary.
 * @param {AsyncIterable<object>} source
 * @returns {AsyncGenerator<string>}
 */
export default async function* compactTestReporter(source) {
  const seenFiles = new Set();

  for await (const event of source) {
    if (event.data?.file) {
      seenFiles.add(formatRelFile(event.data.file));
    }

    if (event.type === 'test:fail') {
      const err = event.data?.details?.error;
      if (err?.failureType === 'subtestsFailed') continue;

      const relFile = formatRelFile(event.data?.file);
      const loc = event.data?.line ? `${relFile}:${event.data.line}` : relFile;
      const rawErr = err?.cause?.stack || err?.stack || err?.message || String(err || 'Test failed');
      const indentedError = String(rawErr).split(/\r?\n/).join('\n  ');
      yield `\n❌ FAIL ${loc} — ${event.data?.name || 'unnamed test'}\n  ${indentedError}\n`;
      continue;
    }

    if (event.type === 'test:summary' && !event.data?.file) {
      const counts = event.data?.counts || {};
      const tests = counts.tests ?? 0;
      const passed = counts.passed ?? 0;
      const failed = counts.failed ?? 0;
      const skipped = counts.skipped ?? 0;
      const todo = counts.todo ?? 0;
      const cancelled = counts.cancelled ?? 0;
      const sec = ((event.data?.duration_ms ?? 0) / 1000).toFixed(2);

      const extraParts = [];
      if (skipped > 0) extraParts.push(`${skipped} skipped`);
      if (todo > 0) extraParts.push(`${todo} todo`);
      if (cancelled > 0) extraParts.push(`${cancelled} cancelled`);
      const extras = extraParts.length > 0 ? ` [${extraParts.join(', ')}]` : '';

      if (event.data?.success && failed === 0 && cancelled === 0) {
        yield `✅ PASS ${passed}/${tests} tests (${seenFiles.size} files, ${sec}s)${extras}\n`;
      } else {
        yield `\n💥 FAIL ${failed} failed, ${passed}/${tests} passed (${seenFiles.size} files, ${sec}s)${extras}\n`;
      }
    }
  }
}
