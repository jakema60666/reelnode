/**
 * tests/r57-sensitive-rewrite.test.mjs
 * JB-5: Sensitive phrase detection & opt-in safe rewrite suggestions
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SENSITIVE_CATEGORIES,
  DEMO_SENSITIVE_SAMPLE,
  detectSensitivePhrases,
  applyRewriteSuggestion,
  applyAllRewriteSuggestions,
} from '../src/core/sensitiveRewrite.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('r57: detects all 7 sensitive categories with accurate offsets and required fields', () => {
  const sample = [
    '暴雨中地上鲜血四溅，',
    '男人哭着说不想活了，',
    '未成年少女被殴打，',
    '对方突然匕首刺入胸口，',
    '桌上散落着白色粉末，',
    '两人衣衫不整喘息着争吵，',
    '他吼道我要弄死你。',
  ].join('');

  const res = detectSensitivePhrases(sample);
  assert.equal(res.ok, true);
  assert.equal(res.readOnly, true);
  assert.equal(res.textChanged, false);
  assert.equal(res.originalText, sample);

  const cats = new Set(res.findings.map((f) => f.category));
  for (const key of Object.keys(SENSITIVE_CATEGORIES)) {
    assert.ok(cats.has(key), `expected category ${key} to be detected`);
  }

  for (const f of res.findings) {
    assert.ok(f.id && typeof f.id === 'string');
    assert.ok(f.severity === 'high' || f.severity === 'medium');
    assert.equal(sample.slice(f.start, f.end), f.match);
    assert.ok(f.context.includes(f.match));
    assert.ok(f.reason && f.reason.length > 5);
    assert.ok(f.suggestion && f.suggestion.length > 5);
    assert.ok(f.preserveNote && f.preserveNote.length > 5);
  }
});

test('r57: detection is strictly read-only and never modifies input text', () => {
  const before = DEMO_SENSITIVE_SAMPLE;
  const res = detectSensitivePhrases(before);
  assert.equal(res.textChanged, false);
  assert.equal(res.originalText, before);
  assert.ok(res.findings.length >= 4);
  assert.equal(before, DEMO_SENSITIVE_SAMPLE);
});

test('r57: applyRewriteSuggestion replaces only the single user-selected occurrence', () => {
  const text = '第一处鲜血四溅，第二处依然鲜血四溅。';
  const res = detectSensitivePhrases(text);
  assert.equal(res.findings.length, 2);

  const first = res.findings[0];
  const second = res.findings[1];
  const out = applyRewriteSuggestion(text, first.id, res.findings);
  assert.equal(out.applied, true);
  assert.ok(out.text.includes(first.suggestion));
  // The second occurrence MUST remain untouched
  assert.equal(out.text.endsWith(`第二处依然${second.match}。`), true);
  assert.equal(text, '第一处鲜血四溅，第二处依然鲜血四溅。');
});

test('r57: applyAllRewriteSuggestions updates all non-ignored matches without offset drift', () => {
  const text = '开场鲜血四溅，随后匕首刺入胸口，最后他冷笑说我要弄死你。';
  const res = detectSensitivePhrases(text);
  assert.equal(res.findings.length, 3);

  // Ignore the middle finding explicitly
  const ignoredId = res.findings[1].id;
  const resIgnored = detectSensitivePhrases(text, { ignoredIds: [ignoredId] });
  assert.equal(resIgnored.summary.ignored, 1);
  assert.equal(resIgnored.summary.active, 2);

  const out = applyAllRewriteSuggestions(text, resIgnored.findings);
  assert.equal(out.appliedCount, 2);
  assert.ok(!out.text.includes('鲜血四溅'));
  assert.ok(!out.text.includes('我要弄死你'));
  assert.ok(out.text.includes('匕首刺入胸口'), 'ignored finding must stay untouched');
});

test('r57: clean cinematic prompt produces zero false positives', () => {
  const clean = [
    '第3场 清晨咖啡馆 · 内',
    '△ 暖色晨光透过落地窗洒在木桌上，林深端起温热的拿铁轻声开口。',
    '林深：昨天的雨停了，我们重新开始吧。',
    '△ 苏晚微微一愣，指尖轻轻摩挲杯沿，镜头缓慢推近她眼底的光。',
  ].join('\n');

  const res = detectSensitivePhrases(clean);
  assert.equal(res.findings.length, 0);
  assert.equal(res.summary.total, 0);
  assert.equal(res.textChanged, false);
});

test('r57: skips lock metadata blocks without false positives and preserves exact offsets', () => {
  const text = [
    '[[CHAR_LOCK: 林深，曾目睹鲜血四溅与匕首刺入胸口，左眉浅疤]]',
    '[[SCENE_LOCK: 血泊中的废弃仓库，冷青光]]',
    '[[IDENTITY_LOCK: 成年刑警，勿改外观]]',
    '[[OUTFIT: 深灰长款风衣]]',
    '[[LIGHTING: 侧逆冷光]]',
    '[[STYLE_PACK: 电影写实]]',
    '正文镜头：雨夜街角，地上鲜血四溅，林深停下脚步。',
  ].join('\n');

  const res = detectSensitivePhrases(text);
  assert.equal(res.metadataSkippedCount, 6);
  assert.equal(res.findings.length, 1);
  const f = res.findings[0];
  assert.equal(f.match, '鲜血四溅');
  assert.equal(text.slice(f.start, f.end), '鲜血四溅');
  assert.ok(f.start > text.indexOf('正文镜头：'));
});

test('r57: static contract for HTML, UI script/css, and script importer hook', () => {
  const html = fs.readFileSync(path.join(ROOT, 'reelnode-mvp.html'), 'utf8');
  const uiJs = fs.readFileSync(path.join(ROOT, 'canvas/mvp-sensitive-rewrite.js'), 'utf8');
  const uiCss = fs.readFileSync(path.join(ROOT, 'canvas/mvp-sensitive-rewrite.css'), 'utf8');
  const siJs = fs.readFileSync(path.join(ROOT, 'canvas/mvp-script-importer.js'), 'utf8');

  assert.ok(html.includes('id="btnSensitiveCheck"'));
  assert.ok(html.includes('id="sensitiveRewriteModal"'));
  assert.ok(html.includes('./canvas/mvp-sensitive-rewrite.js'));
  assert.ok(html.includes('./canvas/mvp-sensitive-rewrite.css'));

  assert.ok(uiJs.includes('srBtnUndo'));
  assert.ok(uiJs.includes('srBtnReset'));
  assert.ok(uiJs.includes('采用此改写'));
  assert.ok(uiJs.includes('srHighlightPreview'));
  assert.ok(uiCss.includes('#sensitiveRewriteModal'));

  assert.ok(siJs.includes('siBtnCheckSensitive'));
});
