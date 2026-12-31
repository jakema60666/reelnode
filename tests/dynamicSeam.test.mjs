import test from 'node:test';import assert from 'node:assert';
import {estimateDialogueSeconds,planSegmentDuration,checkSeamMode} from '../src/core/dispatchGates.js';
test('dynamic',()=>{assert.ok(estimateDialogueSeconds('自行车一百六十八块，是我的钱。')>2);assert.equal(planSegmentDuration({id:'S',shots:[{dialogue:'短'}]}).duration,6);assert.equal(checkSeamMode({seamMode:'first_frame_lock'}).ok,false);assert.equal(checkSeamMode({}).ok,true);});
