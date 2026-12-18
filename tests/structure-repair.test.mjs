import test from 'node:test';
import assert from 'node:assert/strict';
import {repairWallGaps,filterFloorBoxes} from '../public/structure-repair.js';
import {obliqueWindow} from '../public/oblique-window.js';
import {assessBayWindowSupport,protectBalcony,clipBayFloorPolygons} from '../public/bay-window.js';
import {selectSupportedWindows} from '../public/plan-selection.js';
import {filterDoorsByMaskClass,openingsToHome} from '../public/opening-detection.js';
import {roomsFromMask} from '../public/room-polygon.js';
import {scaleDetectedGeometry} from '../public/floorplan-geometry.js';
import {buildBayGlassGeometry,contourWallLayers} from '../public/wall-mesh.js';
import {homePlanSVG} from '../public/home-domain.js';

for(const vertical of [false,true])test('evidence-backed interior gap, vertical='+vertical,()=>{
 const width=123,height=107,mask=Buffer.alloc(width*height),data=new Uint8Array(mask.length).fill(235);
 const at=(s,t)=>vertical?s*width+t:t*width+s;
 for(let t=41;t<47;t++)for(let s=0;s<(vertical?height:width);s++){
  mask[at(s,t)]=Number(s<43||s>=56);data[at(s,t)]=130;
 }
 const before=Buffer.from(mask),run=boxes=>repairWallGaps(mask,width,height,{data,width,height},boxes);
 const r=run();
 assert.equal(roomsFromMask(mask,width,height).length,1);
 assert.equal(roomsFromMask(r.mask,width,height).length,2);
 assert.deepEqual(mask,before);
 assert.equal(run([{x:42,y:42,w:9,h:10}]).repairs.length,0);
 for(let t=41;t<47;t++)for(let s=43;s<56;s++)data[at(s,t)]=235;
 assert.equal(run().repairs.length,0);
 assert.equal(repairWallGaps(mask,width,height).repairs.length,0);
});
test('only unsupported floor-sized door proposals are vetoed',()=>{
 const mask=new Uint8Array(240*180),giant={x:20,y:20,w:80,h:50},slider={...giant,h:6};
 const result=filterFloorBoxes([giant,slider],mask,240,180);
 assert.deepEqual(result.doors,[slider]);
 assert.equal(result.rejected.length,1);
 for(let y=20;y<70;y++)for(let x=20;x<100;x++)mask[y*240+x]=Math.abs(x-20-(y-20)*1.6)<9?2:0;
 assert.equal(filterFloorBoxes([giant],mask,240,180).doors.length,1);
});
test('strong detector and arc/leaf evidence protects entrance against a window mask',()=>{
 const box={x:4,y:7,w:10,h:30,originalClass:'door',score:.8,arc:{found:true,support:1,leafSupport:1}};
 const result=filterDoorsByMaskClass([box,{...box,score:.2},{...box,arc:null}],new Uint8Array(1600).fill(3),40,40);
 assert.deepEqual(result.doors,[box]);
});
for(const sign of [-1,1])test('tilted strip requires both caps and opposing sides, slope sign '+sign,()=>{
 const W=160,H=160,mask=new Uint8Array(W*H),box={x:49,y:54,w:62,h:52,cx:80,cy:80};
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){
  const s=.8*(x-80)+sign*.6*(y-80),t=.8*(y-80)-sign*.6*(x-80);
  mask[y*W+x]=Math.abs(t)<5?(Math.abs(s)<32?3:1):t>0?0:4;
 }
 const wallSupport=obliqueWindow(mask,W,H,box);
 assert.ok(wallSupport?.oblique);
 assert.equal(obliqueWindow(mask.map(v=>v===1?0:v),W,H,box),null);
 assert.equal(obliqueWindow(mask.map(v=>v===4?0:v),W,H,box),null);
 const [window]=openingsToHome([{...box,wallSupport}],{x:0,y:0,w:W,h:H},10,10);
 const home={windows:[window],height:3,width:10,depth:10,rooms:[],walls:{contours:[{outer:[[-5,-5],[-4,-5],[-4,-4],[-5,-4]]}]}};
 const before=window.oblique[0][0];
 scaleDetectedGeometry(home,'width',1.2);
 assert.equal(window.oblique[0][0],before*1.2);
 assert.match(homePlanSVG(home),/<polygon data-opening="window"/);
 const layers=contourWallLayers(home);
 assert.ok(layers[0].polygons.length>layers[1].polygons.length);
 const glass=buildBayGlassGeometry(window,1.25);
 assert.ok(glass.attributes.position.array.every(Number.isFinite));glass.dispose();
});
test('deep glazing with access preserves a balcony, shallow ledge remains a bay',()=>{
 const footprint={x0:10,x1:90,y0:68,y1:72},bay={rootLine:30,thickness:4,projection:40,panels:[{footprint,horizontal:true}],floorClip:{x0:10,x1:90,y0:30,y1:72}};
 const door={originalClass:'door',x:30,y:28,w:35,h:4};
 const check=protectBalcony({bay,footprint},[door]);
 assert.ok(check.balcony);assert.equal(check.bay,null);
 assert.ok(protectBalcony({bay},[]).bay);
 assert.ok(protectBalcony({bay:{...bay,projection:9}},[door]).bay);
 const p={polygon:[[15,35],[85,35],[85,68],[15,68]],pixels:2000};
 assert.deepEqual(clipBayFloorPolygons([p],[{wallSupport:check}]).polygons,[p]);
 assert.equal(clipBayFloorPolygons([p],[{wallSupport:{bay}}]).polygons.length,0);
});

test('bay cropping removes new slivers but retains adjacent rooms beyond the seat',()=>{
 const room=(x,y,w,h)=>({polygon:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]],pixels:w*h});
 const large=room(0,0,100,100),seat=room(100,12,20,77),behind=room(125,20,45,60);
 const bay={floorClip:{x0:100,x1:120,y0:14,y1:87}};
 const result=clipBayFloorPolygons([large,seat,behind],[{wallSupport:{bay}}]);
 assert.deepEqual(result.polygons,[large,behind]);
 assert.equal(result.changes.length,1);
 assert.equal(result.changes[0].areaAfter,0);
});

test('only a detector-backed bay can recover a mixed door/glass return from pre-filter evidence',()=>{
 const width=160,height=150,mask=new Uint8Array(width*height).fill(4);
 for(let y=10;y<140;y++)for(let x=10;x<90;x++)mask[y*width+x]=x>=82?1:0;
 for(let y=25;y<125;y++)for(let x=82;x<122;x++){
  mask[y*width+x]=x<90||x>=116||y>=119?3:y<31?2:0;
 }
 const box={x:90,y:25,w:32,h:100,originalClass:'window',score:.8};
 const wall={centerLine:86,thickness:8};
 assert.equal(assessBayWindowSupport(mask,width,height,{...box,score:.1},wall),null);
 const blocks=[{x0:82,x1:89,y0:10,y1:24}],frame={x:10,y:10,w:112,h:130};
 const filtered=mask.map(v=>v===3?0:v);
 const check=windowEvidence=>selectSupportedWindows(filtered,width,height,[box],frame,{blocks,windowEvidence});
 assert.equal(check(null).windows.length,0);
 const result=check(mask);
 assert.equal(result.windows.length,1);
 const bay=result.windows[0].wallSupport.bay;
 assert.equal(bay.panels.length,3);
 assert.deepEqual(bay.floorClip,bay.seatFootprint);
 assert.equal(assessBayWindowSupport(mask.map(v=>v===2?4:v),width,height,box,wall),null);
});
