import test from 'node:test';
import assert from 'node:assert/strict';
import { AdminError, SESSION_MESSAGE, setBrandLabelChoice } from '../src/lib/admin.ts';

test('admin errors explain recent sign-in without disguising other refusals', async () => {
  const original = globalThis.fetch;
  try {
    for (const [status, detail, expected] of [
      [403, 'Recent sign-in required', SESSION_MESSAGE],
      [403, 'Cross-origin request blocked', 'Cross-origin request blocked'],
      [403, 'Admin access required', 'Admin access required'],
      [403, 'Neon Auth permission denied', 'Neon Auth permission denied'],
      [401, 'Unauthorized', 'Your admin session isn’t active. Sign out and sign back in to continue.'],
    ] as const) {
      globalThis.fetch = async () => Response.json({ detail }, { status });
      await assert.rejects(setBrandLabelChoice(true), (error: unknown) => {
        assert.ok(error instanceof AdminError);
        assert.equal(error.status, status);
        assert.equal(error.message, expected);
        return true;
      });
    }
    assert.match(SESSION_MESSAGE, /15 minutes/);
    assert.match(SESSION_MESSAGE, /retry your change/);
    assert.match(SESSION_MESSAGE, /Refreshing the page won’t renew/);
  } finally {
    globalThis.fetch = original;
  }
});
