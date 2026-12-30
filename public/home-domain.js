import {CATALOG,itemBounds,clampItem,clearanceMetrics} from './domain.js';
import {stairLayout} from './plan-stairs.js';
import {windowPanels} from './bay-window.js';
import {cutWallBlock} from './wall-openings.js';
import {alignPolygonToRect,shrinkOverlappingRects,auditDraftRooms,classifyRoomScope,snapSharedEdges,polygonAreaAbs} from './plan-sanity.js';
export const HOME_KINDS={living:'客廳',bedroom:'睡房',dining:'飯廳',work:'書房',kitchen:'廚房',bathroom:'浴室',hall:'走廊',balcony:'露台',other:'其他空間'};
export const HOME_COLORS={living:'#b7bca3',bedroom:'#a7b7bb',dining:'#c4b494',work:'#a9bba5',kitchen:'#c5baa6',bathroom:'#9dbab8',hall:'#b9b4a7',balcony:'#a4b99a',other:'#b3a8bb'};
const finiteHome=n=>Number.isFinite(n),roundHome=n=>Math.round(n*1000)/1000;
export function readPlanDimensions(raw) {
 const sideNames=['top','bottom','left','right'];
 const dimensions=Object.fromEntries(sideNames.map(side=>{
  const values=raw?.unit==='mm'?raw[side]:null;
  const valid=Array.isArray(values)&&values.length>0&&values.length<=12&&
   values.every(value=>Number.isFinite(value)&&value>=50&&value<=40000);
  return [side,valid?values.slice():null];
 }));
 const total=side=>{
  const value=dimensions[side]?.reduce((sum,n)=>sum+n,0)/1000;
  return value>=2&&value<=40?value:null;
 };
 const conflicts=[];
 const axis=(name,a,b)=>{
  const first=total(a),second=total(b);
  if(first&&second&&Math.abs(first-second)>Math.max(.1,Math.max(first,second)*.05)){
   conflicts.push(name);
   return null;
  }
  // 佐證規則（2026-12-30 批量實測）：單側多段尺寸鏈常是局部鏈（房間段求和
  // 冒充總尺寸，實測寬 3.10m／深 10.55m 等），只有對邊兩條鏈齊全且吻合，
  // 或單側是單元素印刷總尺寸（如 [12931]，本身即完整外框標註），
  // 才認定是完整外框尺寸；其餘單側鏈只保留讀值供人工核對，不進 scale。
  if(first&&second)return Math.round((first+second)/2*1000)/1000;
  const single=(side,value)=>value&&dimensions[side]?.length===1?value:null;
  return single(a,first)??single(b,second);
 };
 const width=axis('width','top','bottom'),depth=axis('depth','left','right');
 return {dimensions:{unit:'mm',...dimensions},width,depth,conflicts};
}
export function validatePlanAnalysis(raw){if(!raw||!Array.isArray(raw.rooms)||raw.rooms.length<1||raw.rooms.length>20)throw new Error('圖紙需辨識出 1–20 個空間；請裁切為單層平面圖。');
 const rawMax=Math.max(0,...raw.rooms.flatMap(r=>r&&r.rect?[Number(r.rect.x)+Number(r.rect.w),Number(r.rect.y)+Number(r.rect.h)]:[0]).filter(Number.isFinite));
 if(rawMax>1500){const k=1000/rawMax;raw={...raw,rooms:raw.rooms.map(r=>r&&r.rect?{...r,rect:{x:r.rect.x*k,y:r.rect.y*k,w:r.rect.w*k,h:r.rect.h*k},polygon:Array.isArray(r.polygon)?r.polygon.map(p=>[p[0]*k,p[1]*k]):r.polygon}:r)};}const ids=new Set();const rooms=raw.rooms.map((r,index)=>{const b=r.rect;if(!b||!['x','y','w','h'].every(k=>finiteHome(b[k]))||b.x<-.5||b.y<-.5||b.w<15||b.h<15||b.x+b.w>1002||b.y+b.h>1002)throw new Error('AI 房間位置格式不完整，請換一張清晰圖紙重試。');const id='space-'+index;ids.add(id);const openings=(Array.isArray(r.openings)?r.openings:[]).slice(0,12).filter(o=>['top','right','bottom','left'].includes(o.edge)&&['door','window'].includes(o.kind)&&finiteHome(o.offset)&&finiteHome(o.width)&&o.offset>=0&&o.width>=.03&&o.offset+o.width<=1.001).map(o=>({kind:o.kind,edge:o.edge,offset:roundHome(o.offset),width:roundHome(o.width)}));return {id,name:String(r.name||'空間 '+(index+1)).slice(0,40),kind:HOME_KINDS[r.kind]?r.kind:'other',scope:classifyRoomScope(r.name,HOME_KINDS[r.kind]?r.kind:'other',r.scope),rect:{x:Math.max(0,b.x),y:Math.max(0,b.y),w:Math.min(b.w,1000-b.x),h:Math.min(b.h,1000-b.y)},confidence:['high','medium','low'].includes(r.confidence)?r.confidence:'low',openings,polygon:(Array.isArray(r.polygon)?r.polygon:[]).slice(0,80).filter(p=>Array.isArray(p)&&p.length===2&&finiteHome(p[0])&&finiteHome(p[1])).map(p=>[Math.max(0,Math.min(1000,p[0])),Math.max(0,Math.min(1000,p[1]))]),adjacent:(Array.isArray(r.adjacent)?r.adjacent:[]).slice(0,10).filter(x=>x&&typeof x.to==='string'&&['top','right','bottom','left'].includes(x.edge)).map(x=>({to:String(x.to).slice(0,40),edge:x.edge,wall:x.wall!==false})),notes:String(r.notes||'').slice(0,160),area_sqm:finiteHome(r.area_sqm)&&r.area_sqm>=.5&&r.area_sqm<=200?roundHome(r.area_sqm):null,furniture:(Array.isArray(r.furniture)?r.furniture:[]).slice(0,30).filter(f=>f&&['sofa','bed','table','chair','cabinet','wardrobe','stove','sink','fridge','toilet','shower','tv','desk','other'].includes(f.kind)&&f.bbox&&['x','y','w','h'].every(k=>finiteHome(f.bbox[k]))).map(f=>({name:String(f.name||'').slice(0,30),kind:f.kind,bbox:{x:f.bbox.x,y:f.bbox.y,w:f.bbox.w,h:f.bbox.h},confidence:['high','medium','low'].includes(f.confidence)?f.confidence:'low'})),imageRect:(raw.coordinateSpace==='image'?{x:b.x,y:b.y,w:b.w,h:b.h}:(r.imageRect&&['x','y','w','h'].every(k=>finiteHome(r.imageRect[k]))?{...r.imageRect}:null)),imagePolygon:(raw.coordinateSpace==='image'&&Array.isArray(r.polygon)?r.polygon.filter(p=>Array.isArray(p)&&p.length===2&&finiteHome(p[0])&&finiteHome(p[1])).map(p=>[p[0],p[1]]):(Array.isArray(r.imagePolygon)?r.imagePolygon:null))};});const imageSpace=raw.coordinateSpace==='image';
 // 單位號不一致的房間是鄰戶（實測 13 圖「22號單位客飯廳」被標 unit）：
 // 以多數單位號為主體，其餘降 other 預設不勾選。
 const unitNos=rooms.map(r=>r.name.match(/(\d+)\s*[號号]單位/)?.[1]).filter(Boolean);
 if(unitNos.length>1){const counts={};for(const n of unitNos)counts[n]=(counts[n]||0)+1;
  const mainNo=Object.entries(counts).sort((a,b)=>b[1]-a[1])[0][0];
  for(const r of rooms){const no=r.name.match(/(\d+)\s*[號号]單位/)?.[1];if(no&&no!==mainNo)r.scope='other';}}
 const aspect=imageSpace&&finiteHome(raw.imageAspect)?Math.min(5,Math.max(.2,raw.imageAspect)):1;
 const unitRooms0=rooms.filter(r=>r.scope!=='other');
 const imageFrame=imageSpace&&unitRooms0.length?(()=>{const x=Math.min(...unitRooms0.map(r=>r.rect.x)),y=Math.min(...unitRooms0.map(r=>r.rect.y));return {x,y,w:Math.max(...unitRooms0.map(r=>r.rect.x+r.rect.w))-x,h:Math.max(...unitRooms0.map(r=>r.rect.y+r.rect.h))-y};})():null;
 for(const r of rooms){r.rect={x:r.rect.x*aspect,y:r.rect.y,w:r.rect.w*aspect,h:r.rect.h};r.polygon=r.polygon.map(pt=>[pt[0]*aspect,pt[1]]);for(const f of r.furniture){f.bbox={x:f.bbox.x*aspect,y:f.bbox.y,w:f.bbox.w*aspect,h:f.bbox.h};}}
 const left=Math.min(...rooms.map(r=>r.rect.x)),top=Math.min(...rooms.map(r=>r.rect.y)),right=Math.max(...rooms.map(r=>r.rect.x+r.rect.w)),bottom=Math.max(...rooms.map(r=>r.rect.y+r.rect.h));const span=Math.max(right-left,bottom-top)||1,unit=1000/span,frameW=(right-left)*unit,frameH=(bottom-top)*unit,offX=(1000-frameW)/2,offY=(1000-frameH)/2;for(const r of rooms){r.rect={x:Math.max(0,(r.rect.x-left)*unit+offX),y:Math.max(0,(r.rect.y-top)*unit+offY),w:r.rect.w*unit,h:r.rect.h*unit};r.polygon=r.polygon.map(pt=>[Math.round(((pt[0]-left)*unit+offX)*10)/10,Math.round(((pt[1]-top)*unit+offY)*10)/10]);for(const f of r.furniture){f.bbox={x:(f.bbox.x-left)*unit+offX,y:(f.bbox.y-top)*unit+offY,w:f.bbox.w*unit,h:f.bbox.h*unit};}}
 const snapDiag=snapSharedEdges(rooms);const read=readPlanDimensions(raw.dimensions),dg=Object.values(read.dimensions).some(Array.isArray)?read.dimensions:null,
 scale={width:read.width,depth:read.depth,basis:'unknown'};
 const scaleWarnings=[];
 // 模型自報 dimensioned 但無對邊尺寸鏈佐證：一律降 unknown（局部鏈求和
 // 冒充總尺寸比 unknown 更危險，使用者可能直接採用）。
 if(raw.scale?.basis==='dimensioned'&&(finiteHome(raw.scale?.width)||finiteHome(raw.scale?.depth))&&!scale.width&&!scale.depth)
  scaleWarnings.push('圖上尺寸未有完整外框尺寸鏈佐證（對邊兩條鏈齊全且吻合），已降為未知尺度；局部尺寸鏈讀值保留在下方供核對，請填入全屋實際長寬。');
 // 長寬比與房間外框比例明顯不符：至少一軸是局部鏈，兩軸一併降級。
 if(scale.width&&scale.depth){
  const frameRatio=(right-left)/Math.max(1,bottom-top),scaleRatio=scale.width/scale.depth;
  if(Math.abs(scaleRatio-frameRatio)/frameRatio>.22){scaleWarnings.push('尺寸讀值長寬比與房間外框比例不符（'+scale.width.toFixed(2)+'×'+scale.depth.toFixed(2)+'m），疑似局部尺寸鏈，已降為未知尺度，請填入全屋實際長寬。');scale.width=null;scale.depth=null;}
 }
 // 單軸時推算另一軸：細到不像住宅（局部鏈冒充）就降級。
 if(scale.width&&!scale.depth&&scale.width*(bottom-top)/Math.max(1,right-left)<2.4){scaleWarnings.push('寬度讀值 '+scale.width.toFixed(2)+'m 推算深度不足 2.4m，疑似局部尺寸鏈，已降為未知尺度。');scale.width=null;}
 if(scale.depth&&!scale.width&&scale.depth*(right-left)/Math.max(1,bottom-top)<2.4){scaleWarnings.push('深度讀值 '+scale.depth.toFixed(2)+'m 推算寬度不足 2.4m，疑似局部尺寸鏈，已降為未知尺度。');scale.depth=null;}
 if(scale.width||scale.depth)scale.basis='dimensioned';const relationWarnings=(()=>{
  const out=[];
  if(rooms.length<2)return out;
  const xs=rooms.flatMap(r=>[r.rect.x,r.rect.x+r.rect.w]),ys=rooms.flatMap(r=>[r.rect.y,r.rect.y+r.rect.h]);
  const span=Math.max(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys),1),tol=span*.06;
  const near=(a,b)=>{const dx=Math.max(a.rect.x-(b.rect.x+b.rect.w),b.rect.x-(a.rect.x+a.rect.w),0),dz=Math.max(a.rect.y-(b.rect.y+b.rect.h),b.rect.y-(a.rect.y+a.rect.h),0);return Math.hypot(dx,dz)<=tol;};
  for(const room of rooms){
    for(const link of room.adjacent||[]){
      const target=rooms.find(r=>r.name===link.to)||rooms.find(r=>r.name.startsWith(link.to.slice(0,3)));
      if(!target){out.push('「'+room.name+'」說跟「'+link.to+'」共牆，但沒有這間房。');continue;}
      if(!near(room,target))out.push('「'+room.name+'」與「'+link.to+'」的矩形沒有相接（相差超過 '+Math.round(tol/10)/100+' m），AI 描述的相鄰關係與矩形不一致，需以關係為準重解。');
    }
  }
  return out.slice(0,6);
})();
const shrunkRects=shrinkOverlappingRects(rooms);
 for(const room of rooms)alignPolygonToRect(room);
const mergeWarnings=[...mergeSameNameRooms(rooms),...mergeOpenPlanRooms(rooms),...(shrunkRects.length?['以下房間的矩形與鄰房重疊（包入鄰房），已自動收縮侵入邊，請對照原圖核對：'+shrunkRects.join('、')+'。']:[])];
 return {format:'domira.floorplan-analysis.v1',rooms,scale,dimensions:dg,dimensionConflicts:read.conflicts,frame:{w:right-left,h:bottom-top},imageFrame,coordinateSpace:imageSpace?'image':'frame',imageAspect:aspect,geometry:{snappedEdges:snapDiag.snappedEdges,maxShift:snapDiag.maxShift},summary:String(raw.summary||'請逐間核對 AI 辨識結果。').slice(0,500),printedAreasVisible:raw.printedAreasVisible===true?true:raw.printedAreasVisible===false?false:rooms.some(r=>r.area_sqm>0),warnings:[...(Array.isArray(raw.warnings)?raw.warnings:[]),...scaleWarnings,...(rooms.some(r=>r.scope==='other')?['鄰戶／公共／設備空間（'+rooms.filter(r=>r.scope==='other').map(r=>r.name).join('、')+'）已歸為非主體單位，復核頁預設不勾選，可按需要勾回。']:[]),...mergeWarnings,...relationWarnings,...(snapDiag.snappedEdges?['已把 '+snapDiag.snappedEdges+' 條相鄰房間共邊吸附對齊（最大移動 '+snapDiag.maxShift+'/1000），請對照原圖核對。']:[])].slice(0,12).map(s=>String(s).slice(0,200)),model:'deepseek-flash',engine:'remote-vision'};}
function resolveOverlaps(home){const rooms=home.rooms,hw=home.width/2,hd=home.depth/2,start=new Map(rooms.map(r=>[r.id,{x:r.x,z:r.z}]));for(let iter=0;iter<200;iter++){let worst=0;for(let i=0;i<rooms.length;i++)for(let j=i+1;j<rooms.length;j++){const a=rooms[i],b=rooms[j],ox=(a.width+b.width)/2-Math.abs(a.x-b.x),oz=(a.depth+b.depth)/2-Math.abs(a.z-b.z);if(ox<=.001||oz<=.001)continue;const s0=start.get(a.id),s1=start.get(b.id);if(s0&&(Math.abs(a.x-s0.x)>1||Math.abs(a.z-s0.z)>1))continue;if(s1&&(Math.abs(b.x-s1.x)>1||Math.abs(b.z-s1.z)>1))continue;if(Math.min(ox,oz)>.5)continue;worst=Math.max(worst,Math.min(ox,oz));const push=.6;if(ox<=oz){const s=(ox/2+.005)*push*(a.x>=b.x?1:-1);a.x+=s;b.x-=s;}else{const s=(oz/2+.005)*push*(a.z>=b.z?1:-1);a.z+=s;b.z-=s;}}for(const r of rooms){r.x=Math.min(hw-r.width/2,Math.max(-hw+r.width/2,r.x));r.z=Math.min(hd-r.depth/2,Math.max(-hd+r.depth/2,r.z));}if(worst<.01)break;}for(const r of rooms){r.x=roundHome(r.x);r.z=roundHome(r.z);}return home;}
export function homeFromAnalysis(analysis,width,depth,height=2.7,strict=true,options={}){const a=validatePlanAnalysis(analysis);const fu=1000/Math.max(a.frame?.w||1000,a.frame?.h||1000),FW=(a.frame?.w||1000)*fu,FH=(a.frame?.h||1000)*fu,OX=(1000-FW)/2,OY=(1000-FH)/2;const rooms=a.rooms.map(r=>({id:r.id,name:r.name,kind:r.kind,purpose:['bedroom','dining','work'].includes(r.kind)?r.kind:'living',x:roundHome(((r.rect.x+r.rect.w/2-OX)/FW-.5)*width),z:roundHome(((r.rect.y+r.rect.h/2-OY)/FH-.5)*depth),width:roundHome(r.rect.w/FW*width),depth:roundHome(r.rect.h/FH*depth),height:Number(height),confidence:r.confidence,notes:r.notes,openings:r.openings,adjacent:r.adjacent||[],area_sqm:r.area_sqm,scope:r.scope||'unit',excluded:r.scope==='other',polygon:(Array.isArray(r.polygon)&&r.polygon.length>=3?r.polygon.map(pt=>[roundHome((pt[0]-(r.rect.x+r.rect.w/2))/FW*width),roundHome((pt[1]-(r.rect.y+r.rect.h/2))/FH*depth)]):[]),items:[]}));const home={format:'domira.home.v1',width:Number(width),depth:Number(depth),height:Number(height),source:'ai-floorplan',model:analysis.model||'deepseek-flash',scaleConfirmed:true,summary:a.summary,warnings:[...(a.warnings||[])],rooms};const stages=options.stages||['overlap','area','separate'];
 const onStage=st=>stages.includes(st);
 const autofilled=autofillDoors(rooms);
 let corrected=0;if(options.correctArea!==false){if(onStage('overlap'))resolveOverlaps(home);if(onStage('dimsnap'))snapToDimensionLines(home,a.dimensions);if(onStage('sharedsnap'))snapSharedWalls(home);if(onStage('overlap'))resolveOverlaps(home);const byId=onStage('area')?new Map(a.rooms.map(r=>[r.id,r])):new Map(),areaSkipped=[];for(const room of rooms){const target=byId.get(room.id)?.area_sqm;if(!target||target<=0)continue;const polyArea=Array.isArray(room.polygon)&&room.polygon.length>=3?polygonAreaAbs(room.polygon):0;const rectArea=polyArea>0?polyArea:room.width*room.depth,err=Math.abs(rectArea-target)/target;if(err<=.08)continue;if(err>.25&&!['bathroom','kitchen','hall'].includes(room.kind)){areaSkipped.push(room.name);continue;}const ratio=Math.min(1.35,Math.max(.55,Math.sqrt(target/rectArea)));room.width=roundHome(room.width*ratio);room.depth=roundHome(room.depth*ratio);if(Array.isArray(room.polygon))room.polygon=room.polygon.map(pt=>[roundHome(pt[0]*ratio),roundHome(pt[1]*ratio)]);corrected++;}if(autofilled.length)home.warnings.push('以下房間原本沒有門，已依相鄰關係自動補上一道（位置在該牆 40% 處，可用門編輯器調整）：'+autofilled.join('、')+'。');
  if(areaSkipped.length)home.warnings.push('以下房間的矩形面積與圖上標註差超過 25%，已保留矩形尺寸（rect 可能含牆體或走道，硬縮會破壞相鄰關係），請人工核對：'+areaSkipped.join('、')+'。');
  if(corrected){if(onStage('overlap'))resolveOverlaps(home);if(onStage('sharedsnap'))snapSharedWalls(home);if(onStage('overlap'))resolveOverlaps(home);home.warnings.push('已用圖上標註面積校正 '+corrected+' 間房的尺寸（面積優先於 rect 比例，個別牆線可能偏移）；因標註面積是淨面積、牆體未計入，嚴格重疊檢查已跳過。');}}if(onStage('topology'))solveTopology(rooms,home);
 if(onStage('grid'))solveGrid(rooms,home);
 if(onStage('slices'))solveSlices(rooms,home);
 home.warnings.push(...auditDraftRooms(rooms));const shrunkRooms=onStage('separate')?forceSeparate(home):[];if(shrunkRooms.length)home.warnings.push('以下房間與其他房間重疊，已自動縮小以保證可以生成：'+shrunkRooms.join('、')+'。請對照原圖核對尺寸。');return strict&&!corrected?validateHome(home):home;}
export function validateHome(home){if(!home||home.format!=='domira.home.v1'||!['width','depth','height'].every(k=>finiteHome(home[k])&&home[k]>=(k==='height'?2:2)&&home[k]<=(k==='height'?6:40))||!Array.isArray(home.rooms)||!home.rooms.length||home.rooms.length>20)throw new Error('全屋長寬需為 2–40m、層高 2–6m，並包含 1–20 個空間。');const ids=new Set(),itemIds=new Set();let count=0;for(const r of home.rooms){if(typeof r.id!=='string'||ids.has(r.id))throw new Error('房間識別碼重複。');ids.add(r.id);if(!['x','z','width','depth','height'].every(k=>finiteHome(r[k]))||r.width<.6||r.depth<.6||r.width>20||r.depth>20||r.height<2||r.height>6||(Array.isArray(r.polygon)&&r.polygon.length>=3?r.polygon.some(q=>Math.abs(r.x+q[0])>home.width/2+.03||Math.abs(r.z+q[1])>home.depth/2+.03):(Math.abs(r.x)+r.width/2>home.width/2+.03||Math.abs(r.z)+r.depth/2>home.depth/2+.03)))throw new Error((r.name||'房間')+' 的尺寸或位置超出全屋範圍；單間長寬需為 0.6–20m。');r.name=String(r.name||'未命名空間').slice(0,40);r.kind=HOME_KINDS[r.kind]?r.kind:'other';r.purpose=['living','reading','social','bedroom','work','dining'].includes(r.purpose)?r.purpose:'living';r.openings=(r.openings||[]).filter(o=>['top','right','bottom','left'].includes(o.edge)&&['door','window'].includes(o.kind)&&finiteHome(o.offset)&&finiteHome(o.width)&&o.offset>=0&&o.width>=.03&&o.offset+o.width<=1.001).slice(0,12);if(!Array.isArray(r.items)||r.items.length>50)throw new Error('單間家具不得超過 50 件。');for(const i of r.items){if(!CATALOG[i.type]||typeof i.id!=='string'||itemIds.has(i.id)||!['x','z','rotation','w','d','h'].every(k=>finiteHome(i[k]))||!['w','d','h'].every(k=>i[k]>0&&i[k]<15))throw new Error('全屋家具格式不正確或識別碼重複。');const b=itemBounds(i);if(Math.abs(i.x)+b.w/2>r.width/2+.05||Math.abs(i.z)+b.d/2>r.depth/2+.05)throw new Error('家具超出所屬房間。');itemIds.add(i.id);count++;}}if(count>120)throw new Error('全屋最多保留 120 件家具。');for(let i=0;i<home.rooms.length;i++)for(let j=i+1;j<home.rooms.length;j++){const a=home.rooms[i],b=home.rooms[j],x=(a.width+b.width)/2-Math.abs(a.x-b.x),z=(a.depth+b.depth)/2-Math.abs(a.z-b.z);const bothPoly=Array.isArray(a.polygon)&&a.polygon.length>=3&&Array.isArray(b.polygon)&&b.polygon.length>=3;if(!bothPoly&&x>.04&&z>.04)throw new Error(a.name+' 與 '+b.name+' 重疊，請核對房間座標及尺寸。');}return home;}
export function homeRoomData(room){return {width:room.width,depth:room.depth,height:room.height,source:'floorplan-room',units:'m',coordinateSystem:'right-handed-y-up',planRoom:{name:room.name,kind:room.kind,openings:room.openings,...(room.polygon?{polygon:room.polygon.map(p=>[...p])}:{})}};}
export function syncHomeProject(project){if(!project.home)return;const active=project.home.rooms.find(r=>r.id===project.activeRoomId);if(!active)throw new Error('找不到目前房間。');active.items=project.items;active.style=project.style;active.purpose=project.purpose;active.furnitureAdvice=project.furnitureAdvice||null;active.layoutDescription=project.layoutDescription||null;active.engine=project.engine||'local-rules';}
export function homeItems(project,world=false){if(!project.home)return project.items;return project.home.rooms.flatMap(r=>(r.id===project.activeRoomId?project.items:r.items).map(i=>({...i,...(world?{x:i.x+r.x,z:i.z+r.z}:{}),roomId:r.id,roomName:r.name})));}
export function planWalls(home){const lines=new Map();for(const room of home.rooms){if(Array.isArray(room.polygon)&&room.polygon.length>=3)continue;const x=room.x-room.width/2,z=room.z-room.depth/2;for(const edge of ['top','bottom','left','right']){if((room.adjacent||[]).some(a=>a.edge===edge&&a.wall===false))continue;const axis=['top','bottom'].includes(edge)?'x':'z',coordinate=axis==='x'?z+(edge==='bottom'?room.depth:0):x+(edge==='right'?room.width:0),start=axis==='x'?x:z,length=axis==='x'?room.width:room.depth,key=axis+':'+Math.round(coordinate*100),openings=room.openings.filter(o=>o.edge===edge).map(o=>({start:start+o.offset*length,end:start+(o.offset+o.width)*length,kind:o.kind}));if(!lines.has(key))lines.set(key,{axis,coordinate,edges:[]});lines.get(key).edges.push({start,end:start+length,height:room.height,openings});}}
 const segments=[];for(const {axis,coordinate,edges} of lines.values()){const cuts=[...new Set(edges.flatMap(e=>[e.start,e.end,...e.openings.flatMap(o=>[o.start,o.end])]).map(n=>Math.round(n*1000)/1000))].sort((a,b)=>a-b);for(let i=1;i<cuts.length;i++){const start=cuts[i-1],end=cuts[i],middle=(start+end)/2,cover=edges.filter(e=>middle>=e.start-.001&&middle<=e.end+.001);if(!cover.length||end-start<.015)continue;const openings=cover.flatMap(e=>e.openings).filter(o=>middle>=o.start&&middle<=o.end),kind=openings.some(o=>o.kind==='door')?'door':openings.length?'window':'wall';segments.push({axis,x:axis==='x'?middle:coordinate,z:axis==='z'?middle:coordinate,length:end-start,height:Math.max(...cover.map(e=>e.height)),kind});}}return mergeNearbyWalls(segments);}
// 墙的 SVG：墙块按门窗切洞后画实体（过梁在平面不填洞），残段按真实
// 厚度画线，护栏虚线半高。外墙/内墙/新砌墙以色分（2026-12-29）。
export const WALL_KIND_COLORS={exterior:'#e6dfd0',interior:'#c3cec0',masonry:'#d9a86c',wall:'#d5ddd4'};
function wallBlocksSVG(home,ox,oy,scale){
 const gx=x=>(ox+(x+home.width/2)*scale).toFixed(1);
 const gy=y=>(oy+(y+home.depth/2)*scale).toFixed(1);
 const b=home.walls?.blocks;
 const contours=home.walls?.contours;
 if(Array.isArray(contours)&&contours.length){
  // evenodd 保留房间空洞；使用同一份轮廓才能让 2D 与 3D 不再各自近似。
  return contours.map(s=>`<path data-wall="contour" fill="#d5ddd4" fill-rule="evenodd" d="${[s.outer,...(s.holes||[])].map(r=>r.map(([x,y],i)=>`${i?'L':'M'}${gx(x)},${gy(y)}`).join(' ')+' Z').join(' ')}"/>`).join('');
 }
 const out=[];
 if(Array.isArray(b)&&b.length){
  for(const w of b){
   const fill=WALL_KIND_COLORS[w.kind]||WALL_KIND_COLORS.wall;
   const parts=cutWallBlock(w,home.doors||[],home.windows||[],home.height||2.7);
   for(const part of parts.solids){
    if(part.kind==='lintel')continue; // plan view: opening stays open
    out.push(`<rect data-wall="${w.kind||'wall'}" x="${gx(part.x0)}" y="${gy(part.y0)}" width="${Math.max(1,(part.x1-part.x0)*scale).toFixed(1)}" height="${Math.max(1,(part.y1-part.y0)*scale).toFixed(1)}" fill="${fill}"/>`);
   }
  }
 }
 for(const seg of home.walls?.segments||[]){
  const stroke=WALL_KIND_COLORS[seg.kind]||WALL_KIND_COLORS.wall;
  out.push(`<line data-wall="${seg.kind||'wall'}" x1="${gx(seg.x1)}" y1="${gy(seg.z1)}" x2="${gx(seg.x2)}" y2="${gy(seg.z2)}" stroke="${stroke}" stroke-width="${Math.max(2,(seg.thickness||.12)*scale).toFixed(1)}" stroke-linecap="square"/>`);
 }
 for(const seg of home.walls?.railings||[]){
  out.push(`<line data-wall="railing" x1="${gx(seg.x1)}" y1="${gy(seg.z1)}" x2="${gx(seg.x2)}" y2="${gy(seg.z2)}" stroke="#6fb3a8" stroke-width="3" stroke-dasharray="7 4" stroke-linecap="round"/>`);
 }
 if(out.length)return out.join('');
 for(const w of home.walls?.h||[]) out.push(`<line x1="${gx(w.x0)}" y1="${gy(w.z)}" x2="${gx(w.x1)}" y2="${gy(w.z)}" stroke="#d5ddd4" stroke-width="3" stroke-linecap="round"/>`);
 for(const w of home.walls?.v||[]) out.push(`<line x1="${gx(w.x)}" y1="${gy(w.z0)}" x2="${gx(w.x)}" y2="${gy(w.z1)}" stroke="#d5ddd4" stroke-width="3" stroke-linecap="round"/>`);
 return out.join('');
}

// 门的平面符号：平开门画门扇（开启位）+ 开启弧，推拉门画错开扇片+轨道，
// 开放洞口虚线。悬停标题给出连接房间/净宽/类型。
function doorsSVG(home,ox,oy,scale,safe){
 const gx=x=>ox+(x+home.width/2)*scale, gy=z=>oy+(z+home.depth/2)*scale;
 const roomName=id=>home.rooms.find(r=>r.id===id)?.name||'室外／未分割';
 const typeName={swing:'平開門',sliding:'推拉門',opening:'開放洞口'};
 return (home.doors||[]).map(d=>{
  if(d.oblique)return '<polygon data-opening="door" points="'+d.oblique.map(([x,z])=>[gx(x).toFixed(1),gy(z).toFixed(1)].join(',')).join(' ')+'" fill="#d2b77f"/>';
  const title=safe(`${typeName[d.doorType]||'門'} · 淨寬 ${(d.width_m||Math.max(d.w,d.d)).toFixed(2)} m${d.connectsRoomIds?` · ${d.connectsRoomIds.map(roomName).join(' ↔ ')}`:''}`);
  const parts=[`<title>${title}</title>`];
  if(d.doorType==='sliding'||d.panelCount){
   const panels=Math.max(2,d.panelCount||2),along=d.horizontal?d.w:d.d,pw=along/panels;
   for(let i=0;i<panels;i++){
    const off=-along/2+pw*(i+.5),side=(i%2?1:-1)*.04;
    const cx=d.horizontal?d.x+off:d.x+side,cz=d.horizontal?d.z+side:d.z+off;
    parts.push(`<rect data-door-panel x="${(gx(cx)-(d.horizontal?pw:.05)*scale/2).toFixed(1)}" y="${(gy(cz)-(d.horizontal?.05:pw)*scale/2).toFixed(1)}" width="${Math.max(2,(d.horizontal?pw:.05)*scale).toFixed(1)}" height="${Math.max(2,(d.horizontal?.05:pw)*scale).toFixed(1)}" fill="#d2b77f" opacity=".9"/>`);
   }
   parts.push(`<line data-door-track x1="${gx(d.horizontal?d.x-along/2:d.x).toFixed(1)}" y1="${gy(d.horizontal?d.z:d.z-along/2).toFixed(1)}" x2="${gx(d.horizontal?d.x+along/2:d.x).toFixed(1)}" y2="${gy(d.horizontal?d.z:d.z+along/2).toFixed(1)}" stroke="#d2b77f" stroke-width="1.5" stroke-dasharray="3 3"/>`);
  }else if(d.leaves?.length){
   for(const leaf of d.leaves){
    const [hx,hz]=leaf.hinge,r=leaf.radius_m;
    const pt=deg=>[gx(hx+r*Math.cos(deg*Math.PI/180)),gy(hz+r*Math.sin(deg*Math.PI/180))];
    const closed=pt(leaf.closedDeg),open=pt(leaf.openDeg);
    let sweep=((leaf.openDeg-leaf.closedDeg)%360+360)%360;if(sweep>180)sweep-=360;
    parts.push(`<path data-door-arc d="M${closed[0].toFixed(1)},${closed[1].toFixed(1)} A${(r*scale).toFixed(1)},${(r*scale).toFixed(1)} 0 0 ${sweep>0?1:0} ${open[0].toFixed(1)},${open[1].toFixed(1)}" fill="none" stroke="#d2b77f" stroke-width="1.5" opacity=".8"/>`);
    parts.push(`<line data-door-leaf x1="${gx(hx).toFixed(1)}" y1="${gy(hz).toFixed(1)}" x2="${open[0].toFixed(1)}" y2="${open[1].toFixed(1)}" stroke="#d2b77f" stroke-width="3.5" stroke-linecap="round"/>`);
   }
  }else{
   const dcx=gx(d.x),dcy=gy(d.z);
   parts.push(`<rect x="${(dcx-d.w*scale/2).toFixed(1)}" y="${(dcy-d.d*scale/2).toFixed(1)}" width="${Math.max(2,d.w*scale).toFixed(1)}" height="${Math.max(2,d.d*scale).toFixed(1)}" fill="#d2b77f" opacity=".85" ${d.doorType==='opening'?'stroke="#d2b77f" stroke-dasharray="4 3" fill-opacity=".25"':''}/>`);
  }
  return `<g data-opening="door" data-door-type="${d.doorType||'swing'}">${parts.join('')}</g>`;
 }).join('');
}

function stairsSVG(home,ox,oy,scale){
 return (home.stairs||[]).flatMap(s=>s.disabled?[]:stairLayout(home,s)?.parts||[]).map(p=>{
  const x=ox+(p.x+(home.width-p.w)/2)*scale,y=oy+(p.z+(home.depth-p.d)/2)*scale;
  return `<rect data-stair="${p.kind}" x="${x}" y="${y}" width="${p.w*scale}" height="${p.d*scale}" fill="#b4875d" stroke="#664b34"/>`;
 }).join('');
}
export function homePlanSVG(home,{overlay}={}){const width=900,scale=780/Math.max(home.width,home.depth),w=home.width*scale,h=home.depth*scale,ox=(width-w)/2,oy=65;const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${h+140}" viewBox="0 0 900 ${h+140}" role="img" aria-label="全屋平面圖"><rect width="100%" height="100%" fill="#10171b"/><text x="50" y="32" fill="#d1e4d7" font-size="17" font-family="sans-serif">DOMIRA / ${home.rooms.length} 個空間 · ${home.width.toFixed(2)} × ${home.depth.toFixed(2)} m</text>${home.rooms.map(r=>{const fill=HOME_COLORS[r.kind]||HOME_COLORS.other;if(Array.isArray(r.polygon)&&r.polygon.length>=3){const pts=r.polygon.map(pt=>`${(ox+(r.x+pt[0]+home.width/2)*scale).toFixed(1)},${(oy+(r.z+pt[1]+home.depth/2)*scale).toFixed(1)}`).join(' ');return `<polygon points="${pts}" fill="${fill}" opacity=".24" stroke="#d5ddd4" stroke-width="2" stroke-linejoin="round"/>`;}return `<rect x="${ox+(r.x-r.width/2+home.width/2)*scale}" y="${oy+(r.z-r.depth/2+home.depth/2)*scale}" width="${r.width*scale}" height="${r.depth*scale}" fill="${fill}" opacity=".24"/>`;}).join('')}${planWalls(home).map(s=>{const x=ox+(s.x+home.width/2)*scale,y=oy+(s.z+home.depth/2)*scale,half=s.length*scale/2;return `<line x1="${s.axis==='x'?x-half:x}" x2="${s.axis==='x'?x+half:x}" y1="${s.axis==='z'?y-half:y}" y2="${s.axis==='z'?y+half:y}" stroke="${s.kind==='door'?'#d2b77f':s.kind==='window'?'#7eafbf':'#d5ddd4'}" stroke-width="${s.kind==='wall'?3:2}" ${s.kind==='door'?'stroke-dasharray="4 5"':''}/>`;}).join('')}${wallBlocksSVG(home,ox,oy,scale)}${(home.walls?.contours?.length?[]:home.walls?.v||[]).map(w=>`<line x1="${(ox+(w.x+home.width/2)*scale).toFixed(1)}" y1="${(oy+(w.z0+home.depth/2)*scale).toFixed(1)}" x2="${(ox+(w.x+home.width/2)*scale).toFixed(1)}" y2="${(oy+(w.z1+home.depth/2)*scale).toFixed(1)}" stroke="#d5ddd4" stroke-width="3" stroke-linecap="round"/>`).join('')}${doorsSVG(home,ox,oy,scale,safe)}${homeWindowsSVG(home,ox,oy,scale)}${home.rooms.flatMap(r=>(r.items||[]).map(i=>{const color=/^#[0-9a-f]{6}$/i.test(i.color||'')?i.color:'#8fa68f';return `<g transform="translate(${ox+(r.x+i.x+home.width/2)*scale} ${oy+(r.z+i.z+home.depth/2)*scale}) rotate(${i.rotation})"><rect x="${-i.w*scale/2}" y="${-i.d*scale/2}" width="${i.w*scale}" height="${i.d*scale}" rx="3" fill="${color}" fill-opacity="${i.type==='rug'?.2:.7}" stroke="#d0e1d8" stroke-opacity=".4"/><title>${safe(i.name||i.type)}</title></g>`;})).join('')}${stairsSVG(home,ox,oy,scale)}${overlay?.(([x,z])=>[ox+(x+home.width/2)*scale,oy+(z+home.depth/2)*scale])||''}${home.rooms.map(r=>`<text x="${ox+(r.x+home.width/2)*scale}" y="${oy+(r.z+home.depth/2)*scale-4}" text-anchor="middle" fill="#fff" stroke="#10171b" stroke-width="3" paint-order="stroke" font-size="${Math.min(30,Math.round(r.width*scale/Math.max(2,[...r.name].length)),Math.round(r.depth*scale/3))}" font-weight="700" font-family="sans-serif">${safe(r.name)}<tspan x="${ox+(r.x+home.width/2)*scale}" dy="25" font-size="${Math.min(21,Math.round(r.width*scale/8),Math.round(r.depth*scale/4))}" fill="#e4eee7">${r.width.toFixed(2)} × ${r.depth.toFixed(2)} m</tspan></text>`).join('')}<text x="50" y="${h+115}" fill="#a7bbae" font-size="11" font-family="sans-serif">${home.source==='care-manual'?'手動配置':home.walls?.contours?.length?'原圖輪廓':'AI 矩形近似'} · 金色為門扇與開啟弧 / 藍線為窗 / 橙色為新砌牆 / 青色虛線為護欄 · 需實測核對，非施工圖</text></svg>`;}

// ── 房間相鄰圖：方向 3 的前置 ──────────────────────────────────────────
// 為什麼必須先做這個：openings 只記錄「哪面牆有門」，不知道門通往哪一間房。
// 所以「床 → 門 → 走廊 → 廁所」這種跨房路線，之前根本無從檢查，只能檢查單一門寬。
// 判定規則：兩間房共享一段邊界（重疊 > 0.3 m），且門正好落在共享段上，才算相通。
export function buildRoomGraph(home){
 const rooms=(home&&home.rooms)||[],tol=.03;
 const L=r=>r.x-r.width/2,R=r=>r.x+r.width/2,T=r=>r.z-r.depth/2,B=r=>r.z+r.depth/2;
 // 門的世界座標區間：edge 起點 + offset×邊長。寬度換算成公尺（offset/width 都是 0–1 的比例）。
 const doorsOn=(room,edge,lo,hi)=>{
  const horizontal=['top','bottom'].includes(edge),len=horizontal?room.width:room.depth,start=horizontal?L(room):T(room);
  return (room.openings||[]).filter(o=>o.edge===edge&&o.kind==='door').map(o=>{
   const a=start+o.offset*len,b=a+o.width*len;
   return {width:Math.round(o.width*len*100)/100,from:a,to:b};
  }).filter(d=>Math.min(d.to,hi)-Math.max(d.from,lo)>.05);
 };
 const edges=[];
 for(let i=0;i<rooms.length;i++)for(let j=i+1;j<rooms.length;j++){
  const a=rooms[i],b=rooms[j],pairs=[];
  if(Math.abs(B(a)-T(b))<=tol)pairs.push(['bottom','top']);
  if(Math.abs(T(a)-B(b))<=tol)pairs.push(['top','bottom']);
  if(Math.abs(R(a)-L(b))<=tol)pairs.push(['right','left']);
  if(Math.abs(L(a)-R(b))<=tol)pairs.push(['left','right']);
  for(const [edgeA,edgeB] of pairs){
   const axis=['top','bottom'].includes(edgeA)?'x':'z';
   const lo=axis==='x'?Math.max(L(a),L(b)):Math.max(T(a),T(b));
   const hi=axis==='x'?Math.min(R(a),R(b)):Math.min(B(a),B(b));
   if(hi-lo<=.3)continue;
   const found=[...doorsOn(a,edgeA,lo,hi),...doorsOn(b,edgeB,lo,hi)];
   // 同一道門會在共享牆兩側各記一次；起點相同、寬度相近的視為同一扇。
   const unique=found.filter((d,k)=>found.findIndex(e=>Math.abs(e.from-d.from)<.06&&Math.abs(e.width-d.width)<.06)===k);
   if(!unique.length)continue;
   const door=unique.reduce((m,d)=>d.width<m.width?d:m);
   edges.push({a:a.id,b:b.id,shared:{axis,lo:Math.round(lo*100)/100,hi:Math.round(hi*100)/100,length:Math.round((hi-lo)*100)/100},door:{width:door.width,from:Math.round(door.from*100)/100,to:Math.round(door.to*100)/100},doors:unique.map(d=>({width:d.width,from:Math.round(d.from*100)/100,to:Math.round(d.to*100)/100}))});
  }
 }
 return {nodes:rooms.map(r=>({id:r.id,name:r.name,kind:r.kind})),edges};
}

// 夜間動線：睡房 →（有門相連的房間）→ 浴室。只回答「走得通嗎、門夠寬嗎、每間房淨寬夠不夠」，
// 不假裝知道床邊到門的實際步距——那需要家具與門的連線距離，現在只有房間矩形。
export function nightRoute(home,{mobility='standard'}={}){
 const rooms=(home&&home.rooms)||[],byId=new Map(rooms.map(r=>[r.id,r]));
 const start=rooms.find(r=>r.kind==='bedroom'),goals=rooms.filter(r=>r.kind==='bathroom');
 if(!start)return {ok:false,status:'unavailable',detail:'全屋沒有睡房，夜間路線沒有起點。'};
 if(!goals.length)return {ok:false,status:'unavailable',detail:'全屋沒有浴室，夜間路線沒有終點。'};
 const graph=buildRoomGraph(home),adj=new Map();
 for(const e of graph.edges){if(!adj.has(e.a))adj.set(e.a,[]);if(!adj.has(e.b))adj.set(e.b,[]);adj.get(e.a).push(e);adj.get(e.b).push(e);}
 // BFS：無權圖，房間數最多 12，不需要 Dijkstra。
 const prev=new Map(),queue=[start.id],seen=new Set([start.id]),goalIds=new Set(goals.map(g=>g.id));
 let target=null;
 while(queue.length&&!target){
  const id=queue.shift();
  for(const e of adj.get(id)||[]){
   const next=e.a===id?e.b:e.a;
   if(seen.has(next))continue;
   seen.add(next);prev.set(next,{from:id,edge:e});
   if(goalIds.has(next)){target=next;break;}
   queue.push(next);
  }
 }
 if(!target)return {ok:false,status:'warn',detail:'睡房與浴室之間找不到有門相連的路徑——平面圖上兩間房沒有共享一段帶門的牆，可能中間隔著沒標門的空間。'};
 const path=[];
 for(let cur=target;cur;cur=(prev.get(cur)||{}).from)path.unshift(cur);
 const doorMin=mobility==='wheelchair'?.85:.8,runNeed=mobility==='wheelchair'?1.05:.6;
 const roomInfo=path.map(id=>{
  const r=byId.get(id),m=clearanceMetrics(r.items||[],r);
  return {id,name:r.name,kind:r.kind,run:m.run,square:m.square,need:runNeed,status:m.run>=runNeed?'pass':'warn'};
 });
 const doorInfo=[];
 for(let i=1;i<path.length;i++){
  const e=(prev.get(path[i])||{}).edge,w=e?e.door.width:0;
  doorInfo.push({from:byId.get(path[i-1]).name,to:byId.get(path[i]).name,width:w,min:doorMin,status:w>=doorMin?'pass':'warn'});
 }
 const startRoom=byId.get(path[0]);
 const nightKit={hasWardrobe:!!(startRoom.items||[]).find(i=>i.type==='wardrobe'),detail:startRoom.items&&startRoom.items.find(i=>i.type==='wardrobe')?'睡房有衣櫃，取衣不必離開房間。':'睡房沒有衣櫃，夜間取衣要走到別的房間。'};
 const bad=roomInfo.filter(r=>r.status==='warn').length+doorInfo.filter(d=>d.status==='warn').length;
 return {ok:true,status:bad?'warn':'pass',rooms:roomInfo,doors:doorInfo,path:path.map(id=>byId.get(id).name),mobility,doorMin,runNeed,nightKit,detail:`${path.map(id=>byId.get(id).name).join(' → ')}（${path.length-1} 道門，最窄 ${Math.min(...doorInfo.map(d=>d.width)).toFixed(2)} m）`};
}


// 同名切塊合併：AI 依「非矩形就切塊」的規則，會把 L 形客廳切成兩塊並給同樣的名字。
// 這裡把「同名且互相接觸」的切塊用外框合併回一間；兩個同名但不相鄰的房間（例如兩個衛生間）不會被併。
// 合併後門窗的相對座標失效，所以清空 openings 並在 notes 說明——寧可留白，也不給錯的門位。
function mergeSameNameRooms(rooms){
 const warnings=[];
 if(!Array.isArray(rooms)||rooms.length<2)return warnings;
 const xs=rooms.flatMap(r=>[r.rect.x,r.rect.x+r.rect.w]),ys=rooms.flatMap(r=>[r.rect.y,r.rect.y+r.rect.h]);
 const span=Math.max(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys),1),tol=Math.max(12,span*.02);
 const near=(a,b)=>Math.hypot(Math.max(a.rect.x-(b.rect.x+b.rect.w),b.rect.x-(a.rect.x+a.rect.w),0),Math.max(a.rect.y-(b.rect.y+b.rect.h),b.rect.y-(a.rect.y+a.rect.h),0))<=tol;
 const overlap=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
 const groups=new Map();
 for(const r of rooms){const k=(r.scope||'unit')+'|'+r.name;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);}
 const out=[];
 for(const [key,group] of groups){const name=group[0].name;
  if(group.length<2){out.push(...group);continue;}
  const clusters=[];
  for(const r of group){const hit=clusters.find(c=>c.some(o=>near(r,o)));if(hit)hit.push(r);else clusters.push([r]);}
  for(const c of clusters){
   if(c.length<2){out.push(...c);continue;}
   // 有牆分隔的同名房是真實的兩間（實測兩個「次臥」各有門窗、相鄰牆為實牆，
   // 被誤併成一間）：只有無牆相連、或小碎片（面積不足大塊 25% 且無自己的門）
   // 才當切塊合併；其餘保留兩間並編號區分。
   const wallBetween=c.some(a=>c.some(b=>a!==b&&(a.adjacent||[]).some(l=>l.to===b.name&&l.wall!==false)));
   const areas=c.map(r=>r.rect.w*r.rect.h),big=Math.max(...areas);
   const fragment=c.some((r,i)=>areas[i]<big*.25&&!(r.openings||[]).some(o=>o.kind==='door'));
   const eachHasDoor=c.every(r=>(r.openings||[]).some(o=>o.kind==='door'));
   if(wallBetween&&eachHasDoor&&!fragment){
    c.forEach((r,i)=>out.push(i?{...r,name:name+'（'+(i+1)+'）'}:r));
    warnings.push('圖上有 '+c.length+' 間同名的「'+name+'」，有牆分隔且各有門，已保留為 '+c.length+' 間並編號，請核對。');
    continue;
   }
   const box={x:Math.min(...c.map(r=>r.rect.x)),y:Math.min(...c.map(r=>r.rect.y))};
   box.w=Math.max(...c.map(r=>r.rect.x+r.rect.w))-box.x;box.h=Math.max(...c.map(r=>r.rect.y+r.rect.h))-box.y;
   const clash=rooms.filter(r=>!c.includes(r)).some(r=>overlap(box,r.rect)>box.w*box.h*.05);
   if(clash){out.push(...c);continue;}
   const area=c.reduce((s,r)=>s+(Number.isFinite(r.area_sqm)?r.area_sqm:0),0);
   out.push({...c[0],rect:box,polygon:[[box.x,box.y],[box.x+box.w,box.y],[box.x+box.w,box.y+box.h],[box.x,box.y+box.h]],imageRect:null,imagePolygon:null,area_sqm:area>0?Math.round(area*100)/100:null,confidence:c.some(r=>r.confidence!=='high')?'medium':c[0].confidence,openings:keepOuterOpenings(c,box),adjacent:c.flatMap(r=>r.adjacent||[]),notes:`圖上「${name}」被切成 ${c.length} 塊，已用外框合併；合併後門窗位置失效，請重新核對。`});
   warnings.push(`「${name}」在圖上被切成 ${c.length} 塊，已用外框合併成一間，門窗需重新核對。`);
  }
 }
 rooms.length=0;rooms.push(...out);
 return warnings;
}


// 共享牆吸附：AI 給的每間房 rect 是粗略近似，相鄰房間的邊界常差一點點（0.1–0.8 m），
// 看起來就是「框貼不上去、房間之間有裂縫」。這裡把相鄰且縫很小的兩間對齊，
// 只移動較小的那一間（避免主要空間被推走），移動不改寬深所以面積不失真。
// 之後再由 resolveOverlaps 保證不重疊；吸完仍留著的縫通常是真實牆體或走道，不強行消除。
function snapSharedWalls(home,tol=1.4){
 const rooms=home.rooms,hw=home.width/2,hd=home.depth/2;
 for(let iter=0;iter<8;iter++){
  let moved=false;
  for(let i=0;i<rooms.length;i++)for(let j=i+1;j<rooms.length;j++){
   const a=rooms[i],b=rooms[j];
   const ax0=a.x-a.width/2,ax1=a.x+a.width/2,az0=a.z-a.depth/2,az1=a.z+a.depth/2;
   const bx0=b.x-b.width/2,bx1=b.x+b.width/2,bz0=b.z-b.depth/2,bz1=b.z+b.depth/2;
   const oy=Math.min(az1,bz1)-Math.max(az0,bz0),ox=Math.min(ax1,bx1)-Math.max(ax0,bx0);
   // 左右相鄰（z 有重疊）：a 在左、b 在右
   if(oy>Math.min(a.depth,b.depth)*.25){
    const gap=bx0-ax1;
    if(gap>.01&&gap<tol){if(a.width<=b.width)a.x+=gap;else b.x-=gap;moved=true;}
    const gap2=ax0-bx1;
    if(gap2>.01&&gap2<tol){if(a.width<=b.width)a.x-=gap2;else b.x+=gap2;moved=true;}
   }
   // 上下相鄰（x 有重疊）：a 在上、b 在下
   if(ox>Math.min(a.width,b.width)*.25){
    const gap=bz0-az1;
    if(gap>.01&&gap<tol){if(a.depth<=b.depth)a.z+=gap;else b.z-=gap;moved=true;}
    const gap2=az0-bz1;
    if(gap2>.01&&gap2<tol){if(a.depth<=b.depth)a.z-=gap2;else b.z+=gap2;moved=true;}
   }
  }
  if(!moved)break;
 }
 for(const r of rooms){r.x=Math.min(hw-r.width/2,Math.max(-hw+r.width/2,r.x));r.z=Math.min(hd-r.depth/2,Math.max(-hd+r.depth/2,r.z));r.x=roundHome(r.x);r.z=roundHome(r.z);}
 return home;
}


// 尺寸線吸附：圖上的尺寸鏈是唯一「量出來」的資料。把 top/bottom 的尺寸段累加得到 x 牆線，
// left/right 累加得到 z 牆線，再把每間房的四條邊吸到最近的牆線（差 < tol 才吸）。
// 相鄰房間會吸到同一條線，所以自然貼合、不重疊——比事後推開+吸縫可靠。
// 只動邊界落在牆線附近的房間；差太遠的（通常是 AI 估錯）保持原樣，交給後面的推開處理。
export function snapToDimensionLines(home,dimensions,tol=.55){
 if(!dimensions||!Array.isArray(home?.rooms))return 0;
 const unit=dimensions.unit==='mm'?.001:1;
 const cum=arr=>{if(!Array.isArray(arr)||arr.length<1||arr.length>12)return null;const out=[0];let sum=0;for(const v of arr){const m=v*unit;if(!Number.isFinite(m)||m<.2||m>20)return null;sum+=m;out.push(sum);}return out;};
 const sides=[cum(dimensions.bottom),cum(dimensions.top),cum(dimensions.left),cum(dimensions.right)];
 const xs=[...(sides[0]||[]),...(sides[1]||[])],zs=[...(sides[2]||[]),...(sides[3]||[])];
 if(xs.length<2||zs.length<2)return 0;
 const maxX=Math.max(...xs),maxZ=Math.max(...zs);
 if(!(maxX>0)||!(maxZ>0))return 0;
 const candX=xs.map(v=>roundHome((v/maxX-.5)*home.width)).sort((a,b)=>a-b);
 const candZ=zs.map(v=>roundHome((v/maxZ-.5)*home.depth)).sort((a,b)=>a-b);
 const nearest=(cands,v)=>{let best=null,bestD=tol;for(const c of cands){const d=Math.abs(c-v);if(d<bestD){bestD=d;best=c;}}return best;};
 let snapped=0;
 for(const room of home.rooms){
  const x0=roundHome(room.x-room.width/2),x1=roundHome(room.x+room.width/2);
  const z0=roundHome(room.z-room.depth/2),z1=roundHome(room.z+room.depth/2);
  const nx0=nearest(candX,x0),nx1=nearest(candX,x1),nz0=nearest(candZ,z0),nz1=nearest(candZ,z1);
  let changed=false;
  if(nx0!=null&&nx1!=null&&nx1-nx0>=.4){room.x=roundHome((nx0+nx1)/2);room.width=roundHome(nx1-nx0);changed=true;}
  else if(nx0!=null&&nx1==null){room.x=roundHome(nx0+room.width/2);changed=true;}
  else if(nx1!=null&&nx0==null){room.x=roundHome(nx1-room.width/2);changed=true;}
  if(nz0!=null&&nz1!=null&&nz1-nz0>=.4){room.z=roundHome((nz0+nz1)/2);room.depth=roundHome(nz1-nz0);changed=true;}
  else if(nz0!=null&&nz1==null){room.z=roundHome(nz0+room.depth/2);changed=true;}
  else if(nz1!=null&&nz0==null){room.z=roundHome(nz1-room.depth/2);changed=true;}
  if(changed)snapped++;
 }
 return snapped;
}


// 開放式客廳：AI 有時把「起居室」和「客廳」回成兩個不同名字的房間（kind 都是 living），
// 同名合併抓不到，它們就變成兩塊互相重疊的框。這裡把「kind=living 且互相接觸」的房間
// 併回一間、面積相加。只在 living 上做——餐廳與睡房是各自獨立的空間，不能按 kind 併。
function mergeOpenPlanRooms(rooms){
 const warnings=[];
 if(!Array.isArray(rooms)||rooms.length<2)return warnings;
 const group=rooms.filter(r=>r.kind==='living'&&r.scope!=='other');
 if(group.length<2)return warnings;
 const xs=rooms.flatMap(r=>[r.rect.x,r.rect.x+r.rect.w]),ys=rooms.flatMap(r=>[r.rect.y,r.rect.y+r.rect.h]);
 const span=Math.max(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys),1),tol=Math.max(12,span*.04);
 const near=(a,b)=>Math.hypot(Math.max(a.rect.x-(b.rect.x+b.rect.w),b.rect.x-(a.rect.x+a.rect.w),0),Math.max(a.rect.y-(b.rect.y+b.rect.h),b.rect.y-(a.rect.y+a.rect.h),0))<=tol;
 const clusters=[];
 for(const r of group){const hit=clusters.find(c=>c.some(o=>near(r,o)));if(hit)hit.push(r);else clusters.push([r]);}
 const out=rooms.filter(r=>!(r.kind==='living'&&r.scope!=='other'));
 for(const c of clusters){
  if(c.length<2){out.push(c[0]);continue;}
  const box={x:Math.min(...c.map(r=>r.rect.x)),y:Math.min(...c.map(r=>r.rect.y))};
  box.w=Math.max(...c.map(r=>r.rect.x+r.rect.w))-box.x;box.h=Math.max(...c.map(r=>r.rect.y+r.rect.h))-box.y;
  const overlapRect=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
  const clash=rooms.filter(r=>!c.includes(r)).some(r=>overlapRect(box,r.rect)>box.w*box.h*.05);
  if(clash){out.push(...c);continue;}
  const area=c.reduce((n,r)=>n+(Number.isFinite(r.area_sqm)?r.area_sqm:0),0);
  out.push({...c[0],name:'客廳/起居室',rect:box,polygon:[[box.x,box.y],[box.x+box.w,box.y],[box.x+box.w,box.y+box.h],[box.x,box.y+box.h]],imageRect:null,imagePolygon:null,area_sqm:area>0?Math.round(area*100)/100:null,confidence:'medium',openings:keepOuterOpenings(c,box),notes:`圖上 ${c.map(r=>r.name).join('、')} 之間沒有隔牆，已合併為同一開放空間；合併後門窗位置失效，請重新核對。`});
  warnings.push(`「${c.map(r=>r.name).join('、')}」之間沒有隔牆，已合併為同一開放空間（面積相加）。`);
 }
 rooms.length=0;rooms.push(...out);
 return warnings;
}


// 合併相近的平行牆線：房間 rect 之間有縫時，同一道牆會被算成兩條（縫兩側各一條），
// 3D 看起來就是「沒牆的地方多了一道牆」。把同軸、座標差 <0.6 m、區間重疊的牆線併成一條
// （座標取平均、長度取聯集）。只合併 kind='wall'——門洞與窗要保留原位，不能併。
export function mergeNearbyWalls(segments,tol=.8){
 if(!Array.isArray(segments))return segments;
 const walls=segments.filter(s=>s.kind==='wall'),others=segments.filter(s=>s.kind!=='wall');
 const out=[];
 for(const s of walls){
  const coord=s.axis==='x'?'z':'x',along=s.axis==='x'?'x':'z';
  let hit=null;
  for(const m of out){
   if(m.axis!==s.axis)continue;
   if(Math.abs(m[coord]-s[coord])>tol+1e-6)continue;
   const ms=m[along]-m.length/2,me=m[along]+m.length/2;
   const ss=s[along]-s.length/2,se=s[along]+s.length/2;
   if(Math.min(me,se)-Math.max(ms,ss)<=.01)continue;
   hit=m;break;
  }
  if(hit){
   const coord2=hit.axis==='x'?'z':'x',along2=hit.axis==='x'?'x':'z';
   const ms=hit[along2]-hit.length/2,me=hit[along2]+hit.length/2;
   const ss=s[along2]-s.length/2,se=s[along2]+s.length/2;
   const start=Math.min(ms,ss),end=Math.max(me,se);
   hit[along2]=start+(end-start)/2;hit.length=end-start;
   hit[coord2]=Math.round(((hit[coord2]+s[coord2])/2)*1000)/1000;
   hit.height=Math.max(hit.height,s.height);
  } else out.push({...s});
 }
 return [...out,...others];
}


// 最後的兜底：resolveOverlaps 推不開的重疊（房間被全屋邊界卡住時常發生），
// 就沿重疊較小的軸縮小較小的那一間；縮到 0.6 m 下限仍重疊就把它往遠離對方的方向移開。
// 取捨是「寧可面積偏小，也不要讓使用者為了重疊手動改資料才能生成」——縮過的房間會寫進 warnings。
function forceSeparate(home){
 const rooms=home.rooms,hw=home.width/2,hd=home.depth/2,shrunk=new Set();const orig=new Map(rooms.map(r=>[r.id,{w:r.width,d:r.depth}]));
 for(let iter=0;iter<400;iter++){
  let clean=true;
  for(let i=0;i<rooms.length;i++)for(let j=i+1;j<rooms.length;j++){
   const a=rooms[i],b=rooms[j];
   const ox=(a.width+b.width)/2-Math.abs(a.x-b.x),oz=(a.depth+b.depth)/2-Math.abs(a.z-b.z);
   if(ox<=.02||oz<=.02)continue;
   clean=false;
   const alongX=ox<=oz;
   const small=alongX?(a.width<=b.width?a:b):(a.depth<=b.depth?a:b);
   const other=small===a?b:a;
   const overlap=alongX?ox:oz;
   const minSide=1.4;
   if(alongX){
    const next=small.width-overlap-.01;
    const floor=Math.min(minSide,(orig.get(small.id)?.w||small.width)*.95);
    if(next>=floor){small.width=roundHome(next);shrunk.add(small.name);}
    else{const dir=small.x>=other.x?1:-1;small.x=roundHome(small.x+dir*(overlap/2+.005));}
   }else{
    const next=small.depth-overlap-.01;
    const floor=Math.min(minSide,(orig.get(small.id)?.d||small.depth)*.95);
    if(next>=floor){small.depth=roundHome(next);shrunk.add(small.name);}
    else{const dir=small.z>=other.z?1:-1;small.z=roundHome(small.z+dir*(overlap/2+.005));}
   }
  }
  for(const r of rooms){r.x=Math.min(hw-r.width/2,Math.max(-hw+r.width/2,r.x));r.z=Math.min(hd-r.depth/2,Math.max(-hd+r.depth/2,r.z));}
  if(clean)break;
 }
 return [...shrunk];
}


// 合併房間時，把各塊的門窗映射到新矩形，但只保留落在外邊界上的：
// 內部邊界（原本兩塊之間的牆）上的門要丟掉，那道牆已經不存在了。
function keepOuterOpenings(pieces,box){
 const out=[];
 for(const piece of pieces){
  const r=piece.rect;
  const outer={top:Math.abs(r.y-box.y)<1,bottom:Math.abs(r.y+r.h-(box.y+box.h))<1,left:Math.abs(r.x-box.x)<1,right:Math.abs(r.x+r.w-(box.x+box.w))<1};
  for(const o of piece.openings||[]){
   if(!outer[o.edge])continue;
   const horizontal=['top','bottom'].includes(o.edge),len=horizontal?r.w:r.h,start=horizontal?r.x:r.y;
   const abs0=start+o.offset*len,abs1=abs0+o.width*len;
   const newLen=horizontal?box.w:box.h,newStart=horizontal?box.x:box.y;
   const offset=(abs0-newStart)/newLen,width=(abs1-abs0)/newLen;
   if(offset<-.001||offset+width>1.001)continue;
   out.push({kind:o.kind,edge:o.edge,offset:roundHome(Math.max(0,offset)),width:roundHome(Math.min(width,1-Math.max(0,offset)))});
  }
 }
 return out;
}


// 拓撲求解：用「誰跟誰共牆」＋「標註面積」重建佈局，不再相信 rect 的絕對位置。
// 兩步：① 保留長寬比、用標註面積重算每間尺寸；② 迭代把共牆的兩間邊界拉到剛好相接。
// 共牆關係來自 prompt 的 adjacent（第一步），面積來自圖上印刷的數字——兩者都比 rect 可靠。
// 這是確定性的幾何計算：同樣的輸入一定得到同樣的輸出。
export function solveTopology(rooms,home){
 if(!Array.isArray(rooms)||rooms.length<2)return {links:0,moved:0};
 const byName=new Map(rooms.map(r=>[r.name,r]));
 // ① 面積 → 尺寸（保留原本的長寬比）
 for(const r of rooms){
  const target=Number.isFinite(r.area_sqm)&&r.area_sqm>0.5?r.area_sqm:r.width*r.depth;
  const cur=r.width*r.depth;
  if(!(cur>0.05)||!(target>0.5))continue;
  const k=Math.sqrt(target/cur);
  r.width=roundHome(Math.min(r.width*k,home.width));
  r.depth=roundHome(Math.min(r.depth*k,home.depth));
 }
 // ② 共牆對齊：把兩間的共享邊界拉到剛好相接（各移一半）
 const links=[];
 for(const r of rooms)for(const a of r.adjacent||[]){
  const t=byName.get(a.to)||rooms.find(x=>x.name.startsWith(String(a.to).slice(0,3)));
  if(t&&t!==r)links.push([r,t,a.edge]);
 }
 const hw=home.width/2,hd=home.depth/2;
 let moved=0;
 for(let iter=0;iter<80&&links.length;iter++){
  let any=false;
  for(const [a,b,edge] of links){
   if(edge==='right'||edge==='left'){
    const dir=edge==='right'?1:-1,gap=(b.x-a.x)*dir-(a.width+b.width)/2;
    if(Math.abs(gap)>0.04){const shift=gap/2*dir;a.x=roundHome(a.x+shift);b.x=roundHome(b.x-shift);any=true;moved++;}
   }else{
    const dir=edge==='bottom'?1:-1,gap=(b.z-a.z)*dir-(a.depth+b.depth)/2;
    if(Math.abs(gap)>0.04){const shift=gap/2*dir;a.z=roundHome(a.z+shift);b.z=roundHome(b.z-shift);any=true;moved++;}
   }
  }
  for(const r of rooms){r.x=Math.min(hw-r.width/2,Math.max(-hw+r.width/2,r.x));r.z=Math.min(hd-r.depth/2,Math.max(-hd+r.depth/2,r.z));}
  if(!any)break;
 }
 return {links:links.length,moved};
}


// 行列切分求解器（v2）：放棄 rect 的絕對位置，只用它提供的「分欄」與「排序」資訊。
// ① 按左邊界把房間分成若干欄（left 相近 <1.5 m 視為同一欄）；
// ② 每欄寬 = 該欄房間寬度的最小值；欄內按 z 排序，高度 = 標註面積 / 欄寬（面積優先）；
// ③ 總寬縮放到全屋寬、每欄高度縮放到全屋深，房間依序貼合堆疊。
// 結果保證：欄內上下貼合、欄間左右貼合、無重疊，面積與圖上標註一致（縮放後略差）。
export function solveGrid(rooms,home){
 if(!Array.isArray(rooms)||rooms.length<2)return {cols:0};
 const H=Math.max(2,home.depth),W=Math.max(2,home.width);
 const sorted=[...rooms].sort((a,b)=>(a.x-a.width/2)-(b.x-b.width/2));
 const cols=[];
 for(const r of sorted){
  const left=r.x-r.width/2,last=cols[cols.length-1];
  if(last&&Math.abs(left-last.left)<1.5)last.rooms.push(r);
  else cols.push({left,rooms:[r]});
 }
 let totalW=0;
 for(const c of cols){
  const colArea=c.rooms.reduce((sum,r)=>sum+(Number.isFinite(r.area_sqm)&&r.area_sqm>0.5?r.area_sqm:r.width*r.depth),0);
  c.width=Math.max(1,colArea/H);
  totalW+=c.width;
  c.rooms.sort((a,b)=>a.z-b.z);
  let used=0;
  for(const r of c.rooms){
   const target=Number.isFinite(r.area_sqm)&&r.area_sqm>0.5?r.area_sqm:r.width*r.depth;
   r.depth=Math.max(0.8,target/c.width);
   used+=r.depth;
  }
  c.used=used;
 }
 // 面積優先：不把房間放大去填滿整屋（標註面積總和通常小於整屋外框，差額是牆體與未標註空間），
 // 只在總寬超出時才縮；不足時整體居中、兩側留白。
 const sx=totalW>0?Math.min(1,W/totalW):1;
 let x=-totalW*sx/2;
 for(const c of cols){
  c.width=roundHome(c.width*sx);
  const k=c.used>0?H/c.used:1;
  let z=-H/2;
  for(const r of c.rooms){
   r.width=c.width;
   r.depth=roundHome(Math.max(0.5,r.depth*k));
   r.x=roundHome(x+c.width/2);
   r.z=roundHome(z+r.depth/2);
   z+=r.depth;
  }
  x+=c.width;
 }
 return {cols:cols.length};
}


// 切分樹求解器：從矩形的邊界推導「先往哪切、再往哪切」，用面積決定每刀的位置。
// 與 solveGrid 的差別：solveGrid 只切一層欄（欄內一律上下堆疊，所以佈局被壓成直條）；
// 這裡是遞歸切分，欄裡還能再橫切，能保住原圖的錯落結構。
// 每一刀的位置由兩側房間的「標註面積和」比例決定，所以面積準；切完剛好填滿，所以貼合、無重疊。
export function solveSlices(rooms,home){
 if(!Array.isArray(rooms)||rooms.length<1)return {cuts:0};
 // 找出能把房間分成兩組、且兩組之間沒有交集的切線（回傳切線座標與分界）
 function bestCut(list){
  let best=null;
  for(const axis of ['x','z']){
   const half=axis==='x'?'width':'depth';
   const center=axis==='x'?'x':'z';
   const sorted=[...list].sort((a,b)=>(a[center]-a[half]/2)-(b[center]-b[half]/2));
   for(let i=0;i<sorted.length-1;i++){
    const leftEnd=sorted[i][center]+sorted[i][half]/2;
    const rightStart=sorted[i+1][center]-sorted[i+1][half]/2;
    const gap=rightStart-leftEnd;
    if(gap>-.05&&(!best||gap>best.gap))best={axis,gap,index:i,leftEnd,rightStart,sorted};
   }
  }
  return best;
 }
 let cuts=0;
 function cut(list,bounds){
  if(list.length<=1){
   const r=list[0];
   if(!r)return;
   r.x=roundHome(bounds.x+bounds.w/2);
   r.z=roundHome(bounds.z+bounds.d/2);
   r.width=roundHome(bounds.w);
   r.depth=roundHome(bounds.d);
   return;
  }
  const c=bestCut(list);
  if(!c){ // 沒有乾淨的切線：按面積硬切成兩半
   const sorted=[...list].sort((a,b)=>(a.x-a.width/2)-(b.x-b.width/2));
   const mid=Math.ceil(sorted.length/2);
   cut(sorted.slice(0,mid),{...bounds,w:bounds.w/2});
   cut(sorted.slice(mid),{...bounds,x:bounds.x+bounds.w/2,w:bounds.w/2});
   cuts++;
   return;
  }
  const groupA=c.sorted.slice(0,c.index+1),groupB=c.sorted.slice(c.index+1);
  const areaOf=g=>g.reduce((sum,r)=>sum+(Number.isFinite(r.area_sqm)&&r.area_sqm>0.5?r.area_sqm:r.width*r.depth),0);
  const aA=areaOf(groupA),aB=areaOf(groupB),total=aA+aB;
  const ratio=total>0?aA/total:.5;
  if(c.axis==='x'){
   const wA=bounds.w*ratio;
   cut(groupA,{...bounds,w:wA});
   cut(groupB,{...bounds,x:bounds.x+wA,w:bounds.w-wA});
  }else{
   const dA=bounds.d*ratio;
   cut(groupA,{...bounds,d:dA});
   cut(groupB,{...bounds,z:bounds.z+dA,d:bounds.d-dA});
  }
  cuts++;
 }
 // 有效區域 = 面積等於「標註面積總和」、長寬比同整屋的矩形。
 // 整屋外框（含牆體與未標註空間）通常比標註總和大 30% 以上，直接填滿會讓每間放大同樣比例。
 const totalArea=rooms.reduce((sum,r)=>sum+(Number.isFinite(r.area_sqm)&&r.area_sqm>0.5?r.area_sqm:r.width*r.depth),0)||home.width*home.depth;
 const aspect=home.width/home.depth;
 const effW=Math.min(home.width,Math.sqrt(totalArea*aspect)),effD=Math.min(home.depth,effW>0?totalArea/effW:home.depth);
 cut(rooms,{x:-effW/2,z:-effD/2,w:effW,d:effD});
 return {cuts};
}


// 多邊形面積（鞋帶公式）。頂點順序不影響結果，取絕對值。
export function polygonArea(points){
 if(!Array.isArray(points)||points.length<3)return 0;
 let sum=0;
 for(let i=0;i<points.length;i++){
  const a=points[i],b=points[(i+1)%points.length];
  sum+=a[0]*b[1]-b[0]*a[1];
 }
 return Math.abs(sum)/2;
}


// 把 mask 逐行/逐列撈出來的牆段合併：同一道牆會被好幾行重複檢出（牆有厚度），
// 不合併的話 2D 上會畫出幾百條平行線，又慢又髒。
function mergeWallRuns(lines){
 const out=[];
 for(const l of [...lines].sort((a,b)=>a.pos-b.pos)){
  const last=out[out.length-1];
  if(last&&l.pos-last.posEnd<=2&&l.from<last.to&&l.to>last.from){
   last.posEnd=l.pos;
   last.from=Math.min(last.from,l.from);
   last.to=Math.max(last.to,l.to);
   // 2026-11-21：厚度要继承 wallLinesFromMask 算好的值。这里自己重算只会得到
   // posEnd-pos+1 = 1（因为上游已把同一堵墙合并成一条线），3D 于是退回默认 9cm。
   last.thickness=Math.max(last.thickness||1,l.thickness||1);
  }else{
   out.push({pos:l.pos,posEnd:l.pos,from:l.from,to:l.to,thickness:l.thickness||1});
  }
 }
 return out.map(l=>{
  const thickness=Math.max(l.thickness||1,l.posEnd-l.pos+1);
  return {...l,pos:(l.pos+l.posEnd)/2,thickness};
 });
}

// 純用分割模型建整屋：不吃 AI 的矩形，直接用模型的房間連通域。
//
// 2026-11-11 新增。起因：AI 回的四點矩形和原圖對不上（實測客餐廚框整個偏右上），
// 連帶讓「把 polygon 配給 AI 房間」那一步也跟著錯位。既然模型切出來的連通域本身就是
// 正確的房間形狀，那就別繞這圈——直接拿它當房間。
//
// 座標：polys 是「原圖像素座標」，這裡按比例尺換成公尺，並以房子中心為原點。
// 面積：直接對 polygon 跑鞋帶公式，不是 AI 目測的比例。
export function roomsFromPolygons(polys,segW,segH,width,depth,options={}){
 if(!Array.isArray(polys)||!polys.length)throw new Error('模型沒有辨識出任何房間。');
 if(!(segW>0)||!(segH>0))throw new Error('影像尺寸無效。');
 const W=Number(width),D=Number(depth);
 if(!(W>0)||!(D>0))throw new Error('請先填入全屋寬度與深度。');
 const namePrefix=options.namePrefix||'空間';
 const use=polys.filter(p=>Array.isArray(p.polygon)&&p.polygon.length>=3);
 if(!use.length)throw new Error('模型的連通域都不足 3 點，無法建立房間。');
 // 房子外框＝所有房間多邊形的聯集，不是整張圖片。
 // 為什麼（2026-11-11 使用者回報「大小不对」）：圖片四周常有留白、尺寸標註與圖框，
  // 整圖的寬高比根本不是房子的寬高比。拿它推深度，整屋就會偏胖或偏瘦。
 let bx0=Infinity,by0=Infinity,bx1=-Infinity,by1=-Infinity;
 for(const p of use)for(const [x,y] of p.polygon){
  if(x<bx0)bx0=x;if(x>bx1)bx1=x;if(y<by0)by0=y;if(y>by1)by1=y;
 }
 // options.frame（像素 bbox）優先：那是「非屋外像素」的外框，比房間聯集更穩
 // ——模型漏切一間房時，房間聯集會縮小，比例尺跟著整體失真。
 const frame=options.frame&&Number(options.frame.w)>0&&Number(options.frame.h)>0?options.frame:null;
 const bw=frame?Number(frame.w):Math.max(1,bx1-bx0);
 const bh=frame?Number(frame.h):Math.max(1,by1-by0);
 const bcx=frame?Number(frame.x)+bw/2:(bx0+bx1)/2;
 const bcy=frame?Number(frame.y)+bh/2:(by0+by1)/2;
 const sx=W/bw,sy=D/bh;
 // 2026-12-07：房间多边形沿墙中线画，polygonArea 得到的是「套内」（含半墙厚）。
 // 用户要「净面积」（和图上标注对得上），所以按 周长 × 半墙厚 扣掉。
 // 形状（polygon）不动——只改 area_sqm 这个数字。
 const wallThicknessM=(()=>{
  const blocks=(options.walls&&options.walls.blocks)||[];
  // blocks 的厚度没有 thickness 字段——是矩形的短边（和 probe 同一口径）。
  const ts=blocks.map(b=>{if(!b)return 0;
   const w=Math.abs((b.x1!==undefined?b.x1:b.x)-b.x),h=Math.abs((b.y1!==undefined?b.y1:b.y)-b.y);
   return Math.min(w||Infinity,h||Infinity);}).filter(v=>Number.isFinite(v)&&v>0).sort((a,b)=>a-b);
  if(!ts.length)return 0;
  const median=ts[Math.floor(ts.length/2)];
  return median*Math.min(Math.abs(sx)||1,Math.abs(sy)||1);
 })();
 const ringPerimeter=ring=>{let s=0;for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length];s+=Math.hypot(b[0]-a[0],b[1]-a[1]);}return s;};
 const rooms=[];
 use.forEach((p,index)=>{
  const pts=p.polygon;
  // 質心（多邊形面積加權，不是頂點平均——L 形用頂點平均會偏）
  let a2=0,cx=0,cy=0;
  for(let i=0;i<pts.length;i++){
   const [x0,y0]=pts[i],[x1,y1]=pts[(i+1)%pts.length];
   const cross=x0*y1-x1*y0;
   a2+=cross;cx+=(x0+x1)*cross;cy+=(y0+y1)*cross;
  }
  if(Math.abs(a2)<1e-6)return;
  const gx=cx/(3*a2),gy=cy/(3*a2);
  // 轉公尺、以房子中心為原點
  const toM=([x,y])=>[roundHome((x-gx)*sx),roundHome((y-gy)*sy)];
  const poly=pts.map(toM);
  const xs=poly.map(q=>q[0]),ys=poly.map(q=>q[1]);
  const rw=Math.max(.4,Math.max(...xs)-Math.min(...xs));
  const rd=Math.max(.4,Math.max(...ys)-Math.min(...ys));
  rooms.push({
   id:'space-'+index,polygonIndex:index,
   name:namePrefix+(index+1),
   kind:'other',
   purpose:'living',
   x:roundHome((gx-bcx)*sx),
   z:roundHome((gy-bcy)*sy),
   width:roundHome(rw),
   depth:roundHome(rd),
   height:Number(options.height)||2.7,
   confidence:'medium',
   notes:'形狀取自模型辨識的房間輪廓；面積為淨面積（已扣半個牆厚）；名稱與用途請自行核對。',
   openings:[],
   adjacent:[],
   area_sqm:roundHome(Math.max(0.1,polygonArea(poly)-ringPerimeter(poly)*wallThicknessM/2)),
   polygon:poly,
   items:[],
  });
 });
 if(!rooms.length)throw new Error('模型的連通域都不足 3 點，無法建立房間。');
 rooms.sort((a,b)=>b.area_sqm-a.area_sqm);
 rooms.forEach((r,i)=>{r.id='space-'+i;});
 return {
  format:'domira.home.v1',
  width:roundHome(W),
  depth:roundHome(D),
  height:Number(options.height)||2.7,
  source:'onnx-floorplan',
  model:'domira-v26-int8',
  scaleConfirmed:!!options.scaleConfirmed,
  summary:'房間位置與形狀由分割模型直接從圖上辨識（'+rooms.length+' 間），不是 AI 目測的矩形。',
  warnings:['房間名稱、用途與門窗按鈕位置請逐一核對；座標來自模型分割，未經 AI 覆核。'],
  // 門的位置（像素 → 公尺、以房子中心為原點）。門洞本身已被吸收進地板
  // （門是通道，地板該連續），這份資料只負責「在哪裡畫一扇門」。
  doors:(Array.isArray(options.doors)?options.doors:[]).map(d=>({
   x:roundHome((Number(d.cx)-bcx)*sx),
   z:roundHome((Number(d.cy)-bcy)*sy),
   w:roundHome(Math.max(.05,Number(d.w)*sx)),
   d:roundHome(Math.max(.05,Number(d.h)*sy)),
   horizontal:!!d.horizontal,
  })).filter(d=>Number.isFinite(d.x)&&Number.isFinite(d.z)),
  windows:(Array.isArray(options.windows)?options.windows:[]).map(d=>({
   x:roundHome((Number(d.cx)-bcx)*sx),z:roundHome((Number(d.cy)-bcy)*sy),
   w:roundHome(Number(d.w)*sx),d:roundHome(Number(d.h)*sy),horizontal:!!d.horizontal,
  })).filter(d=>[d.x,d.z,d.w,d.d].every(Number.isFinite)&&d.w>0&&d.d>0),
  // 牆：直接用模型的 wall mask 抽出來的線段，不是從房間矩形反推。
  // 為什麼（2026-11-12）：「從矩形反推」對多邊形房間會在凹口畫出假牆；
  // 而完全不畫牆又讓相鄰房間的邊界融在一起、看不出分隔。模型本來就標了牆，
  // 用它最省事也最忠實。
  walls:options.walls?{
   h:mergeWallRuns(options.walls.hLines||[]).map(l=>({
    z:roundHome((l.pos-bcy)*sy),
    x0:roundHome((l.from-bcx)*sx),
    x1:roundHome((l.to-bcx)*sx),
    // 2026-11-21：把墙的厚度一起带过去。不传的话 3D 只能写死 9cm，
    // 而同一堵墙被扫描成多条 1px 线，几条 9cm 的板叠在一起就是「3D 很碎」。
    thickness:roundHome((l.thickness||1)*Math.min(Math.abs(sx)||1,Math.abs(sy)||1)),
   })).filter(w=>Number.isFinite(w.z)&&Number.isFinite(w.x0)&&Number.isFinite(w.x1)),
   v:mergeWallRuns(options.walls.vLines||[]).map(l=>({
    x:roundHome((l.pos-bcx)*sx),
    z0:roundHome((l.from-bcy)*sy),
    z1:roundHome((l.to-bcy)*sy),
    thickness:roundHome((l.thickness||1)*Math.min(Math.abs(sx)||1,Math.abs(sy)||1)),
   })).filter(w=>Number.isFinite(w.x)&&Number.isFinite(w.z0)&&Number.isFinite(w.z1)),
   // 2026-11-22：新增矩形墙块。3D 优先用它（块直接画 box，厚度是自然属性），
   // h/v 线保留给 2D 和还没迁移完的路径。
   contours:(options.walls.contours||[]).map(s=>({
    outer:s.outer.map(([x,y])=>[roundHome((x-bcx)*sx),roundHome((y-bcy)*sy)]),
    holes:(s.holes||[]).map(r=>r.map(([x,y])=>[roundHome((x-bcx)*sx),roundHome((y-bcy)*sy)])),
   })),
   blocks:(options.walls.blocks||[]).map(b=>({
    x0:roundHome((b.x0-bcx)*sx),
    y0:roundHome((b.y0-bcy)*sy),
    x1:roundHome((b.x1-bcx)*sx),
    y1:roundHome((b.y1-bcy)*sy),
    thickness:roundHome(b.thickness*Math.min(Math.abs(sx)||1,Math.abs(sy)||1)),
   })).filter(b=>[b.x0,b.y0,b.x1,b.y1].every(Number.isFinite)&&b.x1>b.x0&&b.y1>b.y0),
  }:null,
  rooms,
 };
}


// 自動補門：AI 常常漏掉門。對「一道門都沒有」的房間，挑一個 wall:true 的相鄰房間，
// 在共享牆的 40% 位置補一道門。位置是猜的，但總比 3D 裡整間沒門好；使用者可用門編輯器改。
function autofillDoors(rooms){
 const filled=[];
 for(const r of rooms){
  if(!Array.isArray(r.openings))r.openings=[];
  if(r.openings.some(o=>o.kind==='door'))continue;
  const link=(r.adjacent||[]).find(a=>a.wall!==false&&['top','right','bottom','left'].includes(a.edge));
  if(!link)continue;
  r.openings.push({kind:'door',edge:link.edge,offset:.4,width:.2});
  filled.push(r.name);
 }
 return filled;
}

function homeWindowsSVG(home,ox,oy,scale){return (home.windows||[]).filter(w=>[w.x,w.z,w.w,w.d].every(Number.isFinite)&&w.w>0&&w.d>0).map(w=>{
 const draw=(p,attribute='')=>{const x=ox+(p.x+home.width/2)*scale,y=oy+(p.z+home.depth/2)*scale;return '<rect '+attribute+' x="'+(x-p.w*scale/2).toFixed(1)+'" y="'+(y-p.d*scale/2).toFixed(1)+'" width="'+Math.max(2,p.w*scale).toFixed(1)+'" height="'+Math.max(2,p.d*scale).toFixed(1)+'" fill="#7eafbf" opacity=".85"/>';};
 if(w.oblique)return '<polygon data-opening="window" points="'+w.oblique.map(([x,z])=>[(ox+(x+home.width/2)*scale).toFixed(1),(oy+(z+home.depth/2)*scale).toFixed(1)].join(',')).join(' ')+'" fill="#7eafbf"/>';
 if(w.curve)return '<g data-opening="window" data-window-kind="curve">'+w.curve.map(p=>'<polygon points="'+p.oblique.map(([x,z])=>[ox+(x+home.width/2)*scale,oy+(z+home.depth/2)*scale].join(',')).join(' ')+'" fill="#7eafbf"/>').join('')+'</g>';
 if(!w.bay){ // plain window: frame rect + double glass lines in the wall opening
  const cx=ox+(w.x+home.width/2)*scale,cy=oy+(w.z+home.depth/2)*scale;
  const title=`<title>窗 · 寬 ${(w.width_m||Math.max(w.w,w.d)).toFixed(2)} m</title>`;
  const lines=[-.28,.28].map(f=>w.horizontal
   ?`<line x1="${(cx-w.w*scale/2).toFixed(1)}" y1="${(cy+f*w.d*scale).toFixed(1)}" x2="${(cx+w.w*scale/2).toFixed(1)}" y2="${(cy+f*w.d*scale).toFixed(1)}" stroke="#a8d4e6" stroke-width="2"/>`
   :`<line x1="${(cx+f*w.w*scale).toFixed(1)}" y1="${(cy-w.d*scale/2).toFixed(1)}" x2="${(cx+f*w.w*scale).toFixed(1)}" y2="${(cy+w.d*scale/2).toFixed(1)}" stroke="#a8d4e6" stroke-width="2"/>`).join('');
  return `<g data-opening="window">${title}${draw(w)}${lines}</g>`;
 }
 if(w.bay.seat){
  const polygon=(ring,color)=>'<polygon points="'+ring.map(([x,z])=>[(ox+(x+home.width/2)*scale).toFixed(1),(oy+(z+home.depth/2)*scale).toFixed(1)].join(',')).join(' ')+'" fill="'+color+'"/>';
  return '<g data-opening="window" data-window-kind="bay">'+polygon(w.bay.seat,'#d5ddd4')+windowPanels(w).map(p=>polygon(p.oblique,'#7eafbf')).join('')+'</g>';
 }
 const seat=w.bay.seatFootprint;
 return '<g data-opening="window" data-window-kind="bay"><rect x="'+(ox+(seat.x0+home.width/2)*scale).toFixed(1)+'" y="'+(oy+(seat.y0+home.depth/2)*scale).toFixed(1)+'" width="'+((seat.x1-seat.x0)*scale).toFixed(1)+'" height="'+((seat.y1-seat.y0)*scale).toFixed(1)+'" fill="#d5ddd4"/>'+windowPanels(w).map(p=>draw(p)).join('')+'</g>';
 }).join('');}
