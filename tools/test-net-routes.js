#!/usr/bin/env node
/**
 * Route-walking tests for lib/net.js.
 *
 * A machine with a VPN/Clash client has two ways to reach GitHub: straight out,
 * or through the tunnel. Neither is universally right — a tunnel that is up but
 * rate-limited answers 403 where a direct request succeeds, and a locked-down
 * network only works through the tunnel. net.js therefore tries direct first and
 * falls back, and these tests pin that behaviour down without touching a socket.
 */
const path = require('path');
const net = require(path.join(__dirname, '..', 'src', 'main', 'lib', 'net.js'));

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, error: err });
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}
const assert = require('assert');

test('an explicit proxy is the only route', () => {
  assert.deepStrictEqual(net.proxyCandidates('http://127.0.0.1:7897'), ['http://127.0.0.1:7897']);
});

test('an empty setting means direct first, system proxy second', () => {
  const routes = net.proxyCandidates('');
  assert.strictEqual(routes[0], '');
  // The second entry depends on the machine; if Windows has no proxy it is absent.
  assert.ok(routes.length === 1 || routes.length === 2);
  if (routes.length === 2) assert.ok(/^https?:\/\//.test(routes[1]), `bad fallback: ${routes[1]}`);
});

test('network errors are retryable, protocol errors are not', () => {
  for (const code of ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE']) {
    assert.ok(net.isRetryableNetworkError(Object.assign(new Error('x'), { code })), `${code} should retry`);
  }
  for (const message of ['请求超时', '下载超时', 'socket hang up']) {
    assert.ok(net.isRetryableNetworkError(new Error(message)), `${message} should retry`);
  }
  assert.ok(!net.isRetryableNetworkError(new Error('无效的 URL: x')));
  assert.ok(!net.isRetryableNetworkError(Object.assign(new Error('x'), { code: 'ERR_INVALID_ARG_TYPE' })));
});

test('resolveProxy still reports where the setting came from', () => {
  const explicit = net.resolveProxy('http://1.2.3.4:8080');
  assert.strictEqual(explicit.source, 'settings');
  const auto = net.resolveProxy('');
  assert.ok(['system', ''].includes(auto.source));
});

(async () => {
  console.log(`\n结果：${passed} 通过，${failures.length} 失败`);
  if (failures.length) process.exit(1);
})();
