import test from 'node:test';import assert from 'node:assert';
import {checkVideoDispatch,checkImageQuota,checkWardrobeLock,checkFinalQc} from '../src/core/dispatchGates.js';
test('dispatch gate blocks missing frame/dialogue',()=>{assert.equal(checkVideoDispatch({segments:[{id:'SEG5',shots:[{id:'s13',dialogue:'x'}]}]}).ok,false);assert.equal(checkVideoDispatch({segments:[{id:'SEG1',firstFrame:'a.png',shots:[{id:'s1',dialogue:'x',dialogueVerbatim:true}]}]}).ok,true);});
test('quota wardrobe final',()=>{assert.equal(checkImageQuota([{remaining:11},{remaining:20}],31).ok,true);assert.equal(checkWardrobeLock([{name:'小凤',wardrobe:'衬衫长裤'}],[{id:'s10',wardrobe:{小凤:'连衣裙'}}]).ok,false);assert.equal(checkFinalQc({}).ok,false);});
