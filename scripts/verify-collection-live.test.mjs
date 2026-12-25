import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyAssets } from './verify-collection-live.mjs';

test('live verification retries until all served assets match', async () => {
  let calls = 0;
  let pauses = 0;
  await verifyAssets({
    baseUrl: 'https://example.test',
    assets: new Map([['/', Buffer.from('html')], ['/app.js', Buffer.from('js')]]),
    attempts: 2,
    fetcher: async url => {
      calls++;
      return new Response(calls === 1 ? 'old' : new URL(url).pathname === '/' ? 'html' : 'js');
    },
    pause: async () => { pauses++; }
  });
  assert.equal(calls, 4);
  assert.equal(pauses, 1);
});

test('live verification fails when an asset never matches', async () => {
  await assert.rejects(verifyAssets({
    baseUrl: 'https://example.test',
    assets: new Map([['/app.js', Buffer.from('new')]]),
    attempts: 1,
    fetcher: async () => new Response('old'),
    pause: async () => {}
  }), /app\.js/);
});
