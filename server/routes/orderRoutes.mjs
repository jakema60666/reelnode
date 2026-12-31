import fs from 'node:fs';import path from 'node:path';
import {createOrder,planImages,acceptResult,finishOrder} from '../../src/core/orderPipeline.js';
export async function handleOrderRoutes(ctx){
 const {req,res,url,config,readJsonBody}=ctx;const send=(s,b)=>{ctx.sendJson(res,s,b);return true;};
 const dir=path.join(config.dataDir,'orders');fs.mkdirSync(dir,{recursive:true});
 const file=id=>path.join(dir,`${String(id).replace(/[^\w-]/g,'_')}.json`);
 if(url.pathname==='/api/orders'&&req.method==='POST'){const b=await readJsonBody(req);const r=createOrder(b);if(!r.ok)return send(422,r);fs.writeFileSync(file(r.order.id),JSON.stringify(r.order,null,2));return send(200,r);}
 if(url.pathname==='/api/orders/images'&&req.method==='POST'){const b=await readJsonBody(req);const r=planImages(b,b.pools);return send(r.ok?200:422,r);}
 if(url.pathname==='/api/orders/result'&&req.method==='POST'){const b=await readJsonBody(req);const o=JSON.parse(fs.readFileSync(file(b.orderId),'utf8'));const r=acceptResult(o,b.taskId,b.artifact);if(r.ok)fs.writeFileSync(file(b.orderId),JSON.stringify(o,null,2));return send(r.ok?200:422,r);}
 if(url.pathname==='/api/orders/finish'&&req.method==='POST'){const b=await readJsonBody(req);const o=JSON.parse(fs.readFileSync(file(b.orderId),'utf8'));const r=finishOrder(o,b.qc);if(r.ok)fs.writeFileSync(file(b.orderId),JSON.stringify(o,null,2));return send(r.ok?200:422,r);}
 if(url.pathname==='/api/orders'&&req.method==='GET'){const id=url.searchParams.get('id');try{return send(200,{ok:true,order:JSON.parse(fs.readFileSync(file(id),'utf8'))});}catch{return send(404,{ok:false,error:'order not found'});}}
 return false;
}
