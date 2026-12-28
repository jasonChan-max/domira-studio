import test from 'node:test';
import assert from 'node:assert/strict';
import {doorsToHome} from '../public/opening-detection.js';
import {resolveOpeningConflicts} from '../public/opening-conflicts.js';
import {compareDrawing} from '../public/plan-area.js';

test('only a paired exterior swing with opposing floor and outside rescues a weak entrance',()=>{
 const floor={total:10,counts:[9,1,0,0,0]},outside={total:10,counts:[0,1,0,0,9]};
 const b={x:30,y:20,w:35,h:4,horizontal:true,score:.26,originalClass:'door',
  classification:'exterior-opening',arc:{found:true,double:true},location:{sideA:outside,sideB:floor}};
 const convert=patch=>doorsToHome([{...b,...patch}],{x:0,y:0,w:200,h:200},10,10);
 const accepted=convert({});
 assert.equal(accepted.doors[0].score,.26);
 assert.equal(accepted.doors[0].double,true);
 assert.equal(accepted.checks[0].evidence,'paired-swing-and-exterior');
 for(const patch of [{score:NaN},{score:0},{arc:{found:true}},{originalClass:'window'},
  {location:{sideA:floor,sideB:floor}},{classification:'interior-door'}])
  assert.equal(convert(patch).doors.length,0);
});

test('reject a stub bounded by glazing and a slider without manufacturing corner glass',()=>{
 const stub={classification:'interior-door',horizontal:false,cx:20,cy:40,w:18,h:30,score:.5};
 const door={horizontal:true,cx:60,cy:25,w:80,h:6,score:.9};
 const glass={horizontal:true,cx:60,cy:55,w:80,h:6,wallSupport:{railSamples:12}};
 const rejected=[],supported={windows:[glass]};
 assert.deepEqual(resolveOpeningConflicts([stub,door],supported,null,rejected),[door]);
 assert.match(rejected[0].reason,/窗帶/);
 assert.deepEqual(supported.windows,[glass]);
 assert.equal(resolveOpeningConflicts([stub],supported,null,[]).length,1);
 assert.equal(resolveOpeningConflicts([{...stub,arc:{found:true}},door],supported,null,[]).length,2);
});

test('a classifier-only exterior mark without floor cannot become a floating door',()=>{
 const side={dominant:4,counts:[0,0,0,0,10]};
 const b={originalClass:'window',location:{sideA:side,sideB:side},arc:{available:true,support:0,modelScore:.85}};
 const rejected=[],supported={windows:[]};
 assert.deepEqual(resolveOpeningConflicts([b],supported,null,rejected),[]);
 assert.match(rejected[0].reason,/室外/);
 assert.equal(supported.windows.length,0);
 assert.equal(resolveOpeningConflicts([{...b,arc:{available:true,support:5}}],supported,null,[]).length,1);
});

test('dimension reference follows an L outline and never rescales the saved model to a label',()=>{
 const gray={width:100,height:100,data:new Uint8Array(10000).fill(255)};
 for(let j=0;j<100;j++)for(let i=0;i<100;i++)
  if(!i||j===99||(!j&&i<=49)||(i===49&&j<50)||(j===50&&i>=49)||(i===99&&j>=50))gray.data[j*100+i]=0;
 const ticks={source:'ticks',width:10,depth:10,evidence:[true,false].map(horizontal=>({horizontal,start:0,end:100,mm:10000}))};
 const home={width:12,depth:12,measurements:{footprint:108,clear:90}};
 const ref=compareDrawing(gray,ticks,home,75);
 assert.equal(ref.outline,75);
 assert.equal(ref.clear,62.5);
 assert.equal(ref.nearOutline,true);
 assert.equal(compareDrawing(gray,ticks,home,62.5).nearOutline,false);
 assert.equal(home.measurements.clear,90);
 assert.equal(compareDrawing(gray,{...ticks,depth:null},home,75),null);
 gray.data[10]=215;
 assert.equal(compareDrawing(gray,ticks,home,75).outline,null);
});

test('a continuous wall behind a weak arc vetoes an exterior dimension mark, a break preserves it',()=>{
 const gray={width:80,height:80,data:new Uint8Array(6400).fill(255)};
 const b={horizontal:true,cx:40,cy:50,w:40,h:10,originalClass:'window',classification:'exterior-opening',
  location:{sideA:{dominant:0}},arc:{found:true,modelScore:.08}};
 gray.data.fill(150,38*80,45*80);
 const rejected=[],supported={windows:[]};
 assert.equal(resolveOpeningConflicts([b],supported,gray,rejected).length,0);
 assert.match(rejected[0].reason,/連續實牆/);
 for(let y=38;y<45;y++)gray.data.fill(255,y*80+36,y*80+44);
 assert.equal(resolveOpeningConflicts([b],supported,gray,[]).length,1);
});
