// 2026-12-10：破妄的第一个 node --test 用例。
// 目的不是覆盖全部逻辑，而是把「建库 → 建表 → 触发器 → 检索」这条主链钉死，
// 让 CI 能在没有真库的机器上跑。原有 tests/*.check.mjs 依赖真库，所以另开这一个。
import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DDL } from '../index.js';

const EXPECTED_TABLES = [
  'pw_project',
  'pw_card',
  'pw_card_fts',
  'pw_identity',
  'pw_session',
  'pw_vec',
  'pw_state',
];

test('DDL 建出全部预期的表（含 FTS5）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'powang-schema-'));
  const db = new DatabaseSync(join(dir, 'test.db'));
  try {
    db.exec(DDL);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row.name);
    for (const t of EXPECTED_TABLES) {
      assert.ok(tables.includes(t), `缺少表：${t}（实际有：${tables.join(', ')}）`);
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FTS5 trigram 分词器可用（这是破妄检索的前提）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'powang-fts-cap-'));
  const db = new DatabaseSync(join(dir, 'test.db'));
  try {
    // 单独建一张小表验证 trigram 是否编进了这个 Node 的 sqlite。
    // 如果这里抛错，说明当前 Node 构建不带 trigram，破妄只能降级到 LIKE。
    let trigramOk = true;
    try {
      db.exec("CREATE VIRTUAL TABLE t USING fts5(x, tokenize='trigram')");
      db.prepare('INSERT INTO t(x) VALUES (?)').run('记忆插件工程质量');
      const hit = db.prepare("SELECT x FROM t WHERE t MATCH ?").all('记忆插件');
      assert.ok(hit.length >= 1, 'trigram 建表成功但匹配不到中文，检索前提不成立');
    } catch (error) {
      trigramOk = false;
      // 不是「跳过」，是明确记录：当前环境不支持 trigram。
      assert.fail(`FTS5 trigram 不可用：${error instanceof Error ? error.message : error}`);
    }
    assert.ok(trigramOk);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('插入卡片后触发器自动写进 FTS，且能检索出来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'powang-fts-'));
  const db = new DatabaseSync(join(dir, 'test.db'));
  try {
    db.exec(DDL);
    db.prepare(
      `INSERT INTO pw_card (kind, title, problem, solution, evidence, tags, importance, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'bug',
      'scheduler 一次抛错后永久 busy',
      'runOnce 的 running 闩没有 finally',
      '整段包 try/finally',
      'probe: tick2/tick3 都是 skipped busy',
      'scheduler,cortex',
      0.8,
      new Date().toISOString(),
    );

    // 英文词能命中
    const enHits = db
      .prepare('SELECT c.title FROM pw_card_fts f JOIN pw_card c ON c.id = f.rowid WHERE pw_card_fts MATCH ?')
      .all('scheduler');
    assert.ok(enHits.length >= 1, 'FTS 应能按英文词检索到刚插入的卡片');

    // 删除卡片后，触发器应把 FTS 里的条目一并删掉
    db.prepare('DELETE FROM pw_card WHERE title = ?').run('scheduler 一次抛错后永久 busy');
    const afterDelete = db
      .prepare('SELECT COUNT(*) AS n FROM pw_card_fts WHERE pw_card_fts MATCH ?')
      .all('scheduler');
    assert.equal(Number(afterDelete[0].n), 0, '删除卡片后 FTS 索引应同步清空');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
