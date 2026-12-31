import test from 'node:test';
import assert from 'node:assert/strict';
import { getSegmentCapSec, classifyDurationLayer } from '../src/core/segmentRules.js';
import { validateScriptToStoryboard } from '../src/core/scriptToStoryboardGate.js';
import { validateNovelToScript } from '../src/core/novelToScriptGate.js';
import { evaluateDialogueVerbatim, evaluateDialogueDensity } from '../src/core/dialogueDensity.js';
import { evaluateStageGuards } from '../src/core/chapterPipelineFsm.js';
import { resolvePropLock, validateSceneSheetPrompt, markShotStaleOnActionChange, composeLockedImagePrompt } from '../src/core/imagePromptLock.js';
import { compileH3Ref2VA, compileSeedance, validateVoiceReferences } from '../src/core/protocolPromptCompiler.js';
import { evaluateSensitiveGate, DEMO_SENSITIVE_SAMPLE } from '../src/core/sensitiveRewrite.js';
import { validateSegmentContinuity } from '../src/core/continuityValidator.js';
import { summarizeGateRuns } from '../src/core/gateTelemetry.js';

const scene={sceneId:'S1',sceneNumber:1,intExt:'INT',location:'仓库',timeOfDay:'夜',characters:['林默','陈凯'],sceneGoal:'拿硬盘',conflict:{goal:'拿',obstacle:'拦',turn:'灯亮'},dialogues:[{speaker:'林默',text:'硬盘在哪里？'}],hook:'车灯逼近'};
const shot=(o={})=>({shotId:'SH1',shotNumber:1,sceneId:'S1',sceneNumber:1,shotSize:'中景',camera:'平视固定',action:'林默推门',dialogue:'林默：“硬盘在哪里？”',durationSec:4,...o});

test('duration three-layer caps',()=>{assert.equal(getSegmentCapSec('flow'),8);assert.equal(getSegmentCapSec('h3'),15);assert.equal(classifyDurationLayer(9,'h3').ok,true);assert.equal(classifyDurationLayer(9,'flow').ok,false);});
test('storyboard h3 allows 12s segment, flow blocks',()=>{assert.equal(validateScriptToStoryboard([scene],[shot({durationSec:12})],{targetEngine:'h3'}).blocked,false);assert.equal(validateScriptToStoryboard([scene],[shot({durationSec:12})]).blocked,true);});
test('dialogue capacity blocks overstuffed shot',()=>{const r=validateScriptToStoryboard([scene],[shot({durationSec:2,dialogue:'林默：“'+'硬'.repeat(30)+'”'})]);assert.ok(r.issues.some(i=>i.category==='dialogue_capacity'&&i.severity==='error'));});
test('beats coverage and crowd and episode deviation',()=>{
  const shots=[shot({beats:[1,2],characters:['a','b','c','d']}),shot({shotId:'SH2',shotNumber:2,beats:[4,5]})];
  const r=validateScriptToStoryboard([scene],shots,{targetSeconds:100});
  assert.ok(r.issues.some(i=>i.category==='beats_coverage'));
  assert.ok(r.issues.some(i=>i.category==='crowd'));
  assert.ok(r.issues.some(i=>i.category==='episode_duration'));
});
test('verbatim catches equal-length rewrite',()=>{assert.equal(evaluateDialogueVerbatim([{dialogue:'硬盘在哪里'}],[{dialogue:'钥匙在哪里'}]).blocked,true);
  assert.equal(evaluateDialogueDensity('林默：硬盘在哪里？',[{dialogue:'林默：钥匙在哪里？'}]).status,'warn');});
test('novel gate deep checks',()=>{
  const bad={...scene,dialogues:[{speaker:'陌生人',text:'好'.repeat(60)}],actions:['他说“走”']};
  const r=validateNovelToScript({scenes:[bad],hookBeat:[1,9]},'陌生人：好');
  assert.ok(r.issues.some(i=>i.category==='speaker'));
  assert.ok(r.issues.some(i=>i.category==='line_length'));
  assert.ok(r.issues.some(i=>i.category==='action_prose'));
  assert.ok(r.issues.some(i=>i.field==='hookBeat'));
  const strict=validateNovelToScript({scenes:[scene]},'林默：硬盘在哪里？',{deepGates:true});
  assert.ok(strict.issues.some(i=>i.field==='cliff'));
});
test('fsm explicit skipped and exported core block',()=>{
  const g=evaluateStageGuards('storyboard_ready',{});
  assert.ok(g.skipped.length>=3); assert.equal(g.ok,true);
  const ex=evaluateStageGuards('exported',{requireCoreGates:true});
  assert.equal(ex.ok,false);
  const rights=evaluateStageGuards('exported',{rights:'internal_test_only'});
  assert.equal(rights.ok,false);
});
test('prop lock scene sheet stale',()=>{
  assert.ok(resolvePropLock({name:'破陶盆',material:'黑陶',color:'黑',size:'一尺'}).block.includes('PROP_LOCK'));
  assert.equal(validateSceneSheetPrompt('前景a 中景b 后景c 出入口d 无人物空场景').ok,true);
  assert.equal(validateSceneSheetPrompt('前景a').ok,false);
  assert.equal(markShotStaleOnActionChange({action:'a'},{action:'b'}).stale,true);
  const composed=composeLockedImagePrompt('画面',{props:[{name:'破陶盆',material:'黑陶',color:'黑',size:'一尺'}]});
  assert.ok(composed.image_prompt.includes('PROP_LOCK')); assert.equal(composed.propLocks.length,1);
});
test('protocol compilers no names',()=>{
  const cut={action:'林默推开铁门',dialogue:'林默：硬盘在哪里？',characters:['林默','陈凯']};
  const h3=compileH3Ref2VA(cut); assert.ok(h3.prompt.includes('subject_definitions:')); assert.ok(h3.prompt.includes('<d>[Chinese]'));
  assert.equal(h3.validation.ok,true); assert.ok(h3.prompt.includes('No identical twins'));
  const sd=compileSeedance({...cut,action:'0-3秒林默推门'}); assert.ok(!sd.prompt.includes('0-3')); assert.ok(sd.prompt.includes('保持无字幕'));
  assert.equal(validateVoiceReferences('#林默 说话',['陈凯']).ok,false);
});
test('sensitive gate and continuity blocking and telemetry',()=>{
  assert.equal(evaluateSensitiveGate(DEMO_SENSITIVE_SAMPLE).blocked,true);
  const cont=validateSegmentContinuity([
    {shotId:'A',sceneId:'S1',characterStates:{林默:{positionZone:'门口',screenSide:'left'}}},
    {shotId:'B',sceneId:'S1',characterStates:{林默:{positionZone:'窗边',screenSide:'right'}}},
  ]);
  assert.ok(cont.issues.some(i=>i.category==='blocking'));
  const tel=summarizeGateRuns([{checks:[{id:'x',ok:false},{id:'y',status:'skipped'}]}]);
  assert.equal(tel.mostFailing[0].id,'x');
});
