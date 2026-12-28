import {doorsFromMask,windowsFromMask} from './room-polygon.js';
import {classifyOpeningByLocation,analyzeDoorArc} from './opening-location.js';
import {obliqueWindow} from './oblique-window.js';
export {classifyOpeningByLocation,hasDoorArc} from './opening-location.js';

// Each leaf of a double entry sweeps only half the opening. Require two
// separate hinges at opposite jambs, not two votes for the same arc.
export function pairedSwing(box,gray){
 const horizontal=box.w>=box.h,axis=horizontal?'x':'y',size=horizontal?'w':'h';
 const half=box[size]/2;
 if(!gray?.data||half<12||half<1.5*Math.min(box.w,box.h))return false;
 const arcs=[0,1].map(i=>analyzeDoorArc({...box,[axis]:box[axis]+i*half,[size]:half},gray));
 return arcs.every((a,i)=>a.found&&a.support>=.92&&a.leafSupport>=.7&&
  Math.abs(a.center[axis]-box[axis]-i*2*half)<half*.15)&&
  Math.abs(arcs[0].radius-arcs[1].radius)<half*.18;
}

export function classifyOpenings(openings,mask,width,height,imageGray,arcClassifier,windowEvidence=mask){
 const doors=[],windows=[],checks=[];
 for(const box of [...openings.doors.map(b=>({...b,cls:'door'})),...openings.windows.map(b=>({...b,cls:'window'}))]){
  const location=classifyOpeningByLocation(box,mask,width,height);
  const arc=location.kind==='exterior-opening'?analyzeDoorArc(box,imageGray):null;
  // 门弧分类器复核（2026-12-06）：CV 的弧拟合会把窗转角当弧，模型是在
  // 62 个真门弧 + 62 个窗转角/室内门上学出来的，R(2) 上 13/14 正确。
  // 只在 CV 说「有弧」或「不确定」时问模型——CV 说没弧的让它过（省一次推理）。
  if(arc&&arc.available&&arcClassifier&&location.kind==='exterior-opening'){
   try{
    const score=arcClassifier(box);
    if(Number.isFinite(score)){
     arc.modelScore=score;
     // 模型 <0.5 且 CV 支持度不高 → 改判无弧（挡掉窗转角）
     if(score<.5&&arc.found&&(arc.support??0)<.9)arc.found=false;
     // 模型 >0.5 → 认为有弧（即使 CV 没找到，模型看过更多样本）
     if(score>=.5&&!arc.found)arc.found=true;
     arc.available=true;
    }
   }catch{}
  }
  // Missing original pixels are uncertainty, not evidence that an arc is absent.
  const classification=location.kind==='exterior-opening'&&!arc.available?'unknown':location.kind;
  const inclined=box.cls==='window'&&openings.windowSource==='yolo'&&obliqueWindow(windowEvidence,width,height,box);
  if(box.cls==='door'&&arc?.available&&(!arc.found||box.score<DOOR_LIMITS.minScore)&&pairedSwing(box,imageGray)){
   arc.found=true;arc.double=true;
  }
  const isWindow=inclined||(classification==='exterior-opening'&&!arc.found);
  const candidate={...box,cls:isWindow?'window':'door',classification,location,arc,originalClass:box.cls};
  if(inclined)candidate.inclined=inclined;
  (isWindow?windows:doors).push(candidate);
  checks.push({box:{x:box.x,y:box.y,w:box.w,h:box.h},originalClass:box.cls,classification,adoptedClass:candidate.cls,location,arc});
 }
 return {doors,windows,checks};
}

// Width now labels sliding doors only; it never vetoes a location-classified opening.
export const DOOR_LIMITS=Object.freeze({minWidth:.45,swingMaxWidth:1.2,slidingMinWidth:1.2,slidingMaxWidth:3,minThickness:.10,maxThickness:.40,minScore:.30});

export function doorsToHome(openings,frame,width,depth){
 const doors=[],checks=[],rejected=[],candidates=[];
 for(const [index,box] of (openings||[]).entries()){
  const source={...box,cx:box.cx??box.x+box.w/2,cy:box.cy??box.y+box.h/2},converted=openingsToHome([source],frame,width,depth)[0];
  const door=converted&&['x','z','w','d'].every(k=>Number.isFinite(converted[k]))?converted:null;
  const longSide=door?Math.max(door.w,door.d):null,shortSide=door?Math.min(door.w,door.d):null,score=box.score??null;
  const isSliding=door?longSide>=DOOR_LIMITS.slidingMinWidth:false;
  const reasons=[];
  if(!door)reasons.push('门坐标或房屋比例尺无效');
  else if(!(door.w>0&&door.d>0))reasons.push('门尺寸或房屋比例尺无效');
  // Keep the raw detector score. A paired swing has two independent
  // hinge/leaf fits; only use it where floor and outdoors face each other.
  const sides=[box.location?.sideA,box.location?.sideB];
  const paired=box.originalClass==='door'&&box.classification==='exterior-opening'&&
   box.arc?.found&&box.arc.double&&[0,4].every(cls=>sides.some(s=>s?.total>0&&s.counts[cls]/s.total>=.8));
  const verifiedPair=paired&&score>0&&score<DOOR_LIMITS.minScore;
  if(score!==null&&(!Number.isFinite(score)||score<DOOR_LIMITS.minScore&&!verifiedPair))reasons.push('门检测置信度低于 0.30 或无效');
  const check={index,box:{x:box.x,y:box.y,w:box.w,h:box.h},score,longSide,shortSide,valid:reasons.length===0,reasons};checks.push(check);
  if(verifiedPair)check.evidence='paired-swing-and-exterior';
  check.classification=box.classification??'unknown';
  check.kind=box.classification==='exterior-opening'&&box.arc?.found?'entrance':isSliding?'sliding':'swing';
  if(check.valid)candidates.push({door:{...door,...(score===null?{}:{score}),kind:check.kind,...(box.arc?.double?{double:true}:{}),sourceIndex:index},check,score});
  else rejected.push(check);
 }
 // 同一个门洞只放一个门。同一面墙上沿墙方向重叠超过 60% 就是同一个洞——
 // 不去重的话一个洞会叠两片门板，3D 看起来像两堵墙（2026-11-23 用户回報「入户门那里叠加了两个门」）。
 const overlaps=(a,b)=>{
  // 用 w/d 判斷方向，不依賴 horizontal 欄位（轉換後不一定還在）。
  const aH=a.w>a.d,bH=b.w>b.d;
  if(aH!==bH)return false;
  const along=aH?'x':'z',len=aH?'w':'d',cross=aH?'z':'x';
  if(Math.abs(a[cross]-b[cross])>0.45)return false;
  const overlap=Math.min(a[along]+a[len]/2,b[along]+b[len]/2)-Math.max(a[along]-a[len]/2,b[along]-b[len]/2);
  // 分母用較長者：真實疊加是兩個長度接近的框幾乎重合；
  // 若用較短者，一個小框落在長框裡也算「重疊 100%」，會誤合併大門旁的小門。
  return overlap>0&&overlap/Math.max(a[len],b[len])>0.6;
 };
 const rank=candidates.map((_,i)=>i).sort((i,j)=>(candidates[j].score??-1)-(candidates[i].score??-1));
 for(const i of rank){
  const candidate=candidates[i];
  if(doors.some(kept=>overlaps(kept,candidate.door))){
   candidate.check.valid=false;candidate.check.reasons.push('同一门洞已有更高分的门');
   rejected.push(candidate.check);continue;
  }
  doors.push(candidate.door);
 }
 // 按原始候选顺序输出，避免 2D/3D 里的门排序随分数变动。
 doors.sort((a,b)=>(a.sourceIndex??0)-(b.sourceIndex??0));
 return {doors,raw:checks.length,kept:doors.length,checks,rejected};
}

// 框內如果是「窗」類，這個框就不是門——分割模型已經判對那里是窗，YOLO 框錯了。
// 2026-11-25 實測四個樣本定出這條線：
//   46.03 的假框（窗帶上）→ window **95.5%**
//   3FO3S6MHSB5A 真門（旁邊有窗）→ window **66%**（門和窗重疊，不是純窗）
// 所以 window > 0.75 才拒。0.5 會砍掉那個真門（44 張召回 84.09%→83.77%）。
//
// 不使用框内 door 比例否决：真实门洞也可能被分割为 floor/wall。
// R(2) 的旧“假门”结论已由用户纠正，外侧开口是有门扇与弧的入户门。
//
// 這條判據**只用來否決，不產生新框**——否決是保守的，生成會把模型的錯誤學進下一輪。
export function filterDoorsByMaskClass(doors, mask, width, height, { minWindowRatio = .75, inset = 2 } = {}) {
 if (!mask || !(width > 0) || !(height > 0)) return { doors: doors || [], rejected: [] };
 const WINDOW_CLASS = 3;
 const kept = [], rejected = [];
 for (const d of doors || []) {
  const x0 = Math.max(0, Math.round(d.x) + inset), y0 = Math.max(0, Math.round(d.y) + inset);
  const x1 = Math.min(width - 1, Math.round(d.x + d.w) - inset), y1 = Math.min(height - 1, Math.round(d.y + d.h) - inset);
  // 框太小（縮邊後取不到內部）就放行：不為了砍假框去冒誤刪真門的風險。
  if (x1 < x0 || y1 < y0) { kept.push(d); continue; }
  let n = 0, win = 0;
  for (let y = y0; y <= y1; y++) {
   const row = y * width;
   for (let x = x0; x <= x1; x++) { n++; if (mask[row + x] === WINDOW_CLASS) win++; }
  }
  const winRatio = n ? win / n : 0;
  // A complete quarter circle and matching leaf can survive a
  // window-dominated mask when the arc classifier is also non-negligible.
  const entrance=d.arc?.found&&d.arc.support>=.95&&d.arc.leafSupport>=.9&&
   ((d.originalClass==='door'&&d.score>=.6)||(d.arc.modelScore>=.2&&d.arc.leafSupport>=.98));
  if (winRatio > minWindowRatio&&!entrance) rejected.push({ ...d, windowRatio: +winRatio.toFixed(3), rejectReason: '框內是窗，不是門洞' });
  else kept.push(d);
 }
 return { doors: kept, rejected };
}

// Keep both sources available for reproducible comparison. Empty or failed
// detector results fall back independently for doors and windows.
export function selectOpenings(boxes,mask,width,height,{windowSource='yolo'}={}){
 const convert=cls=>(boxes||[]).filter(b=>b.cls===cls&&[b.x,b.y,b.w,b.h].every(Number.isFinite)&&b.w>0&&b.h>0).map(b=>({...b,cx:b.x+b.w/2,cy:b.y+b.h/2,area:b.w*b.h,horizontal:b.w>=b.h}));
 const detectedDoors=convert('door'),detectedWindows=convert('window');
 const useYolo=windowSource==='yolo'&&detectedWindows.length>0;
 return {doors:detectedDoors.length?detectedDoors:doorsFromMask(mask,width,height),windows:useYolo?detectedWindows:windowsFromMask(mask,width,height),windowSource:useYolo?'yolo':'segmentation'};
}

export function openingsToHome(openings,frame,width,depth){
 if(!frame||!(frame.w>0&&frame.h>0))return [];
 return (openings||[]).filter(b=>[b.cx,b.cy,b.w,b.h].every(Number.isFinite)&&b.w>0&&b.h>0).map(b=>{
 const f=b.wallSupport?.footprint,wallFootprint=f?{x0:(f.x0-frame.x-frame.w/2)*width/frame.w,x1:(f.x1-frame.x-frame.w/2)*width/frame.w,y0:(f.y0-frame.y-frame.h/2)*depth/frame.h,y1:(f.y1-frame.y-frame.h/2)*depth/frame.h}:null;
 const opening={
  x:(b.cx-frame.x-frame.w/2)*width/frame.w,z:(b.cy-frame.y-frame.h/2)*depth/frame.h,
  w:b.w*width/frame.w,d:b.h*depth/frame.h,horizontal:!!b.horizontal,
 };
 if(b.wallSupport?.oblique){
  opening.oblique=b.wallSupport.oblique.map(([x,y])=>[(x-frame.x)*width/frame.w-width/2,(y-frame.y)*depth/frame.h-depth/2]);
 }
 if(wallFootprint){
  // 分割连通域的质心未必等于 bbox 中心；洞口必须跟随实际玻璃的中心和长度，不能仅让两者长度数值相等。
  if(opening.horizontal){opening.z=(wallFootprint.y0+wallFootprint.y1)/2;opening.d=wallFootprint.y1-wallFootprint.y0;wallFootprint.x0=opening.x-opening.w/2;wallFootprint.x1=opening.x+opening.w/2;}
  else{opening.x=(wallFootprint.x0+wallFootprint.x1)/2;opening.w=wallFootprint.x1-wallFootprint.x0;wallFootprint.y0=opening.z-opening.d/2;wallFootprint.y1=opening.z+opening.d/2;}
  opening.wallFootprint=wallFootprint;
 }
 if(b.wallSupport?.curve)opening.curve=b.wallSupport.curve.map(p=>({
  oblique:p.oblique.map(([x,y])=>[(x-frame.x)*width/frame.w-width/2,(y-frame.y)*depth/frame.h-depth/2])
 }));
 const bay=b.wallSupport?.bay;
 if(bay?.seat){
  const toWorld=ring=>ring.map(([x,y])=>[(x-frame.x)*width/frame.w-width/2,(y-frame.y)*depth/frame.h-depth/2]);
  opening.bay={seat:toWorld(bay.seat),panels:bay.panels.map(p=>({oblique:toWorld(p.oblique)}))};
 }else if(bay){
  const toWorld=f=>({x0:(f.x0-frame.x-frame.w/2)*width/frame.w,x1:(f.x1-frame.x-frame.w/2)*width/frame.w,y0:(f.y0-frame.y-frame.h/2)*depth/frame.h,y1:(f.y1-frame.y-frame.h/2)*depth/frame.h});
  opening.bay={side:bay.side,seatFootprint:toWorld(bay.seatFootprint),panels:bay.panels.map(p=>{
   const f=toWorld(p.footprint);return {horizontal:p.horizontal,x:(f.x0+f.x1)/2,z:(f.y0+f.y1)/2,w:f.x1-f.x0,d:f.y1-f.y0,wallFootprint:f};
  })};
 }
 return opening;
 });
}
