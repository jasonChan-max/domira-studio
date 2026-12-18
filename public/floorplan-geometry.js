import {wallLinesFromMask,wallBlocksFromMask} from './wall-onnx.js';
import {roomsFromMask} from './room-polygon.js';
import {wallContoursFromMask} from './wall-contours.js';
import {selectOpenings,classifyOpenings,openingsToHome,doorsToHome,filterDoorsByMaskClass} from './opening-detection.js';
import {roomsFromPolygons} from './home-domain.js';
import {closeDetectedDoorFloors,selectHouseContours,roomsWithinHouse,mergeRoomFragments,selectSupportedWindows} from './plan-selection.js';
import {clipBayFloorPolygons} from './bay-window.js';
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
 const blocks=wallBlocksFromMask(mask,width,height),rawContours=wallContoursFromMask(mask,width,height,options);
 const bridges=classified.windows.filter(b=>b.inclined);
 const initialRooms=roomsFromMask(mask,width,height),selection=selectHouseContours(rawContours,initialRooms,bridges),{contours,frame}=selection;
 const doorGeometry=options.filterFloorBoxes===false?{doors:doorClass.doors,rejected:[]}:filterFloorBoxes(doorClass.doors,result.mask,width,height);
 const solidDoors=doorGeometry.doors;
 const measuredBlocks=repairs.length?wallBlocksFromMask(result.mask,width,height):blocks;
 const supported=selectSupportedWindows(result.mask,width,height,[...classified.windows,...vetoedWindows],frame,{
  blocks:measuredBlocks,recoverFromSegmentation:openings.windowSource==='yolo',
  windowEvidence:result.windowEvidence,accessDoors:solidDoors
 });
 const closedMask=closeDetectedDoorFloors(mask,width,height,solidDoors),roomCandidates=roomsFromMask(closedMask,width,height);
 const inside=roomsWithinHouse(roomCandidates,frame),merged=mergeRoomFragments(inside,closedMask,width,height),bayFloors=clipBayFloorPolygons(merged.rooms,supported.windows),polygons=bayFloors.polygons;
 return {...openings,doors:solidDoors,windows:supported.windows,windowSource:supported.recovered.length?'yolo+segmentation':openings.windowSource,polygons,lines:{...lines,blocks,contours},frame,segWidth:width,segHeight:height,
  selection:{repairs,rejectedFloorBoxes:doorGeometry.rejected,openingClassification:classified.checks,contours:{raw:rawContours.length,kept:contours.length,rejected:selection.removed,orthogonalize:options.orthogonalize!==false,postprocessing:rawContours.diagnostics},rooms:{candidates:roomCandidates.length,insideHouse:inside.length,merged:merged.merged,bayFloorChanges:bayFloors.changes},windows:{raw:openings.windows.length,kept:supported.windows.length,checks:supported.checks,rejected:supported.rejected,recovered:supported.recovered,reclassifiedDoors:supported.reclassifiedDoors},maskClassDoors:{raw:classified.doors.length,kept:solidDoors.length,rejected:doorClass.rejected}}};
}

export function homeFromRecognition(result,width,depth,options={}){
 const home=roomsFromPolygons(result.polygons,result.segWidth,result.segHeight,width,depth,{...options,frame:result.frame,doors:result.doors,windows:result.windows,walls:result.lines});
 // 米制下限必须在数据层执行；不能等 UI 报错后再靠用户删掉窄缝假房间。
 const rejected=home.rooms.filter(r=>Math.min(r.width,r.depth)<.6);
 home.rooms=home.rooms.filter(r=>Math.min(r.width,r.depth)>=.6);
 if(!home.rooms.length)throw new Error('没有短边达到 0.6m 的有效房间，请核对比例尺或图纸');
 home.rooms.forEach((r,i)=>{r.id='space-'+i;});
 // 2026-12-07：房间多边形沿墙中线画，含半个墙厚。用户要「净面积」（和图上标注对得上），
 // 在 home.walls 建好之后统一扣掉——形状（polygon）不动，只改 area_sqm。
 // 墙厚取 blocks 的短边中位数（米）。
 const wallBlocks=home.walls?.blocks||[];
 // home.walls.blocks 已经带 thickness（米，见 home-domain.js 第 721 行），直接用。
 const wallTs=wallBlocks.map(b=>b&&b.thickness).filter(v=>Number.isFinite(v)&&v>0).sort((a,b)=>a-b);
 const wallT=wallTs.length?wallTs[Math.floor(wallTs.length/2)]:0;
 if(wallT>0)for(const r of home.rooms){
  const poly=r.polygon||[];
  let peri=0;
  for(let i=0;i<poly.length;i++){const a=poly[i],b=poly[(i+1)%poly.length];peri+=Math.hypot(b[0]-a[0],b[1]-a[1]);}
  const net=(r.area_sqm||0)-peri*wallT/2;
  if(net>0.1)r.area_sqm=Math.round(net*1000)/1000;
 }
 home.summary='房間位置與形狀由分割模型直接從圖上辨識（'+home.rooms.length+' 間），不是 AI 目測的矩形。';
 home.selection={...result.selection,rooms:{...result.selection?.rooms,removedBelowMinimum:rejected.map(r=>({name:r.name,width:r.width,depth:r.depth})),kept:home.rooms.length}};
 home.windowSource=result.windowSource;
 const doorSelection=doorsToHome(result.doors,result.frame,width,depth);
 home.doors=doorSelection.doors;
 home.selection.doors={raw:doorSelection.raw,kept:doorSelection.kept,checks:doorSelection.checks,rejected:doorSelection.rejected};
 home.windows=openingsToHome(result.windows,result.frame,width,depth);
 return home;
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
  if(o.bay){scaleRect(o.bay.seatFootprint);for(const p of o.bay.panels){p[coordinate]*=factor;p[size]*=factor;scaleRect(p.wallFootprint);}}
 }
 for(const room of home.rooms||[])for(const p of room.polygon||[])p[horizontal?0:1]*=factor;
 for(const wall of home.walls?.h||[]){if(horizontal){wall.x0*=factor;wall.x1*=factor;}else{wall.z*=factor;if(Number.isFinite(wall.thickness))wall.thickness*=factor;}}
 for(const wall of home.walls?.v||[]){if(horizontal){wall.x*=factor;if(Number.isFinite(wall.thickness))wall.thickness*=factor;}else{wall.z0*=factor;wall.z1*=factor;}}
 for(const b of home.walls?.blocks||[]){b[horizontal?'x0':'y0']*=factor;b[horizontal?'x1':'y1']*=factor;}
 for(const s of home.walls?.contours||[])for(const ring of [s.outer,...(s.holes||[])])for(const p of ring)p[horizontal?0:1]*=factor;
}
