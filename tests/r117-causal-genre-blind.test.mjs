import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BEAT_PHASES,
  CAUSAL_ISSUE_CODES,
  assertCausalGate,
  buildCausalGraph,
  evaluateCausalGate,
  normalizeBeatPhase,
} from '../src/core/causalGate.js';
import {
  GENRE_IDS,
  GENRE_QC_DIMENSIONS,
  GENRE_QC_PROFILES,
  buildGenreQcRubric,
  evaluateGenreQcMetrics,
  getGenreQcProfile,
  inferGenreFromText,
  listGenreQcProfiles,
  normalizeGenreId,
  resolveGenreQcProfile,
  scoreGenreQc,
} from '../src/core/genreQcProfiles.js';
import {
  annotatePronunciationRisks,
  comparePronunciation,
  scanPronunciationRisks,
} from '../src/core/pronunciationScan.js';
import {
  auditBlindStory,
  buildBlindReviewPrompt,
  scrubEngineeringText,
  stripBlindStory,
} from '../src/core/blindStoryStrip.js';

const codes = (report) => new Set(report.issues.map((i) => i.code));

function goodEpisode() {
  return {
    title: '铜铃夜话',
    format: 'full_episode',
    targetDurationSec: 60,
    projectConfig: {
      props: [{ id: 'star-key', name: '星盘钥匙', aliases: ['钥匙'] }],
      motifs: [{ id: 'bell', name: '铜铃', payoffMarkers: ['铜铃再次响起'] }],
    },
    beatSheet: {
      equilibrium: { objective: '交代钥匙来历', obstacle: '阿婆不肯说', visualProof: '钥匙递到林夕掌心', shots: ['s1', 's2'] },
      inciting: { objective: '追兵逼近', obstacle: '茶棚被围', visualProof: '林夕翻窗逃出', shots: ['s3', 's4'] },
      escalation: { objective: '打开石门', obstacle: '机关反噬', visualProof: '石门开启铜铃响', shots: ['s5', 's6'] },
      aftermath: { objective: '付出代价', obstacle: '阿婆留下断后', visualProof: '林夕回望火光', shots: ['s7', 's8'] },
    },
    shots: [
      { id: 's1', phase: 'equilibrium', durationSec: 8, location: '茶棚', action: '阿婆取出星盘钥匙递给林夕，檐下铜铃轻晃', dialogue: '拿好，别回头。', speaker: '阿婆', causal: { foreshadows: ['bell-promise'] } },
      { id: 's2', phase: 'equilibrium', durationSec: 8, location: '茶棚', action: '林夕握紧钥匙点头', dialogue: '密道在后山。', speaker: '阿婆', causal: { learns: [{ actor: '林夕', fact: '密道位置' }] } },
      { id: 's3', phase: 'inciting', durationSec: 8, location: '茶棚', action: '追兵踹开木门冲进来', dialogue: '人在这里！', speaker: '追兵', causal: { causeFrom: ['s2'], usesKnowledge: [{ actor: '林夕', fact: '密道位置' }], propsUsed: ['star-key'] } },
      { id: 's4', phase: 'inciting', durationSec: 8, location: '后山', action: '林夕翻窗跃出，沿小径狂奔', causal: { causeFrom: ['s3'] } },
      { id: 's5', phase: 'escalation', durationSec: 8, location: '后山', action: '林夕使用星盘钥匙打开石门', causal: { causeFrom: ['s4'] } },
      { id: 's6', phase: 'escalation', durationSec: 8, location: '石门内', action: '铜铃再次响起，石门在身后合拢', causal: { causeFrom: ['s5'], paysOff: ['bell-promise'] } },
      { id: 's7', phase: 'aftermath', durationSec: 8, location: '石门内', action: '林夕扶住石壁喘息，回望门缝火光', causal: { causeFrom: ['s6'] } },
      { id: 's8', phase: 'aftermath', durationSec: 8, location: '石门内', action: '门外传来敲门声，林夕攥紧钥匙', dialogue: '是谁？', speaker: '林夕', causal: { causeFrom: ['s7'] } },
    ],
  };
}

// ---------- causalGate: happy path & graph ----------

test('causal: well-formed episode passes the hard gate', () => {
  const report = evaluateCausalGate(goodEpisode());
  assert.equal(report.ok, true, JSON.stringify(report.errors, null, 2));
  assert.equal(report.blocked, false);
  assert.equal(report.metrics.shotCount, 8);
  assert.equal(report.phases.length, 4);
  assert.deepEqual(report.phases.map((p) => p.shotIds.length), [2, 2, 2, 2]);
});

test('causal: graph carries typed cause/prop/knowledge/foreshadow edges', () => {
  const graph = buildCausalGraph(goodEpisode());
  const kinds = new Set(graph.edges.map((e) => e.kind));
  for (const kind of ['cause', 'used_in', 'reveals_to', 'acted_on_in', 'sets_up', 'paid_off_in']) {
    assert.ok(kinds.has(kind), `missing edge kind ${kind}`);
  }
  assert.ok(graph.nodes.some((n) => n.kind === 'prop' && n.id === 'star-key'));
  assert.ok(graph.nodes.some((n) => n.kind === 'motif' && n.id === 'bell'));
});

test('causal: phase aliases normalize, unknown stays empty', () => {
  assert.equal(normalizeBeatPhase('setup_equilibrium'), 'equilibrium');
  assert.equal(normalizeBeatPhase('高潮'), 'escalation');
  assert.equal(normalizeBeatPhase('whatever'), '');
  assert.equal(BEAT_PHASES.length, 4);
});

test('causal: assertCausalGate throws with report attached', () => {
  assert.throws(
    () => assertCausalGate({ shots: [{ id: 'a', causal: { causeFrom: ['ghost'] } }] }, { requireBeatSheet: false }),
    (err) => err.code === 'CAUSAL_GATE_BLOCKED' && err.report.errors.length > 0,
  );
  assert.equal(assertCausalGate(goodEpisode()).ok, true);
});

// ---------- causalGate: beat sheet ----------

test('causal: missing, thin and incomplete phases are hard errors', () => {
  const ep = goodEpisode();
  delete ep.beatSheet.aftermath;
  ep.shots = ep.shots.filter((s) => s.phase !== 'aftermath');
  ep.beatSheet.inciting = { shots: ['s3'] };
  const report = evaluateCausalGate(ep, { minShotsPerPhase: 3 });
  const found = codes(report);
  assert.ok(found.has(CAUSAL_ISSUE_CODES.MISSING_BEAT_PHASE));
  assert.ok(found.has(CAUSAL_ISSUE_CODES.THIN_BEAT_PHASE));
  assert.ok(found.has(CAUSAL_ISSUE_CODES.INCOMPLETE_BEAT_PHASE));
  assert.equal(report.ok, false);
});

test('causal: phase order, unknown and duplicate sheet shots are caught', () => {
  const ep = goodEpisode();
  ep.beatSheet.equilibrium.shots = ['s1', 's2', 'ghost'];
  ep.beatSheet.inciting.shots = ['s3', 's1'];
  const shuffled = { ...ep, shots: [...ep.shots] };
  [shuffled.shots[0], shuffled.shots[7]] = [shuffled.shots[7], shuffled.shots[0]];
  const found = codes(evaluateCausalGate(shuffled));
  assert.ok(found.has(CAUSAL_ISSUE_CODES.BEAT_PHASE_UNKNOWN_SHOT));
  assert.ok(found.has(CAUSAL_ISSUE_CODES.BEAT_PHASE_DUPLICATE_SHOT));
  assert.ok(found.has(CAUSAL_ISSUE_CODES.BEAT_PHASE_ORDER));
});

// ---------- causalGate: capacity ----------

test('causal: explicit capacity caps and underfill are enforced', () => {
  const capped = evaluateCausalGate(goodEpisode(), { capacity: { maxLocations: 2 } });
  assert.ok(codes(capped).has(CAUSAL_ISSUE_CODES.EPISODE_CAPACITY_OVERLOAD));

  const underfilled = evaluateCausalGate({ ...goodEpisode(), targetDurationSec: 180 });
  assert.ok(codes(underfilled).has(CAUSAL_ISSUE_CODES.EPISODE_CAPACITY_UNDERFILL));
});

test('causal: default pacing rule flags a trailer-like location sprawl', () => {
  const shots = Array.from({ length: 16 }, (_, i) => ({
    id: `x${i + 1}`,
    durationSec: 10,
    location: `地点${(i % 6) + 1}`,
    action: '人物赶路',
  }));
  const report = evaluateCausalGate({ shots }, { requireBeatSheet: false });
  assert.ok(codes(report).has(CAUSAL_ISSUE_CODES.EPISODE_CAPACITY_OVERLOAD));
  assert.equal(report.metrics.locationCount, 6);
});

// ---------- causalGate: cause / foreshadowing ----------

test('causal: missing cause, future cause and causeless effect are caught', () => {
  const report = evaluateCausalGate({
    shots: [
      { id: 'a', action: '开场' },
      { id: 'b', causal: { causeFrom: ['ghost'] } },
      { id: 'c', causal: { causeFrom: ['d'] } },
      { id: 'd', causal: { isEffect: true } },
    ],
  }, { requireBeatSheet: false });
  const found = codes(report);
  assert.ok(found.has(CAUSAL_ISSUE_CODES.CAUSE_MISSING));
  assert.ok(found.has(CAUSAL_ISSUE_CODES.CAUSE_AFTER_EFFECT));
  assert.ok(found.has(CAUSAL_ISSUE_CODES.EFFECT_WITHOUT_CAUSE));
});

test('causal: foreshadowing orphan payoff, unpaid, order and carry-over', () => {
  const orphan = evaluateCausalGate({
    shots: [{ id: 'a' }, { id: 'b', causal: { paysOff: ['ring'] } }],
  }, { requireBeatSheet: false });
  assert.ok(codes(orphan).has(CAUSAL_ISSUE_CODES.FORESHADOWING_ORPHAN_PAYOFF));

  const unpaid = evaluateCausalGate({
    shots: [{ id: 'a', causal: { foreshadows: ['ring'] } }, { id: 'b' }],
  }, { requireBeatSheet: false });
  assert.ok(unpaid.errors.some((e) => e.code === CAUSAL_ISSUE_CODES.FORESHADOWING_UNPAID));

  const carryOver = evaluateCausalGate({
    foreshadowing: [{ id: 'ring', setupShotId: 'a', carryOver: true }],
    shots: [{ id: 'a' }, { id: 'b' }],
  }, { requireBeatSheet: false });
  assert.equal(carryOver.ok, true);
  assert.ok(carryOver.warnings.some((w) => w.code === CAUSAL_ISSUE_CODES.FORESHADOWING_UNPAID));

  const reversed = evaluateCausalGate({
    foreshadowing: [{ id: 'ring', setupShotId: 'b', payoffShotId: 'a' }],
    shots: [{ id: 'a' }, { id: 'b' }],
  }, { requireBeatSheet: false });
  assert.ok(codes(reversed).has(CAUSAL_ISSUE_CODES.FORESHADOWING_ORDER));

  const unknown = evaluateCausalGate({
    foreshadowing: [{ id: 'ring', setupShotId: 'ghost', payoffShotId: 'a' }],
    shots: [{ id: 'a' }],
  }, { requireBeatSheet: false });
  assert.ok(codes(unknown).has(CAUSAL_ISSUE_CODES.FORESHADOWING_UNKNOWN_SHOT));
});

test('causal: motif from project config must pay off; unconfigured motif is invisible', () => {
  const shots = [
    { id: 'a', action: '檐下铜铃轻晃' },
    { id: 'b', action: '人物离开院子' },
  ];
  const configured = evaluateCausalGate(
    { shots, projectConfig: { motifs: [{ id: 'bell', name: '铜铃', payoffMarkers: ['铜铃再次响起'] }] } },
    { requireBeatSheet: false },
  );
  assert.ok(codes(configured).has(CAUSAL_ISSUE_CODES.MOTIF_UNPAID));

  const unconfigured = evaluateCausalGate({ shots }, { requireBeatSheet: false });
  assert.equal(unconfigured.ok, true);
});

// ---------- causalGate: props & knowledge ----------

test('causal: unintroduced prop and destroyed-prop reuse via explicit fields', () => {
  const report = evaluateCausalGate({
    shots: [
      { id: 'a', causal: { propsUsed: ['seal'] } },
      { id: 'b', causal: { propsIntroduced: ['blade'], destroysProps: ['blade'] } },
      { id: 'c', causal: { propsUsed: ['blade'] } },
    ],
  }, { requireBeatSheet: false });
  const found = codes(report);
  assert.ok(found.has(CAUSAL_ISSUE_CODES.PROP_UNINTRODUCED));
  assert.ok(found.has(CAUSAL_ISSUE_CODES.PROP_DESTROYED_REUSE));
});

test('causal: prop lifecycle is config-driven with project marker words', () => {
  const config = {
    props: [{ id: 'moon-seal', name: '月印' }],
    lexicon: {
      introduceMarkers: ['捧出'], useMarkers: ['催动'], callbackMarkers: [],
      destroyMarkers: ['崩裂'], repairMarkers: ['重铸'], flashbackMarkers: ['忆起'],
    },
  };
  const shots = [
    { id: 'a', action: '长老捧出月印' },
    { id: 'b', action: '林夕催动月印，月印当场崩裂' },
    { id: 'c', action: '林夕再次催动月印' },
  ];
  const report = evaluateCausalGate({ shots, projectConfig: config }, { requireBeatSheet: false });
  assert.ok(report.errors.some((e) => e.code === CAUSAL_ISSUE_CODES.PROP_DESTROYED_REUSE && e.shotId === 'c'));

  // Same text without project config: no built-in prop names, no findings.
  assert.equal(evaluateCausalGate({ shots }, { requireBeatSheet: false }).ok, true);

  // Repair bridge and flashback both exempt the reuse.
  const repaired = evaluateCausalGate({
    projectConfig: config,
    shots: [shots[0], shots[1], { id: 'r', action: '工匠重铸月印' }, shots[2]],
  }, { requireBeatSheet: false });
  assert.equal(repaired.ok, true, JSON.stringify(repaired.errors));

  const flashback = evaluateCausalGate({
    projectConfig: config,
    shots: [shots[0], shots[1], { id: 'c', action: '林夕忆起当年催动月印的夜晚' }],
  }, { requireBeatSheet: false });
  assert.equal(flashback.ok, true, JSON.stringify(flashback.errors));
});

test('causal: premature knowledge use; same-shot learn and initial knowers pass', () => {
  const premature = evaluateCausalGate({
    shots: [
      { id: 'a', speaker: '林夕', causal: { usesKnowledge: [{ actor: '林夕', fact: '内奸身份' }] } },
      { id: 'b', causal: { learns: [{ actor: '林夕', fact: '内奸身份' }] } },
    ],
  }, { requireBeatSheet: false });
  assert.ok(codes(premature).has(CAUSAL_ISSUE_CODES.KNOWLEDGE_PREMATURE));

  const sameShot = evaluateCausalGate({
    shots: [{ id: 'a', causal: { learns: ['林夕:内奸身份'], usesKnowledge: ['林夕:内奸身份'] } }],
  }, { requireBeatSheet: false });
  assert.equal(sameShot.ok, true);

  const declared = evaluateCausalGate({
    projectConfig: { knowledge: [{ id: 'spy', label: '内奸身份', revealedAtShotId: 'b', knownByInitially: ['阿婆'] }] },
    shots: [
      { id: 'a', causal: { usesKnowledge: [{ actor: '阿婆', fact: '内奸身份' }] } },
      { id: 'b', causal: { learns: [{ actor: '林夕', fact: 'spy' }] } },
    ],
  }, { requireBeatSheet: false });
  assert.equal(declared.ok, true, JSON.stringify(declared.errors));
});

// ---------- genreQcProfiles ----------

test('genre: six profiles, weights sum to 1 and genuinely differ', () => {
  assert.equal(GENRE_IDS.length, 6);
  assert.equal(listGenreQcProfiles().length, 6);
  for (const p of listGenreQcProfiles()) {
    const sum = GENRE_QC_DIMENSIONS.reduce((acc, d) => acc + p.weights[d.id], 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${p.id} weights sum ${sum}`);
  }
  assert.ok(GENRE_QC_PROFILES.action.weights.motion > GENRE_QC_PROFILES.romance.weights.motion);
  assert.ok(GENRE_QC_PROFILES.romance.weights.expression > GENRE_QC_PROFILES.action.weights.expression);
  assert.ok(GENRE_QC_PROFILES.fantasy.weights.effects > GENRE_QC_PROFILES.comedy.weights.effects);
  assert.ok(GENRE_QC_PROFILES.suspense.thresholds.darkLumaFloor < GENRE_QC_PROFILES.romance.thresholds.darkLumaFloor);
});

test('genre: aliases, inference and explicit-vs-inferred resolution', () => {
  assert.equal(normalizeGenreId('仙侠'), 'fantasy');
  assert.equal(normalizeGenreId('thriller'), 'suspense');
  assert.equal(normalizeGenreId('不存在的题材'), 'general');
  assert.equal(inferGenreFromText('他在密室里发现证物与监控线索'), 'suspense');
  assert.equal(resolveGenreQcProfile({ genre: '喜剧', text: '命案密室' }).resolvedFrom, 'explicit');
  assert.equal(resolveGenreQcProfile({ genre: '喜剧' }).id, 'comedy');
  assert.equal(resolveGenreQcProfile({ text: '挥拳踢击，追逐对决' }).resolvedFrom, 'inferred');
  assert.equal(getGenreQcProfile('romance').label, '言情日常');
});

test('genre: same scores score differently per genre; floors block pass', () => {
  const scores = { identity: 0.8, motion: 0.95, expression: 0.4, camera: 0.8, lighting: 0.8, effects: 0.9, audioSync: 0.8 };
  const action = scoreGenreQc('action', scores);
  const romance = scoreGenreQc('romance', scores);
  assert.ok(action.score > romance.score);
  assert.ok(romance.floorBreaches.some((b) => b.id === 'expression'));
  assert.notEqual(romance.verdict, 'pass');

  const perfect = scoreGenreQc('general', { identity: 90, motion: 90, expression: 90, camera: 90, lighting: 90, effects: 90, audioSync: 90 });
  assert.equal(perfect.verdict, 'pass');
  assert.equal(perfect.score, 0.9);

  const partial = scoreGenreQc('general', { identity: 0.9 });
  assert.equal(partial.missingDimensions.length, 6);
});

test('genre: objective thresholds differentiate; hard fails need explicit profile', () => {
  const quiet = { motionEnergy: 1.0, meanLuma: 5, peakOffsetSec: 0.4 };
  assert.equal(evaluateGenreQcMetrics('romance', quiet).flags.some((f) => f.code === 'LOW_MOTION'), false);
  const actionFlags = evaluateGenreQcMetrics('action', quiet);
  assert.ok(actionFlags.flags.some((f) => f.code === 'LOW_MOTION' && f.severity === 'error'));
  assert.equal(actionFlags.ok, false);
  assert.equal(evaluateGenreQcMetrics('suspense', quiet).flags.some((f) => f.code === 'DARK_OR_BLANK'), false);
  assert.ok(evaluateGenreQcMetrics('romance', quiet).flags.some((f) => f.code === 'DARK_OR_BLANK'));
  assert.ok(evaluateGenreQcMetrics('comedy', quiet).flags.some((f) => f.code === 'AUDIO_PEAK_MISS' && f.severity === 'error'));
  assert.equal(evaluateGenreQcMetrics('romance', quiet).flags.some((f) => f.code === 'AUDIO_PEAK_MISS'), false);

  const inferred = resolveGenreQcProfile({ text: '挥拳踢击追逐对决爆破' });
  const inferredFlags = evaluateGenreQcMetrics(inferred, { motionEnergy: 0.5 });
  assert.ok(inferredFlags.flags.every((f) => f.severity === 'warning'));
});

test('genre: rubric carries dimensions, weights, vetoes and a JSON prompt', () => {
  const rubric = buildGenreQcRubric('suspense', { shotId: 's9', scene: '雨夜走廊' });
  assert.equal(rubric.dimensions.length, 7);
  assert.ok(rubric.dimensions.every((d) => d.check && d.weight > 0 && d.floor > 0));
  assert.ok(rubric.vetoRules.length > 0);
  assert.ok(rubric.prompt.includes('s9'));
  assert.ok(rubric.prompt.includes('JSON'));
  assert.ok(rubric.prompt.includes('悬疑推理'));
});

// ---------- pronunciationScan ----------

test('pronunciation: safe compounds are suppressed, risky compounds flagged high', () => {
  const safe = scanPronunciationRisks('他很快乐，听着音乐走进银行。');
  assert.equal(safe.findings.length, 0, JSON.stringify(safe.findings));

  const risky = scanPronunciationRisks('银行行长看着主角的长相，买了便宜货。');
  const byWord = new Map(risky.findings.map((f) => [f.word, f]));
  assert.equal(byWord.get('行长')?.suggestedReading, 'háng');
  assert.equal(byWord.get('主角')?.suggestedReading, 'jué');
  assert.equal(byWord.get('长相')?.suggestedReading, 'zhǎng');
  assert.equal(byWord.get('便宜')?.suggestedReading, 'pián');
  assert.ok(risky.findings.every((f) => f.severity === 'high'));
  assert.equal(risky.ok, false);
});

test('pronunciation: bare polyphone is medium; custom entries and safe list apply', () => {
  const bare = scanPronunciationRisks('这件事他行不行？');
  assert.ok(bare.findings.some((f) => f.char === '行' && f.severity === 'medium'));

  const custom = scanPronunciationRisks('他去了亳州。', {
    customEntries: [{ char: '亳', readings: ['bó'], riskyCompounds: [{ word: '亳州', reading: 'bó' }] }],
  });
  assert.ok(custom.findings.some((f) => f.word === '亳州' && f.severity === 'high'));

  const suppressed = scanPronunciationRisks('这件事他行不行？', { customSafeCompounds: ['行不行'] });
  assert.equal(suppressed.findings.length, 0);
});

test('pronunciation: line input keeps ids; annotation inserts readings', () => {
  const report = scanPronunciationRisks([
    { id: 's1', speaker: '林夕', text: '行长来了。' },
    { id: 's2', speaker: '阿婆', text: '坐下喝茶。' },
  ]);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].lineId, 's1');
  assert.equal(annotatePronunciationRisks('行长来了。'), '行长(háng)来了。');
});

test('pronunciation: homophone substitutions do not fail the line', () => {
  const report = comparePronunciation('他在家里等我', '她再家里等我');
  assert.equal(report.homophoneOnly, true);
  assert.equal(report.ok, true);
  assert.equal(report.severe, false);
  assert.ok(report.substitutions.every((s) => s.kind === 'homophone'));
});

test('pronunciation: tone and near-homophone cost less than hard misreads', () => {
  const tone = comparePronunciation('他是我的朋友啊', '他诗我的朋友啊');
  assert.ok(tone.substitutions.some((s) => s.kind === 'tone_mismatch'));
  assert.equal(tone.ok, true);

  const near = comparePronunciation('他知道真相', '他资道真相', { pinyinMap: { 资: 'zi1' } });
  assert.ok(near.substitutions.some((s) => s.kind === 'near_homophone'));

  const hard = comparePronunciation('他去学校上课', '他去医院看病');
  assert.equal(hard.severe, true);
  assert.equal(hard.ok, false);
  assert.ok(hard.phoneticErrorRate > tone.phoneticErrorRate);

  const dropped = comparePronunciation('我们现在就出发去车站', '我们出发');
  assert.equal(dropped.severe, true);
  assert.ok(dropped.deletions.length > 0);
});

// ---------- blindStoryStrip ----------

function messyScript() {
  return {
    title: '铜铃夜话',
    genre: 'suspense',
    projectId: 'proj-secret-1',
    model: 'some-model-x',
    cast: [{ name: '林夕', role: '茶棚伙计', voiceId: 'v-123', referenceImage: 'https://cdn.example.com/a.png' }],
    shots: [
      {
        id: 'shot-01', durationSec: 6, location: '茶棚',
        action: '林夕推开木门走进来 [图1] prompt: cinematic wide shot',
        dialogueLines: [{ speaker: '林夕', text: '阿婆，茶还热吗？' }],
        prompt: 'masterpiece, 8k', seed: 42, assetHash: 'abcdef0123456789abcdef',
        assets: { image: '/tmp/frame01.png' }, qcScore: 0.99, causal: { causeFrom: [] },
      },
      {
        id: 'shot-02', durationSec: 6, location: '茶棚',
        action: '阿婆递给林夕一碗热茶，见 https://example.com/ref.png',
        dialogueLines: [{ speaker: '阿婆', text: '趁热喝。' }],
      },
    ],
  };
}

test('blind: strip whitelists viewer material and scrubs engineering tokens', () => {
  const blind = stripBlindStory(messyScript());
  assert.equal(blind.shotCount, 2);
  assert.equal(blind.cast[0].name, '林夕');
  assert.ok(blind.text.includes('推开木门'));
  assert.ok(blind.text.includes('阿婆，茶还热吗？'));
  for (const leak of ['prompt', 'cinematic', 'http', 'frame01', 'abcdef0123456789', 'some-model', 'proj-secret', 'v-123', '图1', 'shot-01']) {
    assert.equal(blind.text.includes(leak), false, `leaked ${leak}`);
  }
  assert.equal(blind.digest, stripBlindStory(messyScript()).digest);
  assert.equal(scrubEngineeringText('看 [图2] 和 a/b.png 好'), '看 和 好');
});

test('blind: exposition dump and talking-head streak are pre-flagged', () => {
  const lecture = {
    shots: Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}`, location: '大殿',
      action: '长老站在台阶上',
      dialogueLines: [{ speaker: '长老', text: '所谓宗门规矩就是自古以来传下来的你要知道这其中的道理非常深奥' }],
    })),
  };
  const report = auditBlindStory(lecture);
  const found = new Set(report.findings.map((f) => f.code));
  assert.ok(found.has('EXPOSITION_DUMP'));
  assert.ok(found.has('TALKING_HEAD_STREAK'));
  assert.ok(report.metrics.expositionRatio >= 0.5);
});

test('blind: weak opening and ending hooks flagged on episode-length cuts', () => {
  const flat = {
    shots: Array.from({ length: 8 }, (_, i) => ({
      id: `s${i}`, location: '院子',
      action: '人物在院子里散步，抬起茶杯喝茶',
      dialogueLines: [{ speaker: '林夕', text: '今天天气不错。' }],
    })),
  };
  const found = new Set(auditBlindStory(flat).findings.map((f) => f.code));
  assert.ok(found.has('OPENING_HOOK_WEAK'));
  assert.ok(found.has('ENDING_HOOK_MISSING'));

  const hooked = {
    shots: [
      { id: 'a', action: '警报响起，林夕冲向大门挡住追兵', dialogueLines: [{ speaker: '林夕', text: '快跑！' }] },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `m${i}`, action: '林夕迈步穿过走廊，伸手推开侧门',
        dialogueLines: [{ speaker: '林夕', text: '跟上。' }],
      })),
      { id: 'z', action: '门外传来敲门声', dialogueLines: [{ speaker: '林夕', text: '是谁？' }] },
    ],
  };
  const hookedFound = new Set(auditBlindStory(hooked).findings.map((f) => f.code));
  assert.equal(hookedFound.has('OPENING_HOOK_WEAK'), false);
  assert.equal(hookedFound.has('ENDING_HOOK_MISSING'), false);
});

test('blind: tell-not-show and premise spoken before shown', () => {
  const tell = auditBlindStory({
    shots: [{ id: 'a', action: '林夕感到悲伤，内心痛苦', dialogueLines: [] }],
  });
  assert.ok(tell.findings.some((f) => f.code === 'TELL_NOT_SHOW'));

  const spokenFirst = auditBlindStory({
    shots: [
      { id: 'a', action: '两人坐在桌边', dialogueLines: [{ speaker: '林夕', text: '星盘钥匙能开石门。' }] },
      { id: 'b', action: '林夕举起星盘钥匙对准锁孔', dialogueLines: [] },
    ],
  }, { premiseTerms: ['星盘钥匙'] });
  assert.ok(spokenFirst.findings.some((f) => f.code === 'PREMISE_SPOKEN_BEFORE_SHOWN' && f.severity === 'error'));
  assert.equal(spokenFirst.ok, false);

  const shownFirst = auditBlindStory({
    shots: [
      { id: 'a', action: '林夕举起星盘钥匙对准锁孔', dialogueLines: [] },
      { id: 'b', action: '两人站在石门前', dialogueLines: [{ speaker: '林夕', text: '星盘钥匙能开石门。' }] },
    ],
  }, { premiseTerms: ['星盘钥匙'] });
  assert.equal(shownFirst.findings.some((f) => f.code === 'PREMISE_SPOKEN_BEFORE_SHOWN'), false);
});

test('blind: review prompt is blind, dimensioned and JSON-shaped', () => {
  const prompt = buildBlindReviewPrompt(messyScript());
  assert.ok(prompt.includes('hookStrength'));
  assert.ok(prompt.includes('showDontTell'));
  assert.ok(prompt.includes('"decision"'));
  assert.equal(prompt.includes('cinematic'), false);
  assert.equal(prompt.includes('some-model'), false);

  const fromStripped = auditBlindStory(stripBlindStory(messyScript()));
  assert.equal(fromStripped.metrics.shotCount, 2);
});
