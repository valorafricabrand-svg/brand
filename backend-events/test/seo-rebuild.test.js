const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createSeoRebuild } = require('../src/seo-rebuild');

test('event page rebuilds are skipped without a GitHub token', () => {
  const calls = [];
  const rebuild = createSeoRebuild({ token: '', fetchImpl: async (...args) => { calls.push(args); } });
  assert.equal(rebuild.isConfigured(), false);
  assert.equal(rebuild.request(), false);
  assert.equal(calls.length, 0);
});

test('a burst of event changes sends one workflow dispatch for the main branch', async () => {
  const calls = [];
  const rebuild = createSeoRebuild({
    token: 'github_pat_test',
    repo: 'owner/site',
    delayMs: 20,
    fetchImpl: async (url, init) => { calls.push({ url, init }); return { status: 204, text: async () => '' }; }
  });
  assert.equal(rebuild.request(), true);
  rebuild.request();
  rebuild.request();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(calls.length, 1, 'changes inside the delay are batched');
  assert.equal(calls[0].url, 'https://api.github.com/repos/owner/site/actions/workflows/update-events-sitemap.yml/dispatches');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer github_pat_test');
  assert.deepEqual(JSON.parse(calls[0].init.body), { ref: 'main' });

  rebuild.request();
  await rebuild.flush();
  assert.equal(calls.length, 2, 'flush sends a pending request immediately');
});

test('a refused dispatch is logged, never thrown', async () => {
  const originalError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const rebuild = createSeoRebuild({
      token: 'bad', delayMs: 5,
      fetchImpl: async () => ({ status: 403, text: async () => 'Resource not accessible by personal access token' })
    });
    rebuild.request();
    await rebuild.flush();
    assert.match(logged.join('\n'), /HTTP 403/);
  } finally {
    console.error = originalError;
  }
});
