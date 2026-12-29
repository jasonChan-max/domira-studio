import {stairLayout} from './plan-stairs.js';
import {CARE_FLOORING} from './care-flooring.js';
import * as THREE from './vendor/three.module.js';
import {box} from './furniture.js';
import {planWalls,HOME_COLORS} from './home-domain.js';
import {cutWallBlock} from './wall-openings.js';
import {buildContourWallMeshes,buildBayGlassGeometry} from './wall-mesh.js';
export function buildHomeGeometry(home,overview=true){const group=new THREE.Group();
 const shaped=home.rooms.length&&home.rooms.every(r=>r.polygon?.length>=3);
 if(!shaped){const slab=box(group,home.width,.06,home.depth,'#ece9e1',0,-.07,0);slab.userData.slab=true;}
 for(const r of home.rooms){
  const color=CARE_FLOORING[r.flooring]?.color||HOME_COLORS[r.kind]||'#b4baa9';
  if(Array.isArray(r.polygon)&&r.polygon.length>=3){
   // 多邊形房間（梯形陽台、L 形客廳）：用 ShapeGeometry 畫出真實輪廓，而不是外接矩形。
   // polygon 的點是相對房間中心的公尺座標，ShapeGeometry 在 XY 平面，rotateX(-90°) 後對應 XZ。
   const shape=new THREE.Shape(r.polygon.map(pt=>new THREE.Vector2(pt[0],-pt[1])));
   const geo=new THREE.ExtrudeGeometry(shape,{depth:.06,bevelEnabled:false});geo.rotateX(-Math.PI/2);
   const mesh=new THREE.Mesh(geo,new THREE.MeshStandardMaterial({color,roughness:.9,side:THREE.DoubleSide}));
   mesh.position.set(r.x,-.065,r.z);mesh.userData.roomId=r.id;group.add(mesh);
   const pts=r.polygon.map(pt=>new THREE.Vector3(r.x+pt[0],.006,r.z+pt[1]));
   const loop=new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:'#c2d8c6',transparent:true,opacity:.55}));
   group.add(loop);
  }else{
   const floor=box(group,r.width,.08,r.depth,color,r.x,-.045,r.z);floor.userData.roomId=r.id;
   const outline=new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(r.width,.012,r.depth)),new THREE.LineBasicMaterial({color:'#c2d8c6',transparent:true,opacity:.25}));
   outline.position.set(r.x,.006,r.z);group.add(outline);
  }
 }// 2026-11-22：墙改成不透明。原来是 overview 时 opacity .42，而轮廓墙按门窗上下沿分成 3 层（窗下墙 / 窗洞层 / 过梁），半透明下能看见每层的侧壁分界，用户看到的就是「一节一节」。改成不透明后层与层之间看不出来（下面还加了 0.002 的重叠）。代价是 overview 模式下墙会挡住内部，要看家具得转视角。
const wallMaterial=new THREE.MeshStandardMaterial({color:'#d8ddd3',roughness:.82,transparent:false,opacity:1,depthWrite:true,side:THREE.DoubleSide});
 // 門板：2026-11-18 查出來的「3D 沒門」根因——home.doors 一直有資料（分割或 YOLO 給的），
 // 但 planWalls 只從 room.openings 取門，而 roomsFromPolygons 建的房間 openings 是空的，
 // 所以 3D 那段 kind==='door' 的分支從來沒觸發過，home.doors 只被 2D SVG 用過。
 // 門板和洞口共用同一條門帶，包括斜向開口。
 const doorH=Math.min(2.05,(home.height||2.7)-.15);
 for(const d of (home.doors||[])){
  if(!Number.isFinite(d.x)||!Number.isFinite(d.z))continue;
  if(d.leaves?.length&&!d.oblique){
   // Swing door: leaf rests in its drawn open position, arc on the floor
   // shows the swing sector (plan symbol, readable from the top view).
   for(const leaf of d.leaves){
    const [hx,hz]=leaf.hinge,r=leaf.radius_m,rad=leaf.openDeg*Math.PI/180;
    const leafMesh=box(group,r,doorH,.045,'#b98a5a',hx+Math.cos(rad)*r/2,doorH/2,hz+Math.sin(rad)*r/2);
    leafMesh.rotation.y=-rad;leafMesh.castShadow=!overview;leafMesh.userData.door=true;
    let sweep=((leaf.openDeg-leaf.closedDeg)%360+360)%360;if(sweep>180)sweep-=360;
    const pts=[];
    for(let i=0;i<=20;i++){const a=(leaf.closedDeg+sweep*i/20)*Math.PI/180;pts.push(new THREE.Vector3(hx+r*Math.cos(a),.012,hz+r*Math.sin(a)));}
    const arc=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:'#d2b77f',transparent:true,opacity:.75}));
    arc.userData.doorArc=true;group.add(arc);
   }
   continue;
  }
  if((d.doorType==='sliding'||d.panelCount)&&!d.oblique){
   const panels=Math.max(2,d.panelCount||2),along=d.horizontal?d.w:d.d,pw=along/panels;
   for(let i=0;i<panels;i++){
    const off=-along/2+pw*(i+.5),side=(i%2?1:-1)*.04;
    const panel=box(group,d.horizontal?pw-.01:.05,doorH,d.horizontal?.05:pw-.01,'#c8a06a',
     d.horizontal?d.x+off:d.x+side,doorH/2,d.horizontal?d.z+side:d.z+off);
    panel.castShadow=!overview;panel.userData.door=true;panel.userData.slidingPanel=true;
   }
   continue;
  }
  let x=d.x,z=d.z,w=d.horizontal?d.w:.07,dep=d.horizontal?.07:d.d,angle=0;
  if(d.oblique){
   const [a,b,c,e]=d.oblique;
   const dx=(b[0]+c[0]-a[0]-e[0])/2,dz=(b[1]+c[1]-a[1]-e[1])/2;
   x=(a[0]+c[0])/2;z=(a[1]+c[1])/2;
   w=Math.hypot(dx,dz);dep=.07;angle=-Math.atan2(dz,dx);
  }
  const split=d.double&&!d.oblique,along=d.horizontal?w:dep;
  for(const part of split?[-1,1]:[0]){
   const offset=part*along/4,half=along/2-.006;
   const leaf=box(group,split&&d.horizontal?half:w??.9,doorH,split&&!d.horizontal?half:dep??.9,
    '#b98a5a',x+(d.horizontal?offset:0),doorH/2,z+(d.horizontal?0:offset));
   leaf.rotation.y=angle;
   leaf.castShadow=!overview;
   leaf.userData.door=true;
   if(split)leaf.userData.doubleLeaf=true;
  }
 }const segment=(s,height,y,material=wallMaterial)=>{const th=Number.isFinite(s.thickness)&&s.thickness>.02?s.thickness:.09;const wall=box(group,s.axis==='x'?s.length:th,height,s.axis==='z'?s.length:th,material,s.x,y,s.z);wall.castShadow=!overview;};const segRange=(s,a,b,height,y,material=wallMaterial)=>{const th=Number.isFinite(s.thickness)&&s.thickness>.02?s.thickness:.09;const len=b-a,mid=(a+b)/2;const wall=box(group,s.axis==='x'?len:th,height,s.axis==='z'?len:th,material,s.axis==='x'?mid:s.x,y,s.axis==='z'?mid:s.z);wall.castShadow=!overview;};
 // 把牆在門的位置切開（2026-11-18）：只畫門板而不切牆，視覺上就是「門貼在牆上」。
 // 門的 bbox 來自 YOLO 檢測或分割的 door 類，和牆線不一定完全對齊，
 // 所以用「中心落在這條牆線 ±0.2 m 內、且重疊 >0.15 m」來配對，門洞上方補過梁。
 const doorSegments=(s)=>{
  const along=s.axis==='x';
  const lo=along?s.x-s.length/2:s.z-s.length/2;
  const hi=along?s.x+s.length/2:s.z+s.length/2;
  const coord=along?s.z:s.x;
  return (home.doors||[]).map(d=>{
   const line=along?d.z:d.x;
   if(!Number.isFinite(line)||Math.abs(line-coord)>.2)return null;
   const c=along?d.x:d.z,half=along?Math.max(.45,d.w??.9)/2:Math.max(.45,d.d??.9)/2;
   const a=Math.max(lo,c-half),b=Math.min(hi,c+half);
   return b-a>.15?[a,b]:null;
  }).filter(Boolean).sort((p,q)=>p[0]-q[0]);
 };
 const detectedWalls=[...(home.walls?.h||[]).map(w=>({axis:'x',x:(w.x0+w.x1)/2,z:w.z,length:w.x1-w.x0,height:home.height,thickness:w.thickness,kind:'wall'})),...(home.walls?.v||[]).map(w=>({axis:'z',x:w.x,z:(w.z0+w.z1)/2,length:w.z1-w.z0,height:home.height,thickness:w.thickness,kind:'wall'}))].filter(s=>[s.x,s.z,s.length,s.height].every(Number.isFinite)&&s.length>0);
 // 轮廓保留真实凹角与空洞；旧项目没有轮廓时仍须能读取原有墙块和线，不能让保存过的房子消失。
 const wallBlocks=(home.walls?.blocks||[]).filter(b=>[b.x0,b.y0,b.x1,b.y1].every(Number.isFinite)&&b.x1>b.x0&&b.y1>b.y0);
 const polygonHome=home.rooms.every(r=>r.polygon?.length>=3);
 const useContours=polygonHome&&home.walls?.contours?.length>0;
 const useBlocks=!useContours&&wallBlocks.length>0&&polygonHome;
 if(useContours)for(const mesh of buildContourWallMeshes(home,wallMaterial,overview))group.add(mesh);
 for(const stair of home.stairs||[]){
  if(stair.disabled)continue;
  for(const p of stairLayout(home,stair)?.parts||[]){
   const thickness=Math.min(.22,p.top);
   const slab=box(group,p.w,thickness,p.d,p.kind==='landing'?'#ab8058':'#c59765',p.x,Math.min(p.top,home.height-.004)-thickness/2,p.z);
   slab.userData.stair=p.kind;
   slab.castShadow=!overview;
  }
 }
 const blockWindows=new Set();
 const blockGlass=new THREE.MeshPhysicalMaterial({color:'#a5c5cf',transparent:true,opacity:.4,roughness:.15,metalness:.15,side:THREE.DoubleSide});
 const kindMaterials={exterior:new THREE.MeshStandardMaterial({color:'#e0dacb',roughness:.85,side:THREE.DoubleSide}),
  interior:new THREE.MeshStandardMaterial({color:'#ccd6c8',roughness:.85,side:THREE.DoubleSide}),
  masonry:new THREE.MeshStandardMaterial({color:'#d9b183',roughness:.9,side:THREE.DoubleSide})};
 if(useBlocks){
  for(const b of wallBlocks){
   const parts=cutWallBlock(b,home.doors,home.windows,home.height);
   for(const p of [...parts.solids,...parts.glass]){
    const mesh=box(group,p.x1-p.x0,p.top-p.bottom,p.y1-p.y0,p.kind==='glass'?blockGlass:(kindMaterials[b.kind]||wallMaterial),(p.x0+p.x1)/2,(p.bottom+p.top)/2,(p.y0+p.y1)/2);
    mesh.userData.wall=p.kind!=='glass';mesh.userData.window=p.kind==='glass';mesh.userData.wallPart=p.kind;mesh.userData.wallKind=b.kind||'wall';
    mesh.castShadow=!overview&&p.kind!=='glass';
   }
   for(const o of parts.openings)if(o.kind==='window')blockWindows.add(o.index);
  }
 }
 // Unpaired/diagonal wall runs and half-height railings (demo import):
 // rendered as thick segments so no extracted wall silently disappears.
 for(const seg of home.walls?.segments||[]){
  const len=Math.hypot(seg.x2-seg.x1,seg.z2-seg.z1);if(!(len>.02))continue;
  const mesh=box(group,len,home.height,seg.thickness||.12,kindMaterials[seg.kind]||wallMaterial,(seg.x1+seg.x2)/2,home.height/2,(seg.z1+seg.z2)/2);
  mesh.rotation.y=-Math.atan2(seg.z2-seg.z1,seg.x2-seg.x1);
  mesh.userData.wall=true;mesh.userData.wallKind=seg.kind||'wall';mesh.castShadow=!overview;
 }
 for(const seg of home.walls?.railings||[]){
  const len=Math.hypot(seg.x2-seg.x1,seg.z2-seg.z1);if(!(len>.02))continue;
  const h=seg.height||1.05;
  const mesh=box(group,len,h,.05,new THREE.MeshStandardMaterial({color:'#6fb3a8',roughness:.6,transparent:true,opacity:.55,side:THREE.DoubleSide}),(seg.x1+seg.x2)/2,h/2,(seg.z1+seg.z2)/2);
  mesh.rotation.y=-Math.atan2(seg.z2-seg.z1,seg.x2-seg.x1);
  mesh.userData.railing=true;
 }
 const sceneWalls=useBlocks||useContours?[]:(home.rooms.every(r=>r.polygon?.length>=3)&&detectedWalls.length?detectedWalls:planWalls(home));
 let glassMaterial;
 for(const [windowIndex,w] of (home.windows||[]).entries()){
  if(blockWindows.has(windowIndex))continue;
  if(![w.x,w.z,w.w,w.d].every(Number.isFinite)||w.w<=0||w.d<=0)continue;
  const top=Math.min(2.1,home.height-.15),sill=Math.min(.85,top-.2);
  if(top<=sill)continue;
  glassMaterial??=new THREE.MeshPhysicalMaterial({color:'#a5c5cf',transparent:true,opacity:.4,roughness:.15,metalness:.15,side:THREE.DoubleSide});
  const pane=new THREE.Mesh(w.bay||w.curve||w.oblique?buildBayGlassGeometry(w,top-sill):new THREE.BoxGeometry(w.horizontal?w.w:.07,top-sill,w.horizontal?.07:w.d),glassMaterial);
  if(w.bay||w.curve||w.oblique){pane.position.y=sill;pane.userData.windowKind=w.bay?'bay':w.curve?'curve':'oblique';pane.userData.paneCount=w.bay?.panels.length??w.curve?.length??1;}else pane.position.set(w.x,(sill+top)/2,w.z);
  pane.userData.window=true;group.add(pane);
 }
 for(const s of sceneWalls){if(s.kind==='door'){const top=Math.min(2.1,s.height-.15);segment(s,s.height-top,(s.height+top)/2);}else if(s.kind==='window'){const top=Math.min(2.1,s.height-.15),sill=Math.min(.85,top-.2);segment(s,sill,sill/2);segment(s,s.height-top,(s.height+top)/2);const glass=new THREE.MeshPhysicalMaterial({color:'#a5c5cf',transparent:true,opacity:.22,roughness:.15,metalness:.15,side:THREE.DoubleSide});segment(s,top-sill,(top+sill)/2,glass);}else{
  const cuts=doorSegments(s);
  if(!cuts.length){segment(s,s.height,s.height/2);continue;}
  const along=s.axis==='x';
  const lo=along?s.x-s.length/2:s.z-s.length/2,hi=along?s.x+s.length/2:s.z+s.length/2;
  const top=Math.min(2.1,s.height-.15);
  let cur=lo;
  for(const [a,b] of cuts){
   if(a-cur>.05)segRange(s,cur,a,s.height,s.height/2);
   if(s.height-top>.05)segRange(s,a,b,s.height-top,(s.height+top)/2);
   cur=Math.max(cur,b);
  }
  if(hi-cur>.05)segRange(s,cur,hi,s.height,s.height/2);
 }}return group;}
