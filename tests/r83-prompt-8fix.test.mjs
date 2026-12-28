import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateScriptFromNovel,
  generateStoryboardFromScript,
} from '../src/core/laoliP0Pipeline.js';
import {
  buildShotPromptsFromManifest,
  generateHuobaoDualPrompts,
  sanitizeFirstFrameAction,
} from '../src/core/huobaoPrompt.js';
import {
  evaluateSensitiveGate,
  detectSensitivePhrases,
  applyAllRewriteSuggestions,
} from '../src/core/sensitiveRewrite.js';
import { extractPropsFromText } from '../src/core/imagePromptLock.js';

const CAST = [
  { name: '贺平生', age: 14, lock: '十四岁少年，身高不足五尺，身形瘦弱，面色清秀带菜色，黑发束髻，粗布灰色杂役短打，布鞋，神情谨慎倔强', wardrobe: ['粗布灰色杂役短打'] },
  { name: '张老大', lock: '中年粗壮汉子，赤裸上半身，皮肤黝黑油亮，络腮胡，粗布长裤，嗓门粗哑，居高临下' },
  { name: '韩老三', lock: '瘦高型中年人，青灰长衫，面容精瘦，动作利落' },
];
const SCENES = [
  { name: '杂役大殿', timeOfDay: '白天室内昏暗', lighting: '油灯侧光，半脸阴影', lock: '杂役大殿，油灯昏黄，锚点：梁柱、油灯、长条凳、破窗光束' },
  { name: '秀竹峰院落', timeOfDay: '午后', lighting: '午后天光', lock: '秀竹峰院落，两只巨大水缸，锚点：水缸、院墙' },
  { name: '空房间', timeOfDay: '午后', lighting: '小窗斜光', lock: '空房间，地上铁制大碗，锚点：铁碗、木门、小窗' },
  { name: '后山瀑布浅潭', timeOfDay: '夜', lighting: '月光加水面反光', lock: '后山瀑布浅潭，锚点：瀑布、巨石、浅潭、竹影' },
];
const TEXT = [
  '杂役大殿。赤膊张老大俯视瘦弱少年，少年低头恭敬站立。“你叫贺平生？多大了？”',
  '杂役大殿。少年抬头谨慎回答，张老大漫不经心挑眉。“回张老大的话，我今年十四岁！是个五行灵根！”',
  '杂役大殿。张老大仰头大笑，周围汉子跟着哄笑。“原来是个费钱货，哈哈哈！”',
  '杂役大殿。油污大手拍在少年瘦弱肩膀上，少年肩膀一沉咬牙站稳。“从今日起，秀竹峰挑水的活儿便由你来负责了！”',
  '秀竹峰院落。韩老三领少年走过两只巨大水缸，少年仰头看缸。',
  '空房间。少年推开木门，环顾空房，目光落在地上铁碗。',
  '后山瀑布浅潭。少年挑两只大水桶到瀑布浅潭边，弯腰灌水。',
  '后山瀑布浅潭。少年挑满桶走崎岖山路，扁担压弯，脚步踉跄。',
  '后山瀑布浅潭。夜里少年第五次到水边，忽然停步盯住水底微光。“这是……”',
  '后山瀑布浅潭。水底破旧陶盆反射月光，少年伸手捞起陶盆苦笑。“我还以为是什么宝贝，原来是个破盆啊！”',
].join('\n');

function buildAll() {
  const script = generateScriptFromNovel(TEXT, { characters: CAST });
  const board = generateStoryboardFromScript(script, { characters: CAST, manifest: { scenes: SCENES } });
  const manifest = { characters: CAST, scenes: SCENES };
  const built = buildShotPromptsFromManifest(manifest, {
    shots: board.shots, segments: board.segments, engine: 'flow',
  });
  return { script, board, built };
}

test('r83-01 first-frame body carries source action and props', () => {
  const { built } = buildAll();
  const all = built.shots.map((s) => s.image_prompt).join('\n');
  assert.match(all, /首帧画面：/);
  assert.match(all, /拍在少年瘦弱肩膀上/);
  assert.match(all, /巨大水缸/);
  assert.match(all, /铁碗/);
  assert.match(all, /捞起陶盆/);
  assert.equal(sanitizeFirstFrameAction('林默缓缓转身跑向楼梯口'), '');
});

test('r83-02 co-frame characters and crowd extras stay out of CHAR_LOCK', () => {
  const { board, built } = buildAll();
  const names = (sh) => sh.characters.map((c) => c.name || c);
  assert.ok(names(board.shots[0]).includes('张老大') && names(board.shots[0]).includes('贺平生'));
  const crowd = board.shots.find((s) => (s.extras || []).length > 0);
  assert.ok(crowd, 'crowd shot exists');
  assert.equal(crowd.crowdMode, 'A');
  const crowdPrompt = built.shots.find((s) => s.shotId === crowd.shotId);
  assert.match(crowdPrompt.image_prompt, /群演背景：周围汉子/);
  assert.doesNotMatch(crowdPrompt.image_prompt, /CHAR_LOCK: 周围汉子/);
  const yard = board.shots.find((s) => s.scene.startsWith('秀竹峰院落'));
  assert.ok(names(yard).includes('韩老三') && names(yard).includes('贺平生'));
});

test('r83-03 shot time wins over night scene card; named lighting kept', () => {
  const { board, built } = buildAll();
  const dayPool = board.shots.find((s) => s.scene === '后山瀑布浅潭·日');
  const dayPrompt = built.shots.find((s) => s.shotId === dayPool.shotId);
  assert.match(dayPrompt.sceneLock.block, /时间:日/);
  assert.doesNotMatch(dayPrompt.image_prompt, /光影影调：月光/);
  assert.ok(dayPrompt.warnings.some((w) => w.code === 'scene_time_conflict'));
  const hall = built.shots[0];
  assert.match(hall.image_prompt, /油灯侧光/);
  const night = built.shots[built.shots.length - 1];
  assert.match(night.image_prompt, /月光加水面反光/);
  const room = built.shots.find((s) => s.sceneLocation === '空房间');
  assert.match(room.image_prompt, /小窗斜光/);
});

test('r83-04 sensitive gate catches minor age and bare chest incl locks', () => {
  const { built } = buildAll();
  assert.ok(built.stats.sensitiveWarnings > 0);
  const gate = evaluateSensitiveGate('[[CHAR_LOCK: 贺平生 | 年龄:14岁 | 外观:十四岁少年 | 服装:粗布短打]]\n赤裸上半身的汉子赤膊站立');
  assert.equal(gate.warn, true);
  assert.ok(gate.findings.some((f) => f.ruleId === 'mr_minor_exact_age'));
  assert.ok(gate.findings.some((f) => f.ruleId === 'ec_bare_chest'));
  assert.ok(gate.suggestions.length >= 2);
  assert.equal(evaluateSensitiveGate('二十四岁青年，三十四岁汉子，十八岁少女').findings.length, 0);
  const strict = evaluateSensitiveGate('十四岁少年', { blockOnMedium: true });
  assert.equal(strict.blocked, true);
  const harm = evaluateSensitiveGate('十四岁少年赤裸上半身');
  assert.equal(harm.blocked, true);
  // Dialogue verbatim protection: reported, never auto-rewritten.
  const dlg = '对白：“我今年十四岁！”';
  const det = detectSensitivePhrases(dlg);
  assert.equal(det.findings[0].inDialogue, true);
  assert.equal(det.findings[0].autoRewriteAllowed, false);
  assert.equal(applyAllRewriteSuggestions(dlg, det.findings).text, dlg);
});

test('r83-05 flow segments align to 8s/29 chars, no floor error, no split', () => {
  const { board, built } = buildAll();
  for (const seg of board.segments) {
    assert.ok(seg.durationSec <= 8.001, `${seg.segmentId} ${seg.durationSec}`);
    assert.ok((seg.dialogueChars || 0) <= 29, `${seg.segmentId} chars`);
  }
  assert.ok(board.segments.length >= 5);
  for (const seg of built.segments) {
    assert.ok(Math.abs(seg.timelineDurationSec - seg.durationSec) < 0.01,
      `${seg.segmentId} timeline ${seg.timelineDurationSec} vs ${seg.durationSec}`);
    assert.ok(!seg.errors.some((e) => e.code === 'BLOCK_DURATION_OUT_OF_RANGE'));
    assert.doesNotMatch(seg.video_prompt, /21s|活儿便由你来负责了.*负责了/);
  }
  const joined = built.segments.map((s) => s.video_prompt).join('\n');
  assert.match(joined, /秀竹峰挑水的活儿便由你来负责了/);
  const shortSegs = board.segments.filter((s) => s.segmentType === 'action_only');
  assert.ok(shortSegs.length >= 2 && shortSegs.every((s) => s.allowShort));
});

test('r83-06 no template-invented action, no location label residue', () => {
  const { board } = buildAll();
  const all = board.shots.map((s) => `${s.action}\n${s.visual}`).join('\n');
  assert.doesNotMatch(all, /半步后撤|手掌护住身前|开阔街景/);
  for (const sh of board.shots) {
    assert.doesNotMatch(sh.action, /^(杂役大殿|秀竹峰院落|空房间|后山瀑布浅潭)。/);
  }
  assert.ok(board.shots.every((s) => s.actionSource === 'source'));
});

test('r83-07 prop locks extracted, consistent, pending not invented', () => {
  const { built } = buildAll();
  const propNames = built.propCards.map((p) => p.name);
  for (const n of ['破陶盆', '水桶', '扁担', '水缸', '铁碗']) {
    assert.ok(propNames.includes(n), `prop ${n}`);
  }
  const all = built.shots.map((s) => s.image_prompt).join('\n');
  assert.match(all, /PROP_LOCK: 破陶盆/);
  assert.match(all, /PROP_LOCK: 铁碗 \| 材质:铁/);
  assert.equal(built.crossShotConsistency.drifts.filter((d) => d.entityType === 'prop').length, 0);
  const basin = built.propCards.find((p) => p.name === '破陶盆');
  assert.equal(basin.color, '');
  assert.ok(extractPropsFromText('少年捞起陶盆').length >= 1);
});

test('r83-08 manifest assets auto-feed locks, wardrobe not degraded', () => {
  const { board, built } = buildAll();
  const all = built.shots.map((s) => s.image_prompt).join('\n');
  assert.doesNotMatch(all, /服装:待填/);
  assert.doesNotMatch(all, /常服/);
  assert.match(all, /粗布灰色杂役短打/);
  assert.match(all, /青灰长衫/);
  const yard = board.shots.find((s) => s.scene.startsWith('秀竹峰院落'));
  assert.match(JSON.stringify(yard.characters), /青灰长衫/);
});

test('r83-09 default huobao mode unchanged (8-15s block rule kept)', () => {
  const dual = generateHuobaoDualPrompts({
    scene: '@杂役大殿',
    characters: ['@张老大'],
    shots: [{ scene: '@杂役大殿', characters: ['@张老大'], camera: '中景', action: '张老大站立', dialogue: '你叫贺平生？', durationSec: 2 }],
  });
  assert.ok(dual.errors.some((e) => e.code === 'BLOCK_DURATION_OUT_OF_RANGE'));
});
