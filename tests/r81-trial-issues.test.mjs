import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateScriptFromNovel,
  generateStoryboardFromScript,
  validateRhythmClock,
} from '../src/core/laoliP0Pipeline.js';

const CAST = [
  { name: '贺平生', age: 14, lock: '十四岁少年，身形瘦弱，粗布灰色杂役短打', voice: '少年音', wardrobe: ['粗布灰色杂役短打'] },
  { name: '张老大', lock: '中年粗壮汉子，络腮胡，嗓门粗哑', voice: '粗哑大嗓门' },
  { name: '韩老三', lock: '瘦高型中年人，青灰长衫', voice: '平淡催促' },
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

test('r81-01 scenes do not collapse: paragraph-start locations and night split', () => {
  const script = generateScriptFromNovel(TEXT, { characters: CAST });
  assert.deepEqual(
    script.scenes.map((s) => `${s.location}·${s.timeOfDay}`),
    ['杂役大殿·日', '秀竹峰院落·日', '空房间·日', '后山瀑布浅潭·日', '后山瀑布浅潭·夜里'],
  );
  assert.equal(script.scenes[1].intExt, 'EXT');
  assert.equal(script.scenes[2].intExt, 'INT');
});

test('r81-02 dialogue mentioning place/time does not move scene', () => {
  const script = generateScriptFromNovel('空房间。少年道：“明天去后山瀑布浅潭，夜里再去大殿。”', { characters: CAST });
  assert.equal(script.scenes.length, 1);
  assert.equal(script.scenes[0].location, '空房间');
});

test('r81-03 no fake characters and speaker attribution by clause subject', () => {
  const script = generateScriptFromNovel(TEXT, { characters: CAST });
  assert.deepEqual(script.characters, ['贺平生', '张老大', '韩老三']);
  assert.deepEqual(
    script.beats.filter((b) => b.type === 'dialogue').map((b) => b.speaker),
    ['张老大', '贺平生', '张老大', '张老大', '贺平生', '贺平生'],
  );
});

test('r81-04 age bands from age/lock, self-report does not override lock', () => {
  const script = generateScriptFromNovel(TEXT, { characters: CAST });
  assert.equal(script.characterProfiles['贺平生'].ageBand, '少年');
  assert.equal(script.characterProfiles['张老大'].ageBand, '中年');
  assert.equal(script.characterProfiles['韩老三'].ageBand, '中年');
});

test('r81-05 storyboard collapses silent filler, dialogue density recovered', () => {
  const script = generateScriptFromNovel(TEXT, { characters: CAST });
  const board = generateStoryboardFromScript(script);
  assert.ok(board.shots.length <= 12, `shots=${board.shots.length}`);
  assert.ok(board.stats.dialogueShotRatio >= 0.5, `ratio=${board.stats.dialogueShotRatio}`);
  assert.ok(board.stats.charsPerSec >= 1.8, `cps=${board.stats.charsPerSec}`);
  assert.equal(board.stats.collapseStats.droppedLocationLabels, 10);
  // Zero invented dialogue: every dialogue shot text comes from source quotes.
  for (const sh of board.shots.filter((s) => s.dialogue)) {
    assert.ok(TEXT.includes(sh.dialogue.replace(/[，。！？…]+$/g, '').slice(0, 4)));
  }
});

test('r81-06 C27 source-sparse is warning, dilution stays error', () => {
  const sparse = [
    { shotId: 'S1', segmentId: 'SEG1', durationSec: 2, action: '少年站立', dialogue: '走吧。' },
    { shotId: 'S2', segmentId: 'SEG1', durationSec: 2.2, action: '挑水', dialogue: '' },
    { shotId: 'S3', segmentId: 'SEG1', durationSec: 2.4, action: '灌水', dialogue: '' },
    { shotId: 'S4', segmentId: 'SEG1', durationSec: 4, action: '捞盆', dialogue: '破盆。' },
  ];
  const res = validateRhythmClock(sparse, { totalSec: 20 });
  assert.ok(res.issues.some((i) => i.code.startsWith('C27_SOURCE_SPARSE') && i.severity === 'warning'));
  assert.ok(!res.issues.some((i) => i.code === 'C27_DIALOGUE_DENSITY_LOW'));
});
