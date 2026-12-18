// node tools/replay-segmentation.mjs <v27-cache> <output-dir>
// RGB files are the unpacked canvas bytes (see the v27 archive README).
import {readFileSync,readdirSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {geometryFromSegmentation} from '../public/floorplan-geometry.js';
import {imageGrayFromImageData} from '../public/opening-location.js';
import {filterWindows} from '../public/wall-onnx.js';

const [source,target]=process.argv.slice(2);
if(!target||resolve(source)===resolve(target))throw Error('Expected separate cache and output directories');
const load=name=>readFileSync(join(source,name));
const {hashes}=JSON.parse(load('meta.json'));
for(const name of ['unet-int8.onnx','door-arc.onnx','yolo-doors-int8.onnx','domira-wall-calibration.json']){
 const file=readFileSync(new URL('../public/models/'+name,import.meta.url));
 assert.equal(createHash('sha256').update(file).digest('hex'),hashes[name],name);
}
mkdirSync(target,{recursive:true});
const rows=[];
for(const file of readdirSync(source).filter(f=>f.endsWith('.bin'))){
 const id=file.slice(0,-4),{W:width,H:height,boxes,scores,runs}=JSON.parse(load(id+'.json'));
 const rgb=load(id+'.rgb'),data=new Uint8Array(width*height*4);
 assert.equal(rgb.length,width*height*3);
 for(let p=0;p<width*height;p++)data.set(rgb.subarray(3*p,3*p+3),4*p);
 const imageGray=imageGrayFromImageData({data,width,height}),map=new Map(scores);
 const arcClassifier=b=>map.get([b.x,b.y,b.w,b.h].join(','))??NaN;
 for(const [group,baseline] of Object.entries(runs)){
  const raw={F:'BT',E:'D'}[group],mask=new Uint8Array(load(id+'-'+(raw||group)+'.mask'));
  assert.equal(mask.length,width*height);
  const windowEvidence=raw&&mask.slice();
  if(raw){
   filterWindows(mask,width,height);
   assert.ok(load(id+'-'+group+'.mask').equals(mask),'Mask drift: '+id+' '+group);
  }
  const stages=group==='F'?['withoutBridges','withoutBoxFilter','full']:['full'];
  for(const stage of stages){
   const g=geometryFromSegmentation({mask,width,height,windowEvidence},boxes,{
    imageGray,arcClassifier,repairGaps:stage!=='withoutBridges',filterFloorBoxes:stage!=='withoutBoxFilter'
   });
   const {repairs,rejectedFloorBoxes}=g.selection;
   const row={id,group,stage,oldDoors:baseline.doors.length,oldRooms:baseline.rooms.length,oldWindows:baseline.windows.length,
    doors:g.doors.length,rooms:g.polygons.length,windows:g.windows.length,bridgeRuns:repairs.length,rejectedBoxes:rejectedFloorBoxes.length,
    oblique:g.windows.filter(w=>w.wallSupport.oblique).length,bays:g.windows.filter(w=>w.wallSupport.bay).length,
    balconies:g.windows.filter(w=>w.wallSupport.balcony).length};
   rows.push(row);
   writeFileSync(join(target,id+'-'+group+'-'+stage+'.json'),JSON.stringify(g));
  }
 }
}
assert.ok(rows.length);
writeFileSync(join(target,'regression.csv'),[Object.keys(rows[0]),...rows.map(Object.values)].map(row=>row.join(',')).join('\n')+'\n');
console.table(rows.filter(row=>row.group==='F'));
