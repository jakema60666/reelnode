import test from 'node:test';import assert from 'node:assert';
import {checkVoiceLock,checkTranscriptNumbers} from '../src/core/dispatchGates.js';
test('voice+numbers',()=>{assert.equal(checkVoiceLock([{name:'宋知夏'}]).ok,false);assert.equal(checkVoiceLock([{name:'宋知夏',ttsVoiceId:'v1'}]).ok,true);assert.equal(checkTranscriptNumbers('自行车160','自行车168块').ok,false);assert.equal(checkTranscriptNumbers('168块','168块').ok,true);});
