import * as THREE from './vendor/three.module.js';
import clipping from './vendor/polygon-clipping.js';
import {openingsOnBlock} from './wall-openings.js';
import {stairLayout} from './plan-stairs.js';
import {windowPanels} from './bay-window.js';

const closed=ring=>ring.length&&ring[0][0]===ring.at(-1)[0]&&ring[0][1]===ring.at(-1)[1]?ring:[...ring,ring[0]];
const rectangle=b=>[[[b.x0,b.y0],[b.x1,b.y0],[b.x1,b.y1],[b.x0,b.y1],[b.x0,b.y0]]];
// Quantise before boolean operations, especially where sloped returns and
// the front pane meet. Keep the mesh and the scan accurate to a millimetre.
const metricRing=ring=>closed(ring.map(p=>p.map(n=>Math.round(n*1000)/1000)));
// Leave a small clearance through the wall, never along the span. Only
// the cutter grows. The lintel and sill keep the measured footprint.
function throughStrip(ring){
 const [a,,,d]=ring;
 const length=Math.hypot(a[0]-d[0],a[1]-d[1]);
 if(!length)return {};
 const cut=ring.map(([x,y],i)=>{
  const k=(i<2?.02:-.02)/length;
  return [x+k*(a[0]-d[0]),y+k*(a[1]-d[1])];
 });
 return {cutPolygon:[metricRing(cut)]};
}
function doorCut(o,b){
 const x=o.horizontal?0:.02,y=o.horizontal?.02:0;
 return rectangle({x0:Math.min(b.x0,o.x-o.w/2)-x,x1:Math.max(b.x1,o.x+o.w/2)+x,
  y0:Math.min(b.y0,o.z-o.d/2)-y,y1:Math.max(b.y1,o.z+o.d/2)+y});
}
export function contourWallLayers(home){
 const source=(home.walls?.contours||[]).map(s=>[closed(s.outer),...(s.holes||[]).map(closed)]);
 if(!source.length)return [];
 const openingsForStairs=[];
 // Clear the two internal divider strips only. Keep the perimeter of the stairwell.
 for(const stair of home.stairs||[]){
  if(stair.disabled)continue;
  for(const p of stairLayout(home,stair)?.cuts||[])openingsForStairs.push(rectangle({
   x0:p.x-p.w/2,x1:p.x+p.w/2,y0:p.z-p.d/2,y1:p.z+p.d/2
  }));
 }
 const height=home.height,blocks=home.walls?.blocks||[],openings=[],baySeats=[];
 for(const [kind,list] of [['door',home.doors||[]],['window',home.windows||[]]])for(const o of list){
  if(o.bay?.seat||o.curve){
   const top=Math.min(2.1,height-.15),bottom=Math.min(.85,top-.2);
   if(o.bay?.seat)baySeats.push({polygon:[metricRing(o.bay.seat)],top:bottom});
   for(const panel of windowPanels(o))openings.push({kind,bottom,top,polygon:[metricRing(panel.oblique)],...throughStrip(panel.oblique)});
   continue;
  }
  if(o.oblique){
   const top=Math.min(2.1,height-.15);
   openings.push({kind,bottom:kind==='door'?0:Math.min(.85,top-.2),top,polygon:[metricRing(o.oblique)],...throughStrip(o.oblique)});
   continue;
  }
  if(kind==='window'&&o.wallFootprint){
   const top=Math.min(2.1,height-.15);
   if(o.bay?.seatFootprint)baySeats.push({polygon:rectangle(o.bay.seatFootprint),top:Math.min(.85,top-.2)});
   for(const panel of windowPanels(o)){
   const f=panel.wallFootprint;
   if([f.x0,f.x1,f.y0,f.y1].every(Number.isFinite)&&f.x1>f.x0&&f.y1>f.y0){
    const body=panel.horizontal?{...f,x0:panel.x-panel.w/2,x1:panel.x+panel.w/2}:{...f,y0:panel.z-panel.d/2,y1:panel.z+panel.d/2};
    const normalPad=Math.max(.02,(panel.horizontal?f.y1-f.y0:f.x1-f.x0)/2+.02);
    const cut=panel.horizontal?{x0:body.x0-.02,x1:body.x1+.02,y0:body.y0-normalPad,y1:body.y1+normalPad}:{x0:body.x0-normalPad,x1:body.x1+normalPad,y0:body.y0-.02,y1:body.y1+.02};
    // 墙端恢复的厚度可能只覆盖墙带的一部分；洞必须贯穿实际墙厚，而扩大的切除范围不能用来补窗台和过梁。
    openings.push({kind,bottom:Math.min(.85,top-.2),top,polygon:rectangle(body),cutPolygon:rectangle(cut)});
   }
   }
   continue;
  }
  const supports=blocks.flatMap(block=>{
   const match=openingsOnBlock(block,kind==='door'?[o]:[],kind==='window'?[o]:[],height)[0];
   return match?[{block,match,overlap:match.to-match.from}]:[];
  }).sort((a,b)=>b.overlap-a.overlap);
  if(!supports.length||kind==='door'&&supports[0].overlap<.25*(o.horizontal?o.w:o.d)){
   // A door can replace the entire wall band in the segmentation. The
   // contour then stops at each jamb and there is no overlapping block.
   if(kind==='door'&&Math.max(o.w,o.d)>=2*Math.min(o.w,o.d)){
    const body={x0:o.x-o.w/2,x1:o.x+o.w/2,y0:o.z-o.d/2,y1:o.z+o.d/2};
    openings.push({kind,bottom:0,top:Math.min(2.1,height-.15),polygon:rectangle(body),cutPolygon:doorCut(o,body)});
   }
   continue;
  }
  const {block,match}=supports[0],b=o.horizontal?{x0:o.x-o.w/2,x1:o.x+o.w/2,y0:block.y0,y1:block.y1}:{x0:block.x0,x1:block.x1,y0:o.z-o.d/2,y1:o.z+o.d/2};
  openings.push({...match,polygon:rectangle(b),cutPolygon:kind==='door'?doorCut(o,b):undefined});
 }
 // 门窗原本可把 wall 类切成两块；补回洞口的平面范围后再按高度切除，过梁才会连续。

 const heights=[...new Set([0,height,...(openingsForStairs.length?[.1]:[]),...openings.flatMap(o=>[o.bottom,o.top])])].sort((a,b)=>a-b),layers=[];
 for(let i=1;i<heights.length;i++){
  const bottom=heights[i-1],top=heights[i];if(top-bottom<1e-6)continue;
  const mid=(bottom+top)/2,cuts=openings.filter(o=>mid>o.bottom&&mid<o.top).map(o=>o.cutPolygon||o.polygon);
  const filled=openings.filter(o=>mid<=o.bottom||mid>=o.top).map(o=>o.polygon);
  const envelope=filled.length?clipping.union(source,...filled):source;
  // Keep the low structural base beneath the flights. It is not walkable floor.
  if(mid>.1)cuts.push(...openingsForStairs);
  let polygons=cuts.length?clipping.difference(envelope,...cuts):envelope;
  const seats=baySeats.filter(seat=>mid<seat.top).map(seat=>seat.polygon);
  if(seats.length)polygons=clipping.union(polygons,...seats);
  // 2026-11-22：每层顶部多伸 0.002m。分层切门窗是几何上必须的（要留窗下墙和过梁），
 // 但相邻层顶/底面严丝合缝时会有 z-fighting，看起来像一条缝。多伸一点让它们重叠。
 if(polygons.length)layers.push({bottom,top:Math.min(height,top+0.002),polygons});
 }
 return layers;
}

function obliqueGlass([a,b,c,d]){
 const mid=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2];
 const [x,z]=mid(a,d),[x1,z1]=mid(b,c);
 const scale=.035/Math.hypot(x1-x,z1-z),dx=(z1-z)*scale,dz=(x-x1)*scale;
 return [metricRing([[x+dx,z+dz],[x1+dx,z1+dz],[x1-dx,z1-dz],[x-dx,z-dz]])];
}
export function buildBayGlassGeometry(window,height){
 const strips=windowPanels(window).map(p=>p.oblique?obliqueGlass(p.oblique):rectangle(p.horizontal?{x0:p.x-p.w/2,x1:p.x+p.w/2,y0:p.z-.035,y1:p.z+.035}:{x0:p.x-.035,x1:p.x+.035,y0:p.z-p.d/2,y1:p.z+p.d/2}));
 const polygons=clipping.union(...strips),shapes=polygons.map(([outer,...holes])=>{
  const shape=new THREE.Shape(outer.map(([x,z])=>new THREE.Vector2(x,-z)));
  for(const h of holes)shape.holes.push(new THREE.Path(h.map(([x,z])=>new THREE.Vector2(x,-z))));return shape;
 });
 // 三面玻璃合成一个窗 mesh；项目保存和统计仍对应一个真实飘窗，不能把一个窗虚增成三扇。
 const geometry=new THREE.ExtrudeGeometry(shapes,{depth:height,bevelEnabled:false,steps:1,curveSegments:1});geometry.rotateX(-Math.PI/2);return geometry;
}

export function buildContourWallMeshes(home,material,overview){
 return contourWallLayers(home).map(layer=>{
  const shapes=layer.polygons.map(([outer,...holes])=>{
   const shape=new THREE.Shape(outer.map(([x,z])=>new THREE.Vector2(x,-z)));
   for(const ring of holes)shape.holes.push(new THREE.Path(ring.map(([x,z])=>new THREE.Vector2(x,-z))));
   return shape;
  });
  // 一层的所有墙岛共用一个几何体，避免轮廓细碎时产生几百个 draw call。
  const geometry=new THREE.ExtrudeGeometry(shapes,{depth:layer.top-layer.bottom,bevelEnabled:false,steps:1,curveSegments:1});
  geometry.rotateX(-Math.PI/2);
  const mesh=new THREE.Mesh(geometry,material);mesh.position.y=layer.bottom;mesh.castShadow=!overview;
  mesh.userData.wall=true;mesh.userData.wallPart='contour';mesh.userData.bottom=layer.bottom;mesh.userData.top=layer.top;
  return mesh;
 });
}
