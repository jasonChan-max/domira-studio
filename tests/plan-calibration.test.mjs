import test from 'node:test';
import assert from 'node:assert/strict';
import {calibratePlan,dimensionSpans} from '../public/plan-calibration.js';
import {measureHome} from '../public/plan-area.js';
import {facadeGlass} from '../public/scan-openings.js';
import {selectHouseContours} from '../public/plan-selection.js';

const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
const frame={x:0,y:0,w:600,h:400};
test('A partial dimension calibrates scale without stretching an L-shaped plan',()=>{
 const spans=[{horizontal:true,start:50,end:550,span:500,mm:10000},
  {horizontal:false,start:0,end:400,span:400,mm:8000},
  {horizontal:true,start:0,end:600,span:600,mm:22000}];
 const plan={frame,polygons:[]};
 const c=calibratePlan(plan,{spans});
 assert.equal(c.width,null);
 assert.equal(c.depth,8);
 assert.equal(c.metersPerPixel,.02);
 assert.equal(calibratePlan(plan,{spans:[spans[0],spans[0]]}),null);
});
test('Dimension lines require actual ticks on both ends',()=>{
 const data=new Uint8Array(200*100).fill(255);
 for(let x=20;x<=175;x++)data[12*200+x]=0;
 const scan=()=>dimensionSpans({data,width:200,height:100});
 assert.equal(scan().length,0);
 for(let y=5;y<=19;y++)for(const x of [20,175])data[y*200+x]=0;
 assert.equal(scan()[0].span,155);
});
test('Room scale needs three consistent labels inside distinct floors',()=>{
 const polygons=[0,100,200].map(x=>({polygon:rect(x,0,100,100),pixels:10000}));
 const words=[50,150,250,450].map(x=>({x,y:50,text:'4.00'}));
 assert.equal(calibratePlan({frame,polygons},{words}).metersPerPixel,.02);
 assert.equal(calibratePlan({frame,polygons},{words:words.slice(1)}),null);
});
test('Wall and floor union counts partitions once and removes them from net area',()=>{
 const home={height:3,walls:{contours:[{outer:rect(2,0,.25,4)}]},
  rooms:[{polygon:rect(0,0,5,4),x:0,z:0}]};
 assert.deepEqual(measureHome(home),{footprint:20,clear:19});
 assert.equal(home.rooms[0].area_sqm,19);
});
test('A floor can connect a detached facade but not a remote dimension chain',()=>{
 const walls=[0,98,135].map(x=>({outer:rect(x,0,5,90)}));
 const rooms=[{bbox:[5,0,60,90],pixels:4950},{bbox:[60,0,98,90],pixels:3420}];
 assert.equal(selectHouseContours(walls,rooms).frame.w,103);
});
test('Parallel rails require a floor and exterior paper on opposite sides',()=>{
 const data=new Uint8Array(100*60).fill(255),mask=new Uint8Array(data.length).fill(4);
 const scan=()=>facadeGlass(mask,{data},100,60,frame);
 for(let x=15;x<85;x++)for(const y of [26,30,34])data[y*100+x]=140;
 assert.equal(scan().length,0);
 mask.fill(0,0,2400);data.fill(155,0,2400);
 assert.equal(scan().length,1);
 assert.equal(scan()[0].w,70);
});
