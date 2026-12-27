import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NODE_REGISTRY_SCHEMA_VERSION,
  NodeRegistryError,
  validateNodeDefinition,
  normalizeNodeDefinition,
  createNodeRegistry,
  registerNode,
  registerNodes,
  validateRegistry,
  hasNodeType,
  listNodeTypes,
  listNodeDefinitions,
  getNodeDefinition,
  getRenderDeclaration,
  getNodeTools,
  listTools,
  buildBootManifest,
  listPorts,
  hasPort,
  getPort,
  validateConnection,
  assertConnection,
} from '../src/core/nodeRegistry.js';

import {
  INDEPENDENT_REVIEW_SCHEMA_VERSION,
  REVIEW_VERDICTS,
  IndependentReviewError,
  validateIssue,
  deriveVerdict,
  validateReview,
  createReview,
  addIssue,
  approveReview,
  rejectReviewByUser,
  isApprovable,
  summarizeReview,
  formatIssueSheet,
} from '../src/core/independentReview.js';

/* ============================================================================
 * P1 第四组之一: nodeRegistry.js
 * ========================================================================== */

const characterCard = {
  type: 'character_card',
  label: '角色卡',
  category: 'reference',
  ports: {
    inputs: [{ id: 'prompt_in', dataType: 'text' }],
    outputs: [{ id: 'image_out', dataType: 'image', label: '设定表' }],
  },
  tools: ['generate_image', { id: 'upscale_image', label: '放大' }],
  render: { kind: 'card', component: 'CharacterCardNode', width: 320, aspectRatio: '3:4' },
};

const shotNode = {
  type: 'shot',
  label: '镜头',
  ports: [
    { id: 'character_in', direction: 'input', dataType: 'image', multiple: true },
    { id: 'scene_in', direction: 'input', dataType: 'image', required: true },
    { id: 'video_out', direction: 'output', dataType: 'video' },
  ],
  tools: ['generate_video'],
  render: { kind: 'shot', component: 'ShotNode' },
};

test('registry: register normalizes ports/tools/render and freezes everything', () => {
  const registry = createNodeRegistry([characterCard, shotNode]);
  assert.equal(registry.schemaVersion, NODE_REGISTRY_SCHEMA_VERSION);
  assert.deepEqual(listNodeTypes(registry), ['character_card', 'shot']);
  assert.equal(hasNodeType(registry, 'shot'), true);
  assert.equal(hasNodeType(registry, 'nope'), false);

  const def = getNodeDefinition(registry, 'character_card');
  assert.deepEqual(
    def.ports.map((p) => [p.id, p.direction, p.dataType]),
    [['prompt_in', 'input', 'text'], ['image_out', 'output', 'image']],
  );
  assert.deepEqual(getNodeTools(registry, 'character_card').map((t) => t.id), ['generate_image', 'upscale_image']);
  assert.equal(getRenderDeclaration(registry, 'character_card').component, 'CharacterCardNode');
  assert.equal(Object.isFrozen(registry), true);
  assert.equal(Object.isFrozen(def), true);
  assert.equal(Object.isFrozen(def.ports), true);
  assert.equal(Object.isFrozen(def.ports[0]), true);
  assert.equal(Object.isFrozen(def.render), true);
  assert.throws(() => { def.ports.push({ id: 'x' }); }, TypeError);
  // 输入声明未被改动
  assert.equal(characterCard.ports.inputs[0].direction, undefined);
});

test('registry: new node only adds a registration, boot manifest picks it up untouched', () => {
  const base = createNodeRegistry([characterCard, shotNode]);
  const before = buildBootManifest(base);
  assert.deepEqual(before.nodeTypes.map((n) => n.type), ['character_card', 'shot']);

  // 新增节点类型 = 多一条声明；boot 只读 manifest，无需改 boot 代码
  const extended = registerNode(base, {
    type: 'voice_track',
    label: '配音轨',
    ports: [{ id: 'audio_out', direction: 'output', dataType: 'audio' }],
    tools: ['synthesize_voice', 'generate_video'],
    render: { kind: 'track', component: 'VoiceTrackNode' },
  });
  const after = buildBootManifest(extended);
  assert.deepEqual(after.nodeTypes.map((n) => n.type), ['character_card', 'shot', 'voice_track']);
  assert.deepEqual(after.nodeTypes[2].outputs, ['audio_out']);
  assert.equal(after.nodeTypes[2].render.component, 'VoiceTrackNode');
  // 工具面去重汇总
  assert.deepEqual(listTools(extended), ['generate_image', 'upscale_image', 'generate_video', 'synthesize_voice']);
  assert.deepEqual(after.tools, listTools(extended));
  // 原注册表不可变：派生不影响基线
  assert.deepEqual(listNodeTypes(base), ['character_card', 'shot']);
  assert.equal(listNodeDefinitions(extended).length, 3);
});

test('registry: duplicate registration is blocked, never silently overwritten', () => {
  const registry = createNodeRegistry([characterCard]);
  assert.throws(
    () => registerNode(registry, { ...characterCard, version: '2', render: { kind: 'card' } }),
    (err) => {
      assert.ok(err instanceof NodeRegistryError);
      assert.equal(err.code, 'DUPLICATE_NODE_TYPE');
      assert.equal(err.details.nodeType, 'character_card');
      return true;
    },
  );
  // 批量注册里自带重复同样整批拦截
  assert.throws(() => createNodeRegistry([shotNode, shotNode]), /重复注册/);
  assert.throws(() => registerNodes(registry, [shotNode, characterCard]), /重复注册/);
  // 原表仍是旧版本
  assert.equal(getNodeDefinition(registry, 'character_card').version, '1');
});

test('registry: invalid declarations are rejected with every error listed', () => {
  const bad = {
    type: '9bad type',
    ports: [
      { id: 'in', direction: 'sideways', dataType: 'image' },
      { id: 'in', direction: 'input' },
      { id: 'ok_in', direction: 'input', dataType: 'image', required: 'yes' },
    ],
    tools: ['generate_image', 'generate_image', ''],
    render: { kind: '', width: -10 },
  };
  const result = validateNodeDefinition(bad);
  assert.equal(result.ok, false);
  assert.equal(result.definition, null);
  const paths = result.errors.map((e) => e.path);
  assert.ok(paths.includes('type'));
  assert.ok(paths.includes('ports[0].direction'));
  assert.ok(paths.includes('ports[1].id')); // 端口 id 重复
  assert.ok(paths.includes('ports[1].dataType')); // 缺 dataType
  assert.ok(paths.includes('ports[2].required'));
  assert.ok(paths.includes('tools[1]')); // 工具重复
  assert.ok(paths.includes('tools[2]'));
  assert.ok(paths.includes('render.kind'));
  assert.ok(paths.includes('render.width'));

  assert.throws(
    () => normalizeNodeDefinition(bad),
    (err) => err.code === 'INVALID_DEFINITION' && err.details.errors.length === result.errors.length,
  );
  // 缺 render 声明直接不过（boot 没法挂渲染器）
  assert.equal(validateNodeDefinition({ type: 'x_node', ports: [] }).ok, false);
  // ports 形状错误
  assert.equal(validateNodeDefinition({ type: 'x_node', ports: { middle: [] }, render: { kind: 'card' } }).ok, false);
  assert.equal(validateNodeDefinition(null).ok, false);
});

test('registry: unknown node type and unknown port errors name the known alternatives', () => {
  const registry = createNodeRegistry([characterCard, shotNode]);
  assert.throws(
    () => getNodeDefinition(registry, 'ghost_node'),
    (err) => err.code === 'UNKNOWN_NODE_TYPE' && err.details.knownTypes.includes('shot'),
  );
  assert.throws(
    () => getPort(registry, 'shot', 'scen_in'),
    (err) => {
      assert.equal(err.code, 'UNKNOWN_PORT');
      assert.equal(err.details.nodeType, 'shot');
      assert.equal(err.details.portId, 'scen_in');
      assert.deepEqual(err.details.knownPorts.input, ['character_in', 'scene_in']);
      assert.deepEqual(err.details.knownPorts.output, ['video_out']);
      assert.match(err.message, /scene_in/);
      return true;
    },
  );
  assert.equal(hasPort(registry, 'shot', 'scene_in'), true);
  assert.equal(hasPort(registry, 'shot', 'scen_in'), false);
  assert.equal(hasPort(registry, 'ghost_node', 'scene_in'), false);
  assert.deepEqual(listPorts(registry, 'shot', 'input').map((p) => p.id), ['character_in', 'scene_in']);
  assert.equal(getPort(registry, 'shot', 'scene_in').required, true);
});

test('registry: connection validation catches unknown port, direction and type mismatch', () => {
  const registry = createNodeRegistry([characterCard, shotNode]);

  const ok = validateConnection(registry, {
    sourceType: 'character_card', sourcePort: 'image_out',
    targetType: 'shot', targetPort: 'character_in',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.connection.dataType, 'image');
  // 画布边写法同样接受
  assert.equal(validateConnection(registry, {
    source: { type: 'character_card', port: 'image_out' },
    target: { type: 'shot', port: 'scene_in' },
  }).ok, true);
  assert.deepEqual(
    assertConnection(registry, {
      sourceType: 'character_card', sourcePort: 'image_out',
      targetType: 'shot', targetPort: 'scene_in',
    }).targetPort,
    'scene_in',
  );

  const unknownPort = validateConnection(registry, {
    sourceType: 'character_card', sourcePort: 'image_ou',
    targetType: 'shot', targetPort: 'scene_in',
  });
  assert.equal(unknownPort.ok, false);
  assert.equal(unknownPort.errors[0].code, 'UNKNOWN_PORT');
  assert.deepEqual(unknownPort.errors[0].knownPorts.output, ['image_out']);
  assert.throws(
    () => assertConnection(registry, {
      sourceType: 'character_card', sourcePort: 'image_ou',
      targetType: 'shot', targetPort: 'scene_in',
    }),
    (err) => err.code === 'UNKNOWN_PORT',
  );

  const reversed = validateConnection(registry, {
    sourceType: 'shot', sourcePort: 'scene_in',
    targetType: 'character_card', targetPort: 'image_out',
  });
  assert.equal(reversed.ok, false);
  assert.deepEqual(reversed.errors.map((e) => e.code), ['PORT_DIRECTION_MISMATCH', 'PORT_DIRECTION_MISMATCH']);

  const typeMismatch = validateConnection(registry, {
    sourceType: 'shot', sourcePort: 'video_out',
    targetType: 'character_card', targetPort: 'prompt_in',
  });
  assert.equal(typeMismatch.ok, false);
  assert.equal(typeMismatch.errors[0].code, 'PORT_TYPE_MISMATCH');
  assert.equal(typeMismatch.errors[0].sourceDataType, 'video');
  assert.equal(typeMismatch.errors[0].targetDataType, 'text');

  const unknownNode = validateConnection(registry, {
    sourceType: 'ghost', sourcePort: 'x', targetType: 'shot', targetPort: 'scene_in',
  });
  assert.equal(unknownNode.errors[0].code, 'UNKNOWN_NODE_TYPE');
});

test('registry: any-typed ports connect to anything; validateRegistry catches tampering', () => {
  const registry = createNodeRegistry([
    shotNode,
    {
      type: 'passthrough',
      ports: [
        { id: 'in', direction: 'input', dataType: 'any' },
        { id: 'out', direction: 'output', dataType: 'any' },
      ],
      render: { kind: 'utility' },
    },
  ]);
  assert.equal(validateConnection(registry, {
    sourceType: 'shot', sourcePort: 'video_out', targetType: 'passthrough', targetPort: 'in',
  }).ok, true);
  assert.equal(validateRegistry(registry).ok, true);

  const tampered = {
    schemaVersion: NODE_REGISTRY_SCHEMA_VERSION,
    order: ['shot', 'shot', 'ghost'],
    definitions: { shot: getNodeDefinition(registry, 'shot'), extra: getNodeDefinition(registry, 'passthrough') },
  };
  const check = validateRegistry(tampered);
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => e.code === 'DUPLICATE_NODE_TYPE'));
  assert.ok(check.errors.some((e) => e.code === 'UNKNOWN_NODE_TYPE'));
});

/* ============================================================================
 * P1 第四组之二: independentReview.js
 * ========================================================================== */

const blockerIssue = {
  severity: 'blocker',
  message: '主角服装与角色卡不一致',
  evidence: { shotNo: 'S03', field: 'costume', quote: '陈九安穿着现代冲锋衣站在旧物铺门口' },
  suggestion: '换回粗布长衫',
};
const majorIssue = {
  severity: 'major',
  message: '对白密度超标，8 秒塞了 41 字',
  shotNo: 5,
  field: 'dialogue',
  quote: '你听我说这件事从头到尾都不是你想的那样我当年也是迫不得已才离开这里的',
};
const minorIssue = {
  severity: 'minor',
  message: '场景光影方向与上一镜略有跳变',
  evidence: { shotNo: 'S06', field: 'lighting', quote: '夕阳从左侧打进窗棂' },
};

function reviewInput(overrides = {}) {
  return {
    id: 'rev-ep001-1',
    subject: { kind: 'episode', id: 'ep001', title: '聚宝仙盆第一集' },
    authorId: 'builder-agent',
    reviewerId: 'reviewer-agent',
    issues: [],
    ...overrides,
  };
}

test('review: four verdicts derive from issue severity floor', () => {
  assert.deepEqual([...REVIEW_VERDICTS], ['pass', 'pass_with_notes', 'rework', 'reject']);
  assert.equal(deriveVerdict([]), 'pass');
  assert.equal(deriveVerdict([minorIssue]), 'pass_with_notes');
  assert.equal(deriveVerdict([minorIssue, majorIssue]), 'rework');
  assert.equal(deriveVerdict([majorIssue, blockerIssue]), 'reject');

  const clean = createReview(reviewInput());
  assert.equal(clean.schemaVersion, INDEPENDENT_REVIEW_SCHEMA_VERSION);
  assert.equal(clean.verdict, 'pass');
  assert.equal(clean.status, 'awaiting_user_approval');
  assert.equal(clean.approval, null);
  assert.equal(isApprovable(clean), true);
  assert.equal(Object.isFrozen(clean), true);

  assert.equal(createReview(reviewInput({ issues: [minorIssue] })).verdict, 'pass_with_notes');
  const rework = createReview(reviewInput({ issues: [majorIssue] }));
  assert.equal(rework.verdict, 'rework');
  assert.equal(rework.status, 'changes_requested');
  assert.equal(isApprovable(rework), false);
  const rejected = createReview(reviewInput({ issues: [blockerIssue] }));
  assert.equal(rejected.verdict, 'reject');
  assert.equal(rejected.status, 'rejected');
});

test('review: declared verdict may be stricter but never more lenient than the floor', () => {
  // 更严可以
  assert.equal(createReview(reviewInput({ issues: [minorIssue], verdict: 'rework' })).verdict, 'rework');
  // 带 blocker 报 pass 不行
  assert.throws(
    () => createReview(reviewInput({ issues: [blockerIssue], verdict: 'pass' })),
    (err) => {
      assert.ok(err instanceof IndependentReviewError);
      assert.equal(err.code, 'VERDICT_TOO_LENIENT');
      assert.equal(err.details.errors[0].derivedVerdict, 'reject');
      return true;
    },
  );
  assert.throws(() => createReview(reviewInput({ verdict: 'ok-ish' })), (err) => err.code === 'INVALID_REVIEW');
});

test('review: every issue must carry evidence shotNo/field/quote', () => {
  const noQuote = validateIssue({ severity: 'major', message: '不行', evidence: { shotNo: 1, field: 'prompt' } });
  assert.equal(noQuote.ok, false);
  assert.equal(noQuote.errors[0].code, 'MISSING_EVIDENCE');
  assert.match(noQuote.errors[0].path, /quote/);

  const bare = validateIssue({ severity: 'minor', message: '感觉不对' });
  assert.deepEqual(bare.errors.map((e) => e.code), ['MISSING_EVIDENCE', 'MISSING_EVIDENCE', 'MISSING_EVIDENCE']);

  assert.throws(
    () => createReview(reviewInput({ issues: [{ severity: 'major', message: 'x', shotNo: 2, field: 'f' }] })),
    (err) => err.code === 'MISSING_EVIDENCE',
  );
  // 平铺与嵌套证据写法都规范化成嵌套，镜号数字保留
  const normalized = createReview(reviewInput({ issues: [majorIssue] }));
  assert.deepEqual(normalized.issues[0].evidence, { shotNo: 5, field: 'dialogue', quote: majorIssue.quote });
  assert.equal(normalized.issues[0].id, 'issue-1');
  // 问题 id 重复拦截
  assert.throws(
    () => createReview(reviewInput({ issues: [{ ...minorIssue, id: 'a' }, { ...minorIssue, id: 'a' }] })),
    (err) => err.code === 'INVALID_ISSUE',
  );
});

test('review: reviewer cannot review own work, even with case/space disguise', () => {
  assert.throws(
    () => createReview(reviewInput({ authorId: 'muse-1', reviewerId: 'muse-1' })),
    (err) => err.code === 'SELF_REVIEW_BLOCKED',
  );
  assert.throws(
    () => createReview(reviewInput({ authorId: 'muse-1', reviewerId: '  Muse-1 ' })),
    (err) => err.code === 'SELF_REVIEW_BLOCKED',
  );
  const check = validateReview(reviewInput({ authorId: 'a', reviewerId: 'a' }));
  assert.equal(check.ok, false);
  assert.equal(check.review, null);
});

test('review: approval is user-only and reviewer cannot self-approve', () => {
  const review = createReview(reviewInput({ issues: [minorIssue] }));

  // 审查者批准自己的结论
  assert.throws(
    () => approveReview(review, { id: 'reviewer-agent', role: 'reviewer' }),
    (err) => err.code === 'SELF_APPROVAL_BLOCKED',
  );
  // 审查者冒充 user 角色自批，同样拦截
  assert.throws(
    () => approveReview(review, { id: ' Reviewer-Agent ', role: 'user' }),
    (err) => err.code === 'SELF_APPROVAL_BLOCKED',
  );
  // 作者/agent 无批准权
  assert.throws(
    () => approveReview(review, { id: 'builder-agent', role: 'agent' }),
    (err) => err.code === 'APPROVAL_USER_ONLY',
  );
  assert.throws(
    () => approveReview(review, { id: 'someone' }),
    (err) => err.code === 'APPROVAL_USER_ONLY',
  );

  const approved = approveReview(review, { id: 'ma', role: 'user' }, { note: '备注可接受', at: '2026-12-27T14:50:00+08:00' });
  assert.equal(approved.status, 'approved');
  assert.deepEqual(approved.approval, {
    approvedBy: 'ma', role: 'user', note: '备注可接受', at: '2026-12-27T14:50:00+08:00',
  });
  assert.equal(isApprovable(approved), false);
  // 原单不变、不可重复批准、批准后锁定
  assert.equal(review.status, 'awaiting_user_approval');
  assert.throws(() => approveReview(approved, { id: 'ma', role: 'user' }), (err) => err.code === 'REVIEW_LOCKED');
  assert.throws(() => addIssue(approved, minorIssue), (err) => err.code === 'REVIEW_LOCKED');
});

test('review: rework/reject sheets cannot be approved; user may reject a passing sheet', () => {
  const rework = createReview(reviewInput({ issues: [majorIssue] }));
  assert.throws(
    () => approveReview(rework, { id: 'ma', role: 'user' }),
    (err) => err.code === 'REVIEW_NOT_APPROVABLE' && err.details.verdict === 'rework',
  );
  const rejected = createReview(reviewInput({ issues: [blockerIssue] }));
  assert.throws(
    () => approveReview(rejected, { id: 'ma', role: 'user' }),
    (err) => err.code === 'REVIEW_NOT_APPROVABLE',
  );

  const passing = createReview(reviewInput());
  const userRejected = rejectReviewByUser(passing, { id: 'ma', role: 'user' }, { note: '方向不对' });
  assert.equal(userRejected.status, 'user_rejected');
  assert.equal(userRejected.approval.decision, 'reject');
  assert.throws(
    () => rejectReviewByUser(passing, { id: 'reviewer-agent', role: 'user' }),
    (err) => err.code === 'SELF_APPROVAL_BLOCKED',
  );
});

test('review: addIssue recomputes verdict floor and keeps stricter declared verdict', () => {
  const clean = createReview(reviewInput());
  const withMinor = addIssue(clean, minorIssue);
  assert.equal(withMinor.verdict, 'pass_with_notes');
  assert.equal(withMinor.issues.length, 1);
  assert.equal(clean.issues.length, 0); // 原单不变

  const withBlocker = addIssue(withMinor, blockerIssue);
  assert.equal(withBlocker.verdict, 'reject');
  assert.equal(withBlocker.status, 'rejected');

  const strict = createReview(reviewInput({ verdict: 'rework', summary: '整体节奏要重排' }));
  assert.equal(addIssue(strict, minorIssue).verdict, 'rework'); // 更严的声明不被冲掉

  assert.throws(() => addIssue(clean, { severity: 'minor', message: '没证据' }),
    (err) => err.code === 'MISSING_EVIDENCE');
});

test('review: summary counts and issue sheet text carry evidence verbatim', () => {
  const review = createReview(reviewInput({
    issues: [blockerIssue, majorIssue, minorIssue],
    summary: '服装与对白两处硬伤',
  }));
  const summary = summarizeReview(review);
  assert.equal(summary.totalIssues, 3);
  assert.deepEqual(summary.bySeverity, { info: 0, minor: 1, major: 1, blocker: 1 });
  assert.deepEqual(summary.byShot, { S03: 1, 5: 1, S06: 1 });
  assert.equal(summary.approvable, false);

  const sheet = formatIssueSheet(review);
  assert.match(sheet, /结论: reject/);
  assert.match(sheet, /镜号 S03｜字段 costume｜原文「陈九安穿着现代冲锋衣站在旧物铺门口」/);
  assert.match(sheet, /建议: 换回粗布长衫/);
  assert.match(sheet, /作者: builder-agent｜审查者: reviewer-agent/);

  const passingSheet = formatIssueSheet(createReview(reviewInput({ issues: [minorIssue] })));
  assert.match(passingSheet, /待用户批准（审查者无批准权）/);
  const approvedSheet = formatIssueSheet(
    approveReview(createReview(reviewInput()), { id: 'ma', role: 'user' }, { at: '2026-12-27' }),
  );
  assert.match(approvedSheet, /用户裁决: 批准 by ma @ 2026-12-27/);
  assert.match(approvedSheet, /（无问题）/);
});
