import test from 'node:test';
import assert from 'node:assert/strict';
import {tracedBay,masonryBay} from '../public/scan-openings.js';
import {stairLayout,detectStairs} from '../public/plan-stairs.js';
import {repairWallGaps} from '../public/structure-repair.js';
import {contourWallLayers} from '../public/wall-mesh.js';
import {pointInRing} from '../public/wall-contours.js';

test('Two-pixel stripes close only at continuous ink, with no opening box',()=>{
 const width=80,height=80,data=new Uint8Array(width*height).fill(240),mask=new Uint8Array(data.length);
 for(let y=24;y<26;y++)for(let x=10;x<70;x++){
  data[y*width+x]=135;
  if(x!==40)mask[y*width+x]=1;
 }
 const run=boxes=>repairWallGaps(mask,width,height,{data,width,height},boxes);
 assert.equal(run().mask[24*width+40],1);
 assert.equal(run([{x:38,y:23,w:6,h:4}]).mask[24*width+40],0);
 data[24*width+40]=240;
 assert.equal(run().mask[25*width+40],0);
});

test('Two glazed returns require both traces and a shallow matching root',()=>{
 const gray={width:160,height:120,data:new Uint8Array(160*120).fill(249)};
 const pane={horizontal:true,w:90,h:8,cx:75,cy:85};
 const root={horizontal:true,w:88,h:9,cx:75,cy:62};
 const run=()=>tracedBay(pane,[root],gray);
 for(let y=62;y<=85;y++)gray.data[y*160+30]=145;
 assert.equal(run(),null);
 for(let y=62;y<=85;y++)gray.data[y*160+120]=145;
 assert.equal(run().bay.panels.length,3);
 root.arc={found:true};assert.equal(run(),null);
 root.arc=null;root.cy=29;assert.equal(run(),null);
});

test('Switchback steps follow room orientation, direction and height',()=>{
 const rooms=[[0,0,2.4,1.2],[0,1.2,2.4,1.2],[1.8,.6,1.2,2.4]].map(([x,z,width,depth],id)=>({x,z,width,depth,id,polygonIndex:id}));
 const stair={rooms:[0,1,2]},home={rooms,doors:[],height:2.8,stairs:[stair]};
 const parts=stairLayout(home,stair).parts;
 assert.equal(parts.at(-1).kind,'landing');
 assert.equal(parts.at(-1).top,1.4);
 assert.equal(Math.max(...parts.map(p=>p.top)),home.height);
 stair.reverse=true;
 assert.ok(stairLayout(home,stair).parts[0].z>parts[0].z);
 assert.deepEqual(detectStairs(home,rooms.map(()=>({bbox:[0,0,80,40]})),{data:new Uint8Array(3200).fill(230),width:80}),[]);
 home.walls={contours:[{outer:[[-1,.54],[1.2,.54],[1.2,.66],[-1,.66]]},{outer:[[-1,-.6],[2,-.6],[2,-.5],[-1,-.5]]}]};
 const blocked=()=>contourWallLayers(home).find(l=>l.bottom<=1&&l.top>=1).polygons.some(([outer])=>pointInRing([0,.6],outer));
 assert.equal(blocked(),false);
 stair.disabled=true;
 assert.equal(blocked(),true);
 for(const r of rooms){[r.x,r.z]=[r.z,r.x];[r.width,r.depth]=[r.depth,r.width];}
 assert.equal(stairLayout(home,stair).parts.at(-1).z,parts.at(-1).x);
 rooms[2].z+=1;assert.equal(stairLayout(home,stair),null);
});

test('A solid-sided bay needs a white inner band and two piers, without a swing door',()=>{
 const width=160,height=120,data=new Uint8Array(width*height).fill(249);
 const pane={horizontal:true,w:90,h:8,cx:75,cy:85,wallSupport:{mullionSamples:17}};
 const door={horizontal:true,cx:75,cy:59,w:90,h:6};
 const run=()=>masonryBay(pane,{width,height,data},[door]);
 for(let y=40;y<85;y++)for(let x=30;x<120;x++)data[y*width+x]=Math.abs(y-59)<3?255:170;
 assert.equal(run(),null);
 for(let y=59;y<85;y++)for(let x=0;x<8;x++){
  data[y*width+29-x]=150;data[y*width+120+x]=150;
 }
 assert.equal(run().bay.sides.length,2);
 door.arc={found:true};
 assert.equal(run(),null);
});
