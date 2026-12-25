// 2026-12-11（A 组，淬审查 P1）：破妄侧栏路由的准入。
// 原来只有「库打不开就 503」，任意网页一个普通表单就能跨站 POST wake/sleep。
// 这里钉住准入判据：Host 必须是回环/私网 IP 字面量、跨站标记必须拒、Origin 有就必须与 Host 一致。
import { test } from 'node:test';
import assert from 'node:assert';
import { isTrustedRequest } from '../index.js';

const req = (headers = {}) => ({ headers });

test('同源回环请求放行', () => {
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713' })), true);
  assert.equal(isTrustedRequest(req({ host: 'localhost:25713' })), true);
  assert.equal(isTrustedRequest(req({ host: '[::1]:25713' })), true);
});

test('局域网 IP 放行（手机打开面板的正常用法）', () => {
  assert.equal(isTrustedRequest(req({ host: '192.168.1.5:25713' })), true);
  assert.equal(isTrustedRequest(req({ host: '10.0.0.9:25713' })), true);
  assert.equal(isTrustedRequest(req({ host: '172.20.1.2:25713' })), true);
});

test('跨站标记一律拒绝', () => {
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713', 'sec-fetch-site': 'cross-site' })), false);
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713', 'sec-fetch-site': 'same-site' })), false);
});

test('域名 Host 拒绝（DNS rebinding 的关键一步）', () => {
  // evil.com 解析到 127.0.0.1 时，Host 仍是域名 —— 这条挡住它。
  assert.equal(isTrustedRequest(req({ host: 'evil.com:25713', 'sec-fetch-site': 'same-origin' })), false);
  assert.equal(isTrustedRequest(req({ host: 'evil.com' })), false);
});

test('缺 Host 拒绝', () => {
  assert.equal(isTrustedRequest(req({})), false);
});

test('Origin 有就必须与 Host 一致', () => {
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713', origin: 'http://127.0.0.1:25713' })), true);
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713', origin: 'http://evil.com' })), false);
  // 'null'（沙箱 iframe / file:// 页面）放过：真正拦跨站的是 Host 与 Sec-Fetch-Site。
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713', origin: 'null' })), true);
  // 桌面端 Electron/webview 可能发 file:// —— 不是远程站点，放过。
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713', origin: 'file://' })), true);
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713', origin: 'file:///C:/app/index.html' })), true);
});

test('地址栏直接打开（Sec-Fetch-Site: none）放行', () => {
  assert.equal(isTrustedRequest(req({ host: '127.0.0.1:25713', 'sec-fetch-site': 'none' })), true);
});

test('看起来像私网但不是的 Host 拒绝', () => {
  assert.equal(isTrustedRequest(req({ host: '172.32.0.1:25713' })), false);
  assert.equal(isTrustedRequest(req({ host: '172.15.0.1:25713' })), false);
  assert.equal(isTrustedRequest(req({ host: '127.evil.com:25713' })), false);
});
