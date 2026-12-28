import test from 'node:test';
import assert from 'node:assert/strict';
import {selectSupportedWindows} from '../public/plan-selection.js';
import {measureHome} from '../public/plan-area.js';
import {wallContoursFromMask} from '../public/wall-contours.js';
import {repairWallGaps} from '../public/structure-repair.js';

// Synthetic stepped walls plus a break with continuous ink in the scan.
function strips(){
 let seed=1;
 const width=224,height=245,mask=new Uint8Array(width*height),data=new Uint8Array(mask.length).fill(240);
 const next=()=>{seed=seed*16807%2147483647;return seed};
 for(let y=8;y<height-12;y+=23){
  for(let x=10;x<width-10;){
   const end=x+4+next()%9,offset=next()%6===0?5:0;
   for(;x<end;x++)for(let k=0;k<18;k++)mask[(y+offset+k)*width+x]=1;
  }
 }
 for(let x=50;x<110;x++)for(let y=8;y<20;y++){
  const k=y*width+x;mask[k]=Number(y<16&&(x<75||x>84));if(y<16)data[k]=130;
 }
 const patched=repairWallGaps(mask,width,height,{width,height,data});
 const result=wallContoursFromMask(patched.mask,width,height);
 return [patched.repairs.length,result.diagnostics];
}

test('A repaired contour below 300 vertices can retry the fit without changing its budgets',()=>{
 const [repaired,d]=strips();
 assert.ok(repaired>0);
 assert.ok(d.baselineVertices>120&&d.baselineVertices<300);
 assert.equal(d.fitApplied,true);
 assert.equal(d.attempts[0].accepted,false);
 assert.equal(d.useDespike,true);
 const {before,after}=d.fitFidelity;
 assert.ok(after.precision>=before.precision-.04);
 assert.ok(after.recall>=before.recall-.01);
 assert.ok(d.attempts.at(-1).vertices<d.baselineVertices*.6);
});

test('Recovery distinguishes duplicates, entry arcs, solid walls and unsupported glass',()=>{
 const mask=new Uint8Array(10000).fill(4);
 for(let y=10;y<90;y++)for(let x=10;x<90;x++)mask[y*100+x]=(x<14||x>=86||y<14||y>=86)?1:0;
 const evidence=mask.slice(),frame={x:10,y:10,w:80,h:80};
 for(let y=10;y<14;y++)mask.fill(3,y*100+23,y*100+37);
 const box={x:23,y:10,w:14,h:4,horizontal:true};
 const run=(boxes=[],options={})=>selectSupportedWindows(mask,100,100,boxes,frame,{recoverFromSegmentation:true,...options});
 assert.equal(run().recovered.length,1);
 const cases=[
  [run([box]),'duplicate'],
  [run([],{accessDoors:[{...box,originalClass:'door',arc:{found:true}}]}),'access-door'],
  [run([],{windowEvidence:evidence,imageGray:{data:new Uint8Array(10000).fill(130)}}),'solid-wall']
 ];
 mask.fill(4);
 for(let y=10;y<14;y++)mask.fill(3,y*100+23,y*100+37);
 cases.push([run(),'support']);
 for(const [result,code] of cases){
  assert.equal(result.recovered.length,0);
  assert.equal(result.recovery.length,1);
  assert.equal(result.recovery[0].code,code);
  assert.ok(result.recovery[0].reason);
 }
});

test('Metric area audit is idempotent and overlapping walls are subtracted once',()=>{
 const rect=(x,w)=>[[x,0],[x+w,0],[x+w,4],[x,4]];
 const home={height:2.7,rooms:[{id:'a',polygon:rect(0,5),x:0,z:0}],
  walls:{blocks:[{thickness:.2}],contours:[{outer:rect(2,.25)},{outer:rect(2.1,.25)}]}};
 measureHome(home);
 const first=home.areaAudit;
 assert.equal(first.shoelace,20);
 assert.equal(first.halfWall,18.2);
 assert.equal(first.measureHome,18.6);
 assert.equal(first.balanceError,0);
 measureHome(home);
 assert.deepEqual(home.areaAudit,first);
});

test('A faint triple rail needs matching segmentation and exterior support',()=>{
 const mask=new Uint8Array(10000).fill(4),data=new Uint8Array(10000).fill(255);
 for(let y=12;y<70;y++)for(let x=5;x<95;x++)mask[y*100+x]=y<24?1:0;
 for(let y=12;y<24;y++)for(let x=10;x<91;x++)mask[y*100+x]=3;
 for(const y of [12,18,24])data.fill(222,y*100+10,y*100+91);
 const box={x:20,y:12,cx:50,cy:18,w:60,h:12,horizontal:true,score:.4,originalClass:'window',classification:'exterior-opening'};
 const run=()=>selectSupportedWindows(mask,100,100,[box],{x:5,y:12,w:90,h:58},{blocks:[{x0:5,y0:12,x1:18,y1:23}],imageGray:{width:100,height:100,data}});
 assert.equal(run().windows[0].wallSupport.railSamples,19);
 data.fill(255,1210,1291);
 assert.equal(run().windows.length,0);
});
