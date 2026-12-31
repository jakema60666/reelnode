import test from 'node:test';import assert from 'node:assert';
import {createOrder,planImages,acceptResult,finishOrder} from '../src/core/orderPipeline.js';
test('order pipeline gates',()=>{
 assert.equal(createOrder({segments:[{id:'SEG5',shots:[]}]}).ok,false);
 const r=createOrder({id:'ep1',segments:[{id:'SEG1',firstFrame:'a.png',shots:[{dialogue:'x',dialogueVerbatim:'逐字'}]}]});
 assert.equal(r.ok,true);acceptResult(r.order,'SEG1','seg1.mp4');assert.equal(r.order.status,'qc');
 assert.equal(finishOrder(r.order,{}).ok,false);
 assert.equal(finishOrder(r.order,{transcriptChecked:true,framesChecked:true,continuityChecked:true}).ok,true);
 assert.equal(planImages({images:[{id:'i1'}]},[{remaining:0}]).ok,false);
});
