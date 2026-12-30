import test from 'node:test';import assert from 'node:assert/strict';
import {AREA_PRIORS,auditDraftRooms,shrinkOverlappingRects,alignPolygonToRect,polygonIsRectangle,estimateRoomAreas} from '../public/plan-sanity.js';
import {validatePlanAnalysis,homeFromAnalysis} from '../public/home-domain.js';
import {analyzeFloorplanAreas,AREA_STAGE_TIMEOUT_MS} from '../worker/floorplan.js';

// 2026-12-30 東湖實測形狀：矩形平鋪、廚房/衛浴面積高估、窗全漏、polygon 全矩形。
const donghuLike=()=>({summary:'',warnings:[],scale:{width:12.931,depth:13.313,basis:'dimensioned'},rooms:[
 {name:'兒子房',kind:'bedroom',rect:{x:0,y:0,w:368,h:348},polygon:[[105,105],[390,105],[390,375],[105,375]],confidence:'medium',openings:[{kind:'door',edge:'bottom',offset:.72,width:.16}]},
 {name:'主衛',kind:'bathroom',rect:{x:368,y:348,w:161,h:187},confidence:'medium',openings:[{kind:'door',edge:'bottom',offset:.35,width:.25}]},
 {name:'廚房',kind:'kitchen',rect:{x:639,y:535,w:342,h:465},confidence:'low',openings:[{kind:'door',edge:'left',offset:.35,width:.2}]},
 {name:'客餐廳',kind:'living',rect:{x:0,y:735,w:619,h:265},confidence:'medium',openings:[{kind:'door',edge:'top',offset:.65,width:.12}]},
]});

test('area priors flag tiled-rect overestimates and missing windows',()=>{
 const home=homeFromAnalysis(donghuLike(),12.931,13.313,2.7,false);
 const kitchen=home.rooms.find(r=>r.name==='廚房'),bath=home.rooms.find(r=>r.name==='主衛'),bed=home.rooms.find(r=>r.name==='兒子房');
 assert.ok(kitchen.width*kitchen.depth>AREA_PRIORS.kitchen[1],'廚房矩形面積應超先驗上限');
 assert.ok(kitchen.sanity.some(f=>f.code==='area-over-prior'),'廚房要報面積超先驗');
 assert.ok(bath.sanity.some(f=>f.code==='area-over-prior'),'衛浴要報面積超先驗');
 assert.ok(bed.sanity.some(f=>f.code==='no-window'),'睡房無窗要提示補窗');
 assert.ok(home.warnings.some(w=>/超出用途常見上限/.test(w)&&w.includes('廚房')),'全域警告要點名廚房');
 assert.ok(home.warnings.some(w=>/未識別到窗/.test(w)),'全域警告要提示窗漏檢');
});

test('printed area back-corrects small rooms even beyond 25% error',()=>{
 const raw=donghuLike();
 raw.rooms.find(r=>r.name==='廚房').area_sqm=9.62;
 const home=homeFromAnalysis(raw,12.931,13.313,2.7,false);
 const kitchen=home.rooms.find(r=>r.name==='廚房');
 assert.ok(kitchen.width*kitchen.depth<20,'廚房應被印刷面積反校縮小，實際 '+(kitchen.width*kitchen.depth).toFixed(2));
 assert.ok(!kitchen.sanity.some(f=>f.code==='area-over-prior'),'反校後不應再報超先驗');
});

test('overlapping rect intruding into neighbour is auto-shrunk with warning',()=>{
 const rooms=[
  {name:'客廳',kind:'living',rect:{x:0,y:0,w:600,h:600},confidence:'high',openings:[]},
  {name:'廚房',kind:'kitchen',rect:{x:450,y:0,w:400,h:600},confidence:'low',openings:[]},
 ];
 const shrunk=shrinkOverlappingRects(rooms);
 assert.deepEqual(shrunk,['廚房']);
 assert.ok(rooms[1].rect.x>=600-1,'廚房侵入邊應收回到客廳邊界，實際 x='+rooms[1].rect.x);
 const validated=validatePlanAnalysis({summary:'',warnings:[],scale:{width:10,depth:8,basis:'dimensioned'},rooms:[
  {name:'客廳',kind:'living',rect:{x:0,y:0,w:600,h:600},confidence:'high',openings:[]},
  {name:'廚房',kind:'kitchen',rect:{x:450,y:0,w:400,h:600},confidence:'low',openings:[]},
 ]});
 assert.ok(validated.warnings.some(w=>/包入鄰房.*自動收縮/.test(w)),'收縮要留警告');
});

test('polygon in image coords is aligned to normalized rect; rectangle polygon flagged',()=>{
 const room={rect:{x:26,y:0,w:368,h:348},polygon:[[105,105],[390,105],[390,375],[105,375]]};
 assert.equal(alignPolygonToRect(room),true);
 assert.deepEqual(room.polygon[0],[26,0]);
 assert.deepEqual(room.polygon[2],[394,348]);
 assert.equal(polygonIsRectangle(room.polygon),true);
 assert.equal(polygonIsRectangle([[0,0],[100,0],[60,80],[0,80]]),false,'梯形不是矩形');
 const rooms=[{name:'兒子房',kind:'bedroom',width:4.76,depth:4.64,confidence:'high',openings:[{kind:'window',edge:'top',offset:.2,width:.4}],polygon:[[-2.38,-2.32],[2.38,-2.32],[2.38,2.32],[-2.38,2.32]]}];
 auditDraftRooms(rooms);
 assert.ok(rooms[0].sanity.some(f=>f.code==='rect-polygon'),'矩形 polygon 要提示斜牆未跟隨');
});

test('area timeout degradation estimates capped areas and labels them',async()=>{
 assert.equal(AREA_STAGE_TIMEOUT_MS,25000);
 const original=globalThis.fetch;
 globalThis.fetch=(url,options)=>new Promise((resolve,reject)=>{
  options.signal.addEventListener('abort',()=>reject(Object.assign(new Error('timed out'),{name:'TimeoutError'})));
 });
 try{
  const result=await analyzeFloorplanAreas({
   image:'data:image/jpeg;base64,'+Buffer.from([255,216,255,0]).toString('base64'),
   scale:{width:12.931,depth:13.313},frame:{w:745,h:775},
   rooms:[
    {name:'廚房',kind:'kitchen',rect:{x:639,y:535,w:342,h:465}},
    {name:'主衛',kind:'bathroom',rect:{x:368,y:348,w:161,h:187}},
   ],
  },{DEEPSEEK_API_KEY:'test-only',FLOORPLAN_AREA_TIMEOUT_MS:'30'});
  assert.equal(result.degraded,true);
  assert.equal(result.areas.length,2);
  assert.ok(result.areas.every(a=>a.estimated),'降級面積必須標估算');
  assert.ok(result.areas[0].area_sqm<=AREA_PRIORS.kitchen[1],'廚房估算封頂先驗上限');
  assert.ok(result.areas[1].area_sqm<=AREA_PRIORS.bathroom[1],'衛浴估算封頂先驗上限');
  assert.match(result.warnings[0],/估算/);
 }finally{globalThis.fetch=original;}
});

test('estimateRoomAreas uses rect fraction of home scale',()=>{
 const areas=estimateRoomAreas([{name:'客廳',kind:'living',rect:{x:0,y:0,w:500,h:500}}],{width:10,depth:10},{w:1000,h:1000});
 assert.equal(areas[0].area_sqm,25);
 assert.equal(areas[0].estimated,true);
});
