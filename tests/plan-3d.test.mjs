import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../public/vendor/three.module.js';
import {roomStructure} from '../public/room-structure.js';
import {buildHomeGeometry} from '../public/home-scene.js';
import {obliqueDoor} from '../public/oblique-window.js';
import {solidThroughOpening} from '../public/scan-openings.js';
import {headerRules,runtimeFile} from '../scripts/plan-runtime.mjs';
import {closeDetectedDoorFloors} from '../public/plan-selection.js';
import {resolveOpeningConflicts} from '../public/opening-conflicts.js';

test('a weaker duplicate at the same physical entry cannot introduce a sill',()=>{
 const d={originalClass:'door',arc:{found:true},cx:70,cy:31,w:36,h:8,horizontal:true,score:.8};
 const w={...d,cy:25,h:14,score:.6,wallSupport:{footprint:{y0:27,y1:31}}};
 const separate={...w,cx:119};
 const supported={windows:[w,separate],rejected:[]};
 assert.deepEqual(resolveOpeningConflicts([d],supported,null,[]),[d]);
 assert.deepEqual(supported.windows,[separate]);
 assert.equal(supported.rejected.length,1);
});

const rect=(l,r,a,b)=>[[l,a],[r,a],[r,b],[l,b]];
const room={id:'left',width:3,depth:3,height:2.7,x:-1.5,z:0,polygon:rect(-1.5,1.5,-1.5,1.5)};
const template={width:6,depth:3,height:2.7,rooms:[room],walls:{contours:[]}};
test('selecting a polygon room retains shared doors and omits distant walls',()=>{
 const home={...template,walls:{contours:[0,3].map(x=>({outer:rect(x-.09,x+.09,-1.5,1.5)}))},
  doors:[0,3].map(x=>({x,z:0,w:.18,d:.9,horizontal:false}))};
 const part=roomStructure(home,room);
 assert.equal(part.doors.length,1);
 assert.equal(part.walls.contours.length,1);
 const group=buildHomeGeometry(part);
 assert.ok(group.children.some(o=>o.userData.wall));
 assert.ok(group.children.some(o=>o.userData.door));
 assert.ok(!group.children.some(o=>o.userData.slab));
 assert.equal(home.walls.contours.length,2);
});
test('rotated strips close only the aperture in room connectivity analysis',()=>{
 const mask=new Uint8Array(80*80);
 for(let x=10;x<70;x++)for(let y=x-4;y<=x+4;y++)mask[y*80+x]=2;
 const b={x:8,y:5,w:65,h:70};
 const oblique=obliqueDoor(mask,80,80,b);
 assert.equal(oblique.length,4);
 const floor=new Uint8Array(mask.length);
 const closed=closeDetectedDoorFloors(floor,80,80,[{...b,wallSupport:{oblique}}]);
 assert.equal(closed[40*80+40],2);
 assert.equal(closed[20*80+60],0);
 assert.equal(floor[40*80+40],0);
});
for(const angle of [0,Math.PI/5,-Math.PI/4])test('wall clearance, sill and lintel at '+angle,()=>{
 const u=Math.cos(angle),v=Math.sin(angle);
 const rotate=ring=>ring.map(([x,y])=>[x*u-y*v,x*v+y*u]);
 const wall=rotate(rect(-2,2,-.109,.109));
 const opening={x:0,z:0,horizontal:true,w:1,d:.2,oblique:rotate(rect(-.5,.5,-.1,.1))};
 const home={...template,walls:{contours:[{outer:wall,holes:[]}]},windows:[opening]};
 if(!angle){delete opening.oblique;home.doors=home.windows;home.windows=[];}
 const group=buildHomeGeometry(home);
 group.updateMatrixWorld(true);
 const walls=group.children.filter(m=>m.userData.wall);
 const hit=(s,y)=>new THREE.Raycaster(new THREE.Vector3(s*u+.15*v,y,s*v-.15*u),new THREE.Vector3(-v,0,u),0,.3).intersectObjects(walls).length>0;
 for(const s of [-.25,0,.25]){
  assert.equal(hit(s,1.4),false);
  assert.equal(hit(s,.4),!!angle);
  assert.ok(hit(s,2.4));
 }
 assert.ok(hit(.53,1.4));
});
test('only reject a dimension chain when the scan and pre-filter wall agree',()=>{
 const box={x:1,y:2,w:18,h:4},gray={data:new Uint8Array(200)},mask=new Uint8Array(200).fill(1);
 assert.ok(solidThroughOpening(box,mask,gray,20,10));
 assert.ok(!solidThroughOpening(box,null,gray,20,10));
 gray.data.fill(255);
 assert.ok(!solidThroughOpening(box,mask,gray,20,10));
});
test('studio isolation and runtime are scoped to packaged resources',()=>{
 assert.match(headerRules,/\/studio\n  Cross-Origin-Opener-Policy: same-origin/);
 assert.match(headerRules,/Cross-Origin-Embedder-Policy: credentialless/);
 assert.ok(runtimeFile('/vendor/ort/ort-wasm-simd-threaded.wasm'));
 assert.equal(runtimeFile('/vendor/ort/../package.json'),null);
});
