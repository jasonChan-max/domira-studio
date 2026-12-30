import test from 'node:test';import assert from 'node:assert/strict';
import {validatePlanAnalysis,homeFromAnalysis} from '../public/home-domain.js';
import {AREA_PRIORS,classifyRoomScope,estimateRoomAreas} from '../public/plan-sanity.js';
import {analyzeFloorplanAreas} from '../worker/floorplan.js';

const room=(name,kind,x,y,w,h,extra={})=>({name,kind,rect:{x,y,w,h},confidence:'medium',openings:[],...extra});

test('neighbour/public/plant spaces are other-scope and excluded by default',()=>{
 assert.equal(classifyRoomScope('電錶房','other'),'other');
 assert.equal(classifyRoomScope('水錶櫃','other'),'other');
 assert.equal(classifyRoomScope('公共走道/電梯廳','hall'),'other');
 assert.equal(classifyRoomScope('黃色空間','other'),'other');
 assert.equal(classifyRoomScope('客/飯廳','living'),'unit');
 assert.equal(classifyRoomScope('走廊','hall'),'unit','自家走廊不是公共空間');
 const plan=validatePlanAnalysis({summary:'',warnings:[],rooms:[
  room('客/飯廳','living',0,0,600,600),room('浴室','bathroom',600,0,200,300),
  room('廚房','kitchen',600,300,200,300),room('電錶房','other',800,0,200,200),
  room('客/飯廳','living',800,200,200,400,{scope:'other'}),
 ]});
 assert.equal(plan.rooms.filter(r=>r.scope==='other').length,2);
 assert.ok(plan.warnings.some(w=>/預設不勾選/.test(w)));
 const home=homeFromAnalysis(plan,6,6,2.7,false);
 assert.equal(home.rooms.find(r=>r.name==='電錶房').excluded,true,'other 預設不建入');
 assert.equal(home.rooms.find(r=>r.name==='浴室').excluded,false);
});

test('local dimension chains do not become scale; aspect mismatch downgrades',()=>{
 // 25.png 形狀：對邊鏈吻合但寬 3.10m 推算深度不足 2.4m
 const local=validatePlanAnalysis({rooms:[room('客/飯廳','living',0,0,770,470)],
  scale:{basis:'dimensioned',width:3.1},dimensions:{unit:'mm',top:[250,2700,150],bottom:[2805,150]}});
 assert.deepEqual(local.scale,{width:null,depth:null,basis:'unknown'});
 // 9.png 形狀：6.28×10.55 與外框比例不符（單側鏈本就無佐證）
 const partial=validatePlanAnalysis({rooms:[room('客/飯廳','living',0,0,550,535)],
  scale:{basis:'dimensioned',width:6.275,depth:10.55},
  dimensions:{unit:'mm',top:[250,250,3600,200,1775,200],right:[350,2000,450,4900,250,1125,100,1125,250]}});
 assert.deepEqual(partial.scale,{width:null,depth:null,basis:'unknown'});
 assert.ok(partial.warnings.some(w=>/佐證|局部/.test(w)));
});

test('single printed total per axis is complete outer corroboration',()=>{
 const plan=validatePlanAnalysis({rooms:[room('客廳','living',0,0,750,845)],
  dimensions:{unit:'mm',top:null,bottom:[12931],left:[13313],right:null}});
 assert.deepEqual(plan.scale,{width:12.931,depth:13.313,basis:'dimensioned'});
});

test('wall-separated same-name bedrooms stay two rooms; fragments still merge',()=>{
 const plan=validatePlanAnalysis({summary:'',warnings:[],rooms:[
  room('次臥','bedroom',0,0,300,400,{openings:[{kind:'door',edge:'bottom',offset:.4,width:.2}],adjacent:[{to:'次臥',edge:'right',wall:true}]}),
  room('次臥','bedroom',300,0,300,400,{openings:[{kind:'door',edge:'bottom',offset:.4,width:.2}],adjacent:[{to:'次臥',edge:'left',wall:true}]}),
  room('客廳','living',0,400,600,300),
 ]});
 assert.deepEqual(plan.rooms.map(r=>r.name),['次臥','次臥（2）','客廳']);
 const frag=validatePlanAnalysis({summary:'',warnings:[],rooms:[
  room('客廳','living',0,0,500,400),room('客廳','living',500,0,200,200),
 ]});
 assert.equal(frag.rooms.length,1,'無牆切塊仍合併');
});

test('kitchen prior reflects Hong Kong small kitchens',()=>{
 assert.equal(AREA_PRIORS.kitchen[2],4);
 assert.ok(AREA_PRIORS.kitchen[1]<=8);
 const est=estimateRoomAreas([{name:'廚房',kind:'kitchen',rect:{x:0,y:0,w:200,h:200}}],null,{w:1000,h:1000});
 assert.equal(est[0].area_sqm,4,'無尺度時廚房估算典型值 4㎡，不再是 6');
});

test('area stage skips the model when no printed areas, anchored by OCR total',async()=>{
 let calls=0;const original=globalThis.fetch;
 globalThis.fetch=async()=>{calls++;throw new Error('should not be called');};
 try{
  const result=await analyzeFloorplanAreas({
   image:'data:image/jpeg;base64,'+Buffer.from([255,216,255,0]).toString('base64'),
   printedAreasVisible:false,ocrTotalArea:66.77,frame:{w:800,h:595},
   rooms:[
    {name:'客餐廳',kind:'living',rect:{x:400,y:0,w:400,h:595}},
    {name:'廚房',kind:'kitchen',rect:{x:600,y:400,w:200,h:195}},
   ],
  },{DEEPSEEK_API_KEY:'test'});
  assert.equal(calls,0,'無印刷面積不調模型白等');
  assert.equal(result.totalArea,66.77);
  assert.ok(result.areas.every(a=>a.estimated&&a.anchored),'OCR 總面積錨定估算要標明');
 }finally{globalThis.fetch=original;}
});

test('area stage uses a small printed-numbers-only prompt and reads total area',async()=>{
 let sent=null;const original=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{
  sent=JSON.parse(options.body);
  return Response.json({choices:[{message:{content:JSON.stringify({
   rooms:[{name:'客餐廳',area_sqm:null},{name:'廚房',area_sqm:null}],
   total_area_sqm:82.4,total_area_kind:'net',
   dimensions:{unit:'mm',top:[13355],bottom:[12434],left:[7514],right:[5745]},
  })}}]});
 };
 try{
  const result=await analyzeFloorplanAreas({
   image:'data:image/jpeg;base64,'+Buffer.from([255,216,255,0]).toString('base64'),
   printedAreasVisible:true,frame:{w:900,h:570},
   rooms:[
    {name:'客餐廳',kind:'living',rect:{x:400,y:0,w:400,h:570}},
    {name:'廚房',kind:'kitchen',rect:{x:700,y:0,w:200,h:300}},
   ],
  },{DEEPSEEK_API_KEY:'test'});
  assert.ok(sent.max_tokens<=1500,'面積段輸出要小');
  assert.match(sent.messages[0].content,/printed numbers/);
  assert.doesNotMatch(sent.messages[0].content,/polygon/,'面積段不再重做多邊形');
  assert.equal(result.totalArea,82.4,'印刷淨面積要被利用');
  assert.ok(result.areas.length===2&&result.areas.every(a=>a.estimated),'逐間無印刷值時用總面積錨定補齊');
 }finally{globalThis.fetch=original;}
});
