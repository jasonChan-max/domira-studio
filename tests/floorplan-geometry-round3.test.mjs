import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePlanAnalysis,homeFromAnalysis} from '../public/home-domain.js';
import {snapSharedEdges,estimateRoomAreas,polygonAreaAbs} from '../public/plan-sanity.js';

// 第三輪幾何精度：整圖座標協議、polygon 同步變換、共邊吸附、polygon 面積。
const imageRaw=()=>({coordinateSpace:'image',imageAspect:1.5,summary:'',warnings:[],rooms:[
 {name:'客飯廳',kind:'living',scope:'unit',rect:{x:300,y:200,w:400,h:400},confidence:'medium',openings:[],
  polygon:[[300,200],[700,200],[700,400],[500,400],[500,600],[300,600]],adjacent:[{to:'浴室',edge:'right',wall:true}]},
 {name:'浴室',kind:'bathroom',scope:'unit',rect:{x:512,y:400,w:188,h:200},confidence:'medium',openings:[],
  polygon:[[512,400],[700,400],[700,600],[512,600]],adjacent:[{to:'客飯廳',edge:'left',wall:true}]},
]});

test('image coordinates preserved and polygon transformed with rect',()=>{
 const a=validatePlanAnalysis(imageRaw());
 assert.equal(a.coordinateSpace,'image');
 assert.deepEqual(a.imageFrame,{x:300,y:200,w:400,h:400});
 const living=a.rooms[0];
 assert.deepEqual(living.imageRect,{x:300,y:200,w:400,h:400});
 assert.equal(living.imagePolygon.length,6,'L 形 polygon 保留');
 // 正規化 polygon 應與 rect 同座標系：外接框貼齊 rect（吸附後容差內）
 const xs=living.polygon.map(p=>p[0]),ys=living.polygon.map(p=>p[1]);
 assert.ok(Math.abs(Math.min(...xs)-living.rect.x)<30);
 assert.ok(Math.abs(Math.max(...ys)-(living.rect.y+living.rect.h))<30);
 // L 形面積 < 外接框（不再矩形高估）
 assert.ok(polygonAreaAbs(living.polygon)<living.rect.w*living.rect.h*.85);
});

test('shared edge snapped to one coordinate',()=>{
 const a=validatePlanAnalysis(imageRaw());
 const living=a.rooms[0],bath=a.rooms[1];
 // 客飯廳凹口右緣 x=500 與浴室左緣 512（整圖座標）應吸到同一正規化座標附近
 const notchX=Math.max(...living.polygon.filter(p=>p[1]>living.rect.y+living.rect.h*.75).map(p=>p[0]));
 assert.ok(Math.abs(notchX-bath.rect.x)<=28,'共邊應對齊，notch='+notchX+' bath.x='+bath.rect.x);
 assert.ok(a.geometry.snappedEdges>=1);
});

test('snapSharedEdges caps shift and ignores far edges',()=>{
 const rooms=[
  {name:'A',scope:'unit',rect:{x:0,y:0,w:400,h:500},polygon:[[0,0],[400,0],[400,500],[0,500]]},
  {name:'B',scope:'unit',rect:{x:420,y:0,w:400,h:500},polygon:[[420,0],[820,0],[820,500],[420,500]]},
  {name:'C',scope:'unit',rect:{x:0,y:700,w:200,h:200},polygon:[]},
 ];
 const d=snapSharedEdges(rooms);
 assert.equal(rooms[0].rect.x+rooms[0].rect.w,rooms[1].rect.x,'20 的縫應吸合');
 assert.ok(d.maxShift<=30);
 assert.equal(rooms[2].rect.y,700,'遠邊不動');
});

test('estimateRoomAreas uses polygon area not bounding rect',()=>{
 const rooms=[{name:'客飯廳',kind:'living',scope:'unit',rect:{x:0,y:0,w:500,h:500},
  polygon:[[0,0],[500,0],[500,250],[250,250],[250,500],[0,500]]}];
 const [est]=estimateRoomAreas(rooms,{width:10,depth:10},{w:1000,h:1000});
 // L 形佔外框 75% 的 1/4 → 18.75㎡，矩形口徑會是 25
 assert.ok(Math.abs(est.area_sqm-18.75)<.1,'實際 '+est.area_sqm);
});

test('homeFromAnalysis keeps L polygon and area correction scales it',()=>{
 const raw=imageRaw();raw.rooms[0].area_sqm=20;
 const home=homeFromAnalysis(validatePlanAnalysis(raw),8,6,2.7,false);
 const living=home.rooms.find(r=>r.name==='客飯廳');
 assert.ok(living.polygon.length>=6);
 assert.ok(polygonAreaAbs(living.polygon)<living.width*living.depth);
});

test('legacy frame coordinates still validate (compat)',()=>{
 const a=validatePlanAnalysis({summary:'',warnings:[],rooms:[
  {name:'客廳',kind:'living',rect:{x:0,y:0,w:500,h:1000},confidence:'high',openings:[],polygon:[[0,0],[500,0],[500,1000],[0,1000]]},
  {name:'睡房',kind:'bedroom',rect:{x:500,y:0,w:500,h:1000},confidence:'high',openings:[],polygon:[[500,0],[1000,0],[1000,1000],[500,1000]]}]});
 assert.equal(a.coordinateSpace,'frame');
 assert.equal(a.rooms.length,2);
 assert.equal(a.rooms[0].imageRect,null);
});
