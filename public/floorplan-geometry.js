import {wallLinesFromMask,wallBlocksFromMask} from './wall-onnx.js';
import {roomsFromMask} from './room-polygon.js';
import {wallContoursFromMask,smoothDiagonalRing,pointInRing} from './wall-contours.js';
import {selectOpenings,classifyOpenings,openingsToHome,doorsToHome,filterDoorsByMaskClass} from './opening-detection.js';
import {measureHome} from './plan-area.js';
import {roomsFromPolygons} from './home-domain.js';
import {facadeGlass,glazedStrip,tracedBay,masonryBay} from './scan-openings.js';
import {closeDetectedDoorFloors,selectHouseContours,roomsWithinHouse,mergeRoomFragments,selectSupportedWindows} from './plan-selection.js';
import {clipBayFloorPolygons} from './bay-window.js';
import {projectedWindows} from './projected-window.js';
import {resolveOpeningConflicts} from './opening-conflicts.js';
import {inclinedBays,paneBesideBay} from './inclined-bay.js';
import {obliqueDoor} from './oblique-window.js';
import {repairWallGaps,filterFloorBoxes} from './structure-repair.js';

// 上传、模型识别和探针共用同一入口，避免验收时有窗、实际主流程却只取门。
export function geometryFromSegmentation(result,boxes,options={}){
 const {width,height}=result,minLength=Math.max(18,Math.round(Math.max(width,height)*.03));
 const {mask,repairs}=repairWallGaps(result.mask,width,height,options.repairGaps===false?null:options.imageGray,boxes||[]);
 // Classify openings against measured evidence, never the inferred bridges.
 const openings=selectOpenings(boxes,result.mask,width,height);
 const classified=classifyOpenings(openings,result.mask,width,height,options.imageGray,options.arcClassifier,result.windowEvidence||result.mask);
 const doorClass=filterDoorsByMaskClass(classified.doors,result.mask,width,height);
 const vetoedWindows=doorClass.rejected.filter(b=>b.originalClass==='window');
 const lines=wallLinesFromMask(mask,width,height,{minLenH:minLength,minLenV:minLength,gap:8});
 const diagonal=classified.windows.filter(b=>b.inclined).length>=2;
 const blocks=wallBlocksFromMask(mask,width,height),rawContours=wallContoursFromMask(mask,width,height,{...options,diagonal});
 const bridges=classified.windows.filter(b=>b.inclined);
 const initialRooms=roomsFromMask(mask,width,height),selection=selectHouseContours(rawContours,initialRooms,bridges),{contours,frame}=selection;
 const doorGeometry=options.filterFloorBoxes===false?{doors:doorClass.doors,rejected:[]}:filterFloorBoxes(doorClass.doors,result.mask,width,height);
 const oriented=doorGeometry.doors.map(b=>{
  const strip=obliqueDoor(result.mask,width,height,b);
  return strip?{...b,wallSupport:{oblique:strip}}:b;
 });
 let solidDoors=oriented.filter(b=>{
  if(b.wallSupport?.oblique||b.originalClass!=='window'||Math.min(b.w,b.h)<Math.max(b.w,b.h)*.45)return true;
  const duplicate=oriented.some(d=>d.wallSupport?.oblique&&d.cx>b.x&&d.cx<b.x+b.w&&d.cy>b.y&&d.cy<b.y+b.h);
  if(duplicate)doorGeometry.rejected.push({...b,reason:'大框包含已定位的斜向開口'});
  return !duplicate;
 });
 const measuredBlocks=repairs.length?wallBlocksFromMask(result.mask,width,height):blocks;
 const supported=selectSupportedWindows(result.mask,width,height,[...classified.windows,...vetoedWindows],frame,{
  blocks:measuredBlocks,recoverFromSegmentation:openings.windowSource==='yolo',
  windowEvidence:result.windowEvidence,accessDoors:solidDoors,imageGray:options.imageGray
 });
 const discard=(box,reason)=>{
  supported.rejected.push({box,reason,valid:false,stage:'conflict'});
  return false;
 };
 // Keep exterior entries unless both the scan and the second classifier
 // contradict a swing. Don't let a recovered window also get a door leaf.
 const panes=[];
 for(const b of solidDoors){
  if(b.classification!=='exterior-opening'||!(b.arc?.modelScore<.15)||
     (b.originalClass!=='window'&&b.score>=.35))continue;
  const pane=glazedStrip(b,result.mask,options.imageGray,width,height);
  if(pane)panes.push(pane);
 }
 const overlapsPane=(a,b)=>Math.abs(a.cx-b.cx)<.5*Math.max(a.w,b.w)&&Math.abs(a.cy-b.cy)<.5*Math.max(a.h,b.h);
 for(const pane of panes){
  const conflicts=solidDoors.filter(b=>overlapsPane(b,pane));
  if(conflicts.some(b=>b.originalClass==='door'&&b.score>=.35)){
   discard(pane,'與高置信度門框重疊');continue;
  }
  supported.reclassifiedDoors.push(...conflicts);
  solidDoors=solidDoors.filter(b=>!conflicts.includes(b));
  supported.windows=supported.windows.filter(b=>b.wallSupport?.bay||!overlapsPane(b,pane)||discard(b,'已由原圖玻璃帶取代'));
  supported.windows.push(pane);
 }
 const bays=diagonal&&frame?inclinedBays(result.windowEvidence||result.mask,width,height,boxes||[],supported.windows,solidDoors,rawContours.diagnostics.medianThickness):[];
 for(const bay of bays){
  supported.windows.push(bay.box);
  supported.reclassifiedDoors.push(...solidDoors.filter(bay.contains));
  solidDoors=solidDoors.filter(d=>!bay.contains(d));
  for(const [x,y] of bay.box.wallSupport.bay.seat){
   const right=Math.max(frame.x+frame.w,x),bottom=Math.max(frame.y+frame.h,y);
   frame.x=Math.min(frame.x,x);frame.y=Math.min(frame.y,y);
   frame.w=right-frame.x;frame.h=bottom-frame.y;
  }
 }
 if(bays.length){
  supported.rejected=supported.rejected.filter(check=>{
   const pane=paneBesideBay(result.windowEvidence||result.mask,width,height,check.box,bays);
   if(!pane||supported.windows.some(w=>!w.wallSupport?.bay&&overlapsPane(w,pane)))return true;
   supported.windows.push(pane);return false;
  });
 }
 if(frame&&!diagonal&&result.windowEvidence){
  const projections=projectedWindows(result.windowEvidence,width,height,blocks,rawContours.diagnostics.medianThickness,options.imageGray,supported.windows);
  for(const p of projections){
   if(solidDoors.some(d=>overlapsPane(d,p))){discard(p,'凸窗與門框重疊');continue;}
   if(supported.windows.some(b=>b.wallSupport?.bay&&overlapsPane(b,p))){discard(p,'已有凸窗');continue;}
   supported.windows=supported.windows.filter(w=>!overlapsPane(w,p)||discard(w,'已由凸窗取代'));
   supported.windows.push(p);
   for(const {x0,x1,y0,y1} of p.wallSupport.sides){
    contours.push({outer:[[x0,y0],[x1,y0],[x1,y1],[x0,y1]],holes:[]});
    const right=Math.max(frame.x+frame.w,x1),bottom=Math.max(frame.y+frame.h,y1);
    frame.x=Math.min(frame.x,x0);frame.y=Math.min(frame.y,y0);
    frame.w=right-frame.x;frame.h=bottom-frame.y;
   }
  }
 }
 solidDoors=resolveOpeningConflicts(solidDoors,supported,options.imageGray,doorGeometry.rejected);
 if(!diagonal&&result.windowEvidence){
  const samePane=(a,b)=>Math.abs(a.cx-b.cx)<.46*(a.w+b.w)&&Math.abs(a.cy-b.cy)<.46*(a.h+b.h);
  for(const p of facadeGlass(mask,options.imageGray,width,height,frame)){
   if(solidDoors.some(d=>samePane(d,p))){discard(p,'玻璃帶與門框重疊');continue;}
   if(supported.windows.some(w=>samePane(w,p))){discard(p,'玻璃帶已有對應窗框');continue;}
   supported.windows.push(p);supported.recovered.push(p);
  }
  supported.windows=supported.windows.filter((p,i,all)=>!all.slice(0,i).some(w=>
   !w.wallSupport?.bay&&!p.wallSupport?.bay&&Math.abs(w.cx-p.cx)<.25*Math.min(w.w,p.w)&&
   Math.abs(w.cy-p.cy)<.25*Math.min(w.h,p.h))||discard(p,'同一位置的重複窗框'));
 }
 const bayRoots=[];
 if(!diagonal)for(const w of supported.windows){
  const masonry=masonryBay(w,options.imageGray,solidDoors);
  if(masonry){
   const {bay,footprint,conflicts}=masonry;
   w.wallSupport={...w.wallSupport,bay,footprint};
   for(const {x0,y0,x1,y1} of bay.sides)contours.push({outer:[[x0,y0],[x1,y0],[x1,y1],[x0,y1]],holes:[]});
   supported.reclassifiedDoors.push(...conflicts);
   bayRoots.push(...conflicts);
   solidDoors=solidDoors.filter(d=>!conflicts.includes(d));
   continue;
  }
  const trace=tracedBay(w,solidDoors,options.imageGray);
  if(!trace)continue;
  w.wallSupport={...w.wallSupport,footprint:trace.footprint,bay:trace.bay};
  supported.reclassifiedDoors.push(trace.door);
  bayRoots.push(trace.door);
  solidDoors=solidDoors.filter(d=>d!==trace.door);
 }
 const barriers=[...bayRoots,...solidDoors,...supported.windows.filter(w=>w.source==='scan')];
 const closedMask=closeDetectedDoorFloors(mask,width,height,barriers),roomCandidates=roomsFromMask(closedMask,width,height);
 const inside=roomsWithinHouse(roomCandidates,frame),merged=mergeRoomFragments(inside,closedMask,width,height),bayFloors=clipBayFloorPolygons(merged.rooms,supported.windows),polygons=bayFloors.polygons;
 // A long narrow strip between the facade and the dimension line can
 // survive as floor. Reject only fragments thinner on average than a wall
 // and with an elongated, mostly empty bounding box.
 const excludedStrips=[],outsidePaper=[];
 // A dimension chain may trap a white L-shaped strip between the facade
 // and the frame. Require sparse geometry AND blank original floor pixels.
 const gray=options.imageGray?.data;
 for(let i=polygons.length-1;i>=0&&polygons.length>1;i--){
  const p=polygons[i],[x,y,r,b]=p.bbox,w=r-x,h=b-y,span=Math.max(w,h);
  if(gray&&frame&&p.area<w*h*.45&&
     (x<=frame.x+2||y<=frame.y+2||r>=frame.x+frame.w-2||b>=frame.y+frame.h-2)){
   let n=0,paper=0;
   for(let v=Math.ceil(y)+2;v<b;v+=4)for(let u=Math.ceil(x)+2;u<r;u+=4){
    const k=v*width+u;
    if(mask[k]!==0||!pointInRing([u,v],p.polygon))continue;
    n++;if(gray[k]>=249)paper++;
   }
   if(n>=30&&paper/n>.75){
    outsidePaper.push({bbox:p.bbox,blankRatio:paper/n,reason:'外框邊緣的稀疏空白尺寸帶'});
    polygons.splice(i,1);continue;
   }
  }
  if(span>6*Math.min(w,h)&&p.area<w*h*.6&&p.pixels/span<rawContours.diagnostics.medianThickness){
   excludedStrips.push(p.bbox);polygons.splice(i,1);
  }
 }
 if(diagonal)for(const p of polygons)p.polygon=smoothDiagonalRing(p.polygon,rawContours.diagnostics.medianThickness);
 return {...openings,doors:solidDoors,windows:supported.windows,windowSource:supported.recovered.length?'yolo+segmentation':openings.windowSource,polygons,lines:{...lines,blocks,contours},frame,segWidth:width,segHeight:height,
  selection:{repairs,rejectedFloorBoxes:doorGeometry.rejected,openingClassification:classified.checks,contours:{raw:rawContours.length,kept:contours.length,rejected:selection.removed,orthogonalize:options.orthogonalize!==false,postprocessing:rawContours.diagnostics},rooms:{excludedStrips,outsidePaper,candidates:roomCandidates.length,insideHouse:inside.length,merged:merged.merged,bayFloorChanges:bayFloors.changes},windows:{recovery:supported.recovery,raw:openings.windows.length,kept:supported.windows.length,checks:supported.checks,rejected:supported.rejected,recovered:supported.recovered,reclassifiedDoors:supported.reclassifiedDoors},maskClassDoors:{raw:classified.doors.length,kept:solidDoors.length,rejected:doorClass.rejected}}};
}

export function homeFromRecognition(result,width,depth,options={}){
 const home=roomsFromPolygons(result.polygons,result.segWidth,result.segHeight,width,depth,{...options,frame:result.frame,doors:result.doors,windows:result.windows,walls:result.lines});
 // 米制下限必须在数据层执行；不能等 UI 报错后再靠用户删掉窄缝假房间。
 const rejected=home.rooms.filter(r=>Math.min(r.width,r.depth)<.6);
 home.rooms=home.rooms.filter(r=>Math.min(r.width,r.depth)>=.6);
 if(!home.rooms.length)throw new Error('没有短边达到 0.6m 的有效房间，请核对比例尺或图纸');
 home.rooms.forEach((r,i)=>{r.id='space-'+i;});
 home.summary='房間位置與形狀由分割模型直接從圖上辨識（'+home.rooms.length+' 間），不是 AI 目測的矩形。';
 home.selection={...result.selection,rooms:{...result.selection?.rooms,removedBelowMinimum:rejected.map(r=>({name:r.name,width:r.width,depth:r.depth})),kept:home.rooms.length}};
 home.windowSource=result.windowSource;
 const doorSelection=doorsToHome(result.doors,result.frame,width,depth);
 home.doors=doorSelection.doors;
 home.selection.doors={raw:doorSelection.raw,kept:doorSelection.kept,checks:doorSelection.checks,rejected:doorSelection.rejected};
 home.windows=openingsToHome(result.windows,result.frame,width,depth);
 home.measurements=measureHome(home);
 if(home.measurements)for(const room of home.rooms)room.notes='面積按地板輪廓扣除牆體及窗台估算。';
 return home;
}

// Match in scan coordinates. Only carry labels across, never AI rectangles,
// invented openings or reported areas into the measured mesh.
export function labelRecognizedRooms(home,result,labels){
 const {frame,segWidth,segHeight}=result,pairs=[];
 for(const room of home.rooms){
  const x=frame.x+frame.w*((room.x+Math.min(...room.polygon.map(p=>p[0])))/home.width+.5);
  const y=frame.y+frame.h*((room.z+Math.min(...room.polygon.map(p=>p[1])))/home.depth+.5);
  const w=frame.w*room.width/home.width,h=frame.h*room.depth/home.depth;
  for(const label of labels||[]){
   const rect=label.rect;
   if(!rect||!label.name)continue;
   const a=rect.x*segWidth/1000,b=rect.y*segHeight/1000,u=rect.w*segWidth/1000,v=rect.h*segHeight/1000;
   const area=Math.max(0,Math.min(x+w,a+u)-Math.max(x,a))*Math.max(0,Math.min(y+h,b+v)-Math.max(y,b));
   const score=area/(w*h+u*v-area);
   if(score>=.5)pairs.push({room,label,score});
  }
 }
 const used=new Set();
 for(const {room,label} of pairs.sort((a,b)=>b.score-a.score)){
  if(used.has(room)||used.has(label))continue;
  used.add(room);used.add(label);
  room.name=String(label.name).slice(0,40);
  if(label.kind)room.kind=label.kind;
  room.purpose=['bedroom','dining','work'].includes(room.kind)?room.kind:'living';
 }
}

export function attachDetectedOpenings(home,result){
 if(!result?.frame)return home;
 const selected=doorsToHome(result.doors,result.frame,home.width,home.depth);
 home.doors=selected.doors;
 home.selection={...home.selection,doors:{raw:selected.raw,kept:selected.kept,checks:selected.checks,rejected:selected.rejected}};
 home.windows=openingsToHome(result.windows,result.frame,home.width,home.depth);
 home.windowSource=result.windowSource;
 return home;
}

// 用户改长宽后，墙与窗也必须跟着同轴缩放，否则保存再打开就会看到窗漂离墙面。
export function scaleDetectedGeometry(home,axis,factor){
 if(!['width','depth'].includes(axis)||!Number.isFinite(factor)||factor<=0)throw new Error('平面缩放参数无效');
 const horizontal=axis==='width',coordinate=horizontal?'x':'z',size=horizontal?'w':'d';
 const scaledRectangles=new Set(),scaleRect=f=>{if(!f||scaledRectangles.has(f))return;scaledRectangles.add(f);f[horizontal?'x0':'y0']*=factor;f[horizontal?'x1':'y1']*=factor;};
 for(const list of [home.doors,home.windows])for(const o of list||[]){
  o[coordinate]*=factor;o[size]*=factor;scaleRect(o.wallFootprint);
  for(const p of o.oblique||[])p[horizontal?0:1]*=factor;
  for(const panel of o.curve||[])for(const p of panel.oblique)p[horizontal?0:1]*=factor;
  if(o.bay?.seat){
   for(const ring of [o.bay.seat,...o.bay.panels.map(p=>p.oblique)])for(const p of ring)p[horizontal?0:1]*=factor;
  }else if(o.bay){scaleRect(o.bay.seatFootprint);for(const p of o.bay.panels){p[coordinate]*=factor;p[size]*=factor;scaleRect(p.wallFootprint);}}
 }
 for(const room of home.rooms||[])for(const p of room.polygon||[])p[horizontal?0:1]*=factor;
 for(const wall of home.walls?.h||[]){if(horizontal){wall.x0*=factor;wall.x1*=factor;}else{wall.z*=factor;if(Number.isFinite(wall.thickness))wall.thickness*=factor;}}
 for(const wall of home.walls?.v||[]){if(horizontal){wall.x*=factor;if(Number.isFinite(wall.thickness))wall.thickness*=factor;}else{wall.z0*=factor;wall.z1*=factor;}}
 for(const b of home.walls?.blocks||[]){b[horizontal?'x0':'y0']*=factor;b[horizontal?'x1':'y1']*=factor;}
 for(const s of home.walls?.contours||[])for(const ring of [s.outer,...(s.holes||[])])for(const p of ring)p[horizontal?0:1]*=factor;
 for(const seg of [...(home.walls?.segments||[]),...(home.walls?.railings||[])]){seg[horizontal?'x1':'z1']*=factor;seg[horizontal?'x2':'z2']*=factor;if(Number.isFinite(seg.thickness))seg.thickness*=factor;}
 for(const d of home.doors||[])for(const leaf of d.leaves||[]){leaf.hinge[horizontal?0:1]*=factor;leaf.radius_m*=factor;}
}
