import test from 'node:test'; import assert from 'node:assert/strict';
import { createOrder } from '../src/core/orderPipeline.js';
const seg=(extra={})=>({id:'SEG1',firstFrame:'a.png',shots:[{id:'s1',dialogue:'你来了。',dialogueVerbatim:'你来了。'}],...extra});
test('coverage missing blocks',()=>{const r=createOrder({scriptSource:{lines:['你来了。','别走。']},segments:[seg()]});assert.equal(r.ok,false);assert.equal(r.code,'SCRIPT_COVERAGE_INCOMPLETE')});
test('coverage pass attaches evidence',()=>{const r=createOrder({scriptSource:{lines:['你来了。']},segments:[seg()]});assert.equal(r.ok,true);assert.equal(r.order.scriptCoverage.approved,false)});
test('seam mismatch blocks',()=>{const a=seg({exitFrame:{characters:['林晚'],handProps:[],lighting:'暖',axis:'左',unfinishedAction:'推门'}});const b={id:'SEG2',firstFrame:'b.png',shots:[],entryFrame:{characters:['顾野'],handProps:[],lighting:'暖',axis:'左',unfinishedAction:'推门'}};const r=createOrder({segments:[a,b]});assert.equal(r.ok,false)});
test('citation fabricated blocks when required',()=>{const r=createOrder({requireReviewCitation:true,sourceText:'林晚推门。',reviewConclusions:[{text:'x',quote:'顾野跳窗。'}],segments:[seg()]});assert.equal(r.ok,false);assert.equal(r.code,'REVIEW_CITATION_INVALID')});
