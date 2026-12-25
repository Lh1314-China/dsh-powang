// 2026-12-11（第二轮复审 P1）：Host 判据挡不住「同一 Wi-Fi 的另一台设备」。
// 写路由（wake/sleep）额外要求对端地址是回环。
import { test } from 'node:test';
import assert from 'node:assert';
import { isLoopbackAddress } from '../index.js';

test('回环地址（IPv4 / IPv6 / mapped）判为真', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('127.1.2.3'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('[::1]'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
});

test('私网/公网地址判为假（写路由会拒）', () => {
  assert.equal(isLoopbackAddress('192.168.1.9'), false);
  assert.equal(isLoopbackAddress('10.0.0.8'), false);
  assert.equal(isLoopbackAddress('172.20.1.2'), false);
  assert.equal(isLoopbackAddress('8.8.8.8'), false);
  assert.equal(isLoopbackAddress(undefined), false);
  assert.equal(isLoopbackAddress(''), false);
});
