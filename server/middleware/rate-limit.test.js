import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, rateLimitKey } from './rate-limit.js';

function fakeRes() {
  return {
    headers: {},
    statusCode: null,
    payload: null,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.payload = body; return this; },
  };
}

test('rate limiter allows up to max requests in the window, then 429s', () => {
  const limit = createRateLimiter({ windowMs: 60_000, max: 3, keyFor: rateLimitKey });
  const req = () => ({ ip: '10.0.0.1', userId: 'user-1' });

  for (let i = 0; i < 3; i += 1) {
    let nextCalled = false;
    limit(req(), fakeRes(), () => { nextCalled = true; });
    assert.equal(nextCalled, true);
  }

  const res = fakeRes();
  let nextCalled = false;
  limit(req(), res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 429);
  assert.deepEqual(res.payload, { error: 'Too many requests. Try again later.' });
  assert.ok(Number(res.headers['Retry-After']) >= 1);
});

test('rate limiter buckets are independent per user', () => {
  const limit = createRateLimiter({ windowMs: 60_000, max: 1, keyFor: rateLimitKey });
  const noop = () => {};

  limit({ ip: '10.0.0.1', userId: 'user-1' }, fakeRes(), noop);
  const otherRes = fakeRes();
  let nextCalled = false;
  limit({ ip: '10.0.0.1', userId: 'user-2' }, otherRes, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
