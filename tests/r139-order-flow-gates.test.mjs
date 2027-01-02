import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, finishOrder } from '../src/core/orderPipeline.js';
const seg=(id,o={})=>({id,sceneId:'s',revision:1,firstFrame:'f.png',shots:[{id:id+'a',dialogue:'你好',dialogueVerbatim:'你好'}],blocking:{coordinateSystem:{origin:'o',anchors:[{id:'a',x:0,z:0}],entrances:[]},placements:[{characterId:'c',anchorId:'a'}]},...o});
test('space sync mismatch blocks, consistent attaches evidence',()=>{
 const bad=createOrder({segments:[seg('s1'),seg('s2',{blocking:{coordinateSystem:{origin:'x',anchors:[{id:'a',x:0,z:0}]},placements:[]}})]});
 assert.equal(bad.ok,false); assert.equal(bad.code,'SPACE_SYNC_MISMATCH');
 const good=createOrder({segments:[seg('s1')]});
 assert.equal(good.ok,true); assert.equal(good.order.spaceSync.approved,false);
});
test('quota insufficient blocks, sufficient attaches',()=>{
 const now=Date.now();
 const bad=createOrder({segments:[seg('s1')],quotaPools:[{id:'p',kind:'video',remaining:0,checkedAt:now}]});
 assert.equal(bad.ok,false); assert.equal(bad.code,'QUOTA_AUTO_CHECK_BLOCKED');
 const good=createOrder({segments:[seg('s1')],quotaPools:[{id:'p',kind:'video',remaining:5,checkedAt:now}]});
 assert.equal(good.ok,true); assert.ok(good.order.quotaCheck);
});
test('voice truth false verified blocks',()=>{
 const r=createOrder({segments:[seg('s1')],characters:[{id:'c',name:'c',hasDialogue:true}],referenceAudioMeta:[{characterId:'c',url:'a.wav',verified:true,sha256:'bad',durationSec:2,sampleRate:16000}]});
 assert.equal(r.ok,false); assert.equal(r.code,'REFERENCE_AUDIO_HASH_INVALID');
});
test('vlm judge incomplete blocks finish when required, severe attaches evidence only',()=>{
 const order={mode:'standard',status:'running',tasks:[{type:'video',segmentId:'s1',status:'done',artifact:'a.mp4',dialogue:['你好']}]};
 const bad=finishOrder(structuredClone(order),{transcriptChecked:true,framesChecked:true,continuityChecked:true,requireVlmJudge:true,vlmJudge:{model:'m',verdict:'passed',findings:[{code:'X',severity:'major'}]}},{path:'out.mp4',exists:true,bytes:100,durationSec:8});
 assert.equal(bad.ok,false); assert.equal(bad.code,'VLM_JUDGE_EVIDENCE_INCOMPLETE');
 const good=finishOrder(structuredClone(order),{transcriptChecked:true,framesChecked:true,continuityChecked:true,requireVlmJudge:true,diagnostics:{ok:true},vlmJudge:{model:'m',verdict:'needs_human_review',images:[{path:'a.png'}],findings:[{code:'X',severity:'major',quote:'人物乱入',atSec:3}]}},{path:'out.mp4',exists:true,bytes:100,durationSec:8});
 assert.equal(good.ok,true,JSON.stringify(good)); assert.equal(good.order.vlmJudge.approved,false);
});
