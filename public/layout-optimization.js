import {CATALOG,validateRoom,itemBounds,layoutOpenings,furnitureFront} from './domain.js';
import {MOBILITY_PROFILES,planCirculation,roomPolygon,roomArea,pointInPolygon,segmentInPolygon,itemInPolygon} from './circulation-domain.js';

export const FIXED_TYPES=new Set(['sink','cooktop','stove']);

// Reachability denominator口径: only destination furniture counts — pieces a
// person walks to and uses from the front. Excluded: decor (rug/plant/lamp),
// companion pieces whose front is not a destination (table = coffee/side/
// bedside table, reached via its seat and scored by the sofa-table gap;
// stool/ottoman), and locked built-in storage (fixed cabinets: their front
// point often lands inside a cabinet run, and they cannot move anyway).
// The explicitly selected target always counts, whatever its type, so a
// user can still ask for a route to a stool or a fixed cabinet.
const NON_ROUTE_TYPES=new Set(['rug','plant','lamp','table','stool']);
const LOCKED_STORAGE_TYPES=new Set(['cabinet','wardrobe','bookshelf']);
export const routeTargets=(items,targetId)=>items.filter(i=>i.id===targetId
 ||(!NON_ROUTE_TYPES.has(i.type)&&!(i.locked&&LOCKED_STORAGE_TYPES.has(i.type))));

export function validateOptimizationInput(body){
 validateRoom(body.room);
 // Polygon rooms are measured by polygon area, not the bounding rectangle
 // (an L-shaped room's bbox can be 2-3x its floor area). Malformed polygons
 // throw here via roomPolygon instead of silently planning in the bbox.
 if(roomArea(body.room)>160||body.room.width>20||body.room.depth>20)throw new Error('Layout Agent 暫支援 160 m² 內的單間空間。');
 if(!Array.isArray(body.items)||!body.items.length||body.items.length>24)throw new Error('Layout Agent 每間支援 1–24 件家具。');
 const ids=new Set();for(const i of body.items){if(!i||typeof i.id!=='string'||!i.id||i.id.length>160||ids.has(i.id)||!CATALOG[i.type]||!['w','d','h'].every(k=>Number.isFinite(i[k])&&i[k]>0&&i[k]<15)||!['x','z','rotation'].every(k=>Number.isFinite(i[k])&&Math.abs(i[k])<10000))throw new Error('目前家具資料不完整，未進行優化。');ids.add(i.id);}
 const target=body.items.find(i=>i.id===body.config?.targetId);
 if(!MOBILITY_PROFILES[body.config?.profile]||!target||['rug','plant','lamp'].includes(target.type))throw new Error('請選擇使用需求及目的家具。');
 planCirculation(body,body.config);return body;
}
// SAT checks actual rotated footprints, without allowing an overlap tolerance.
export function overlaps(a,b){if(a.type==='rug'||b.type==='rug')return false;for(const angle of [a.rotation,b.rotation])for(const axis of [0,90]){const t=(angle+axis)*Math.PI/180,x=Math.cos(t),z=Math.sin(t),radius=i=>{const r=i.rotation*Math.PI/180;return Math.abs(x*Math.cos(r)+z*Math.sin(r))*i.w/2+Math.abs(-x*Math.sin(r)+z*Math.cos(r))*i.d/2;};if(Math.abs((a.x-b.x)*x+(a.z-b.z)*z)>=radius(a)+radius(b)-1e-6)return false;}return true;}

// --- Seat-access口径 --------------------------------------------------------
// planCirculation asks for a full corridor-width clear zone in front of the
// target. For a sofa that zone is exactly where the coffee table belongs,
// so a correct sofa+table grouping reads as "unreachable". The effective
// (seat-access)口径 separates sitting reachability from table reach: for a
// seat blocked only by a companion table in reach band, re-plan with that
// table removed as an obstacle for this target only. Raw results are always
// reported alongside; planCirculation itself is unchanged. This lives here
// (not layout-search) so arbitration and search share one口径.
const SEAT_TYPES=new Set(['sofa','chair']);
const COMPANION_TYPES=new Set(['table','dining']);
// Axis-aligned edge gap between two rotated footprints (bounds approximation,
// same convention as domain.js gapBetween).
export function edgeGap(a,b){
 const ab=itemBounds(a),bb=itemBounds(b);
 return Math.max(Math.abs(a.x-b.x)-(ab.w+bb.w)/2,Math.abs(a.z-b.z)-(ab.d+bb.d)/2);
}
// Tables sitting in front of a seat within reach distance.
export function companionsOf(seat,items){
 const f=furnitureFront(seat.rotation||0);
 return items.filter(i=>COMPANION_TYPES.has(i.type)&&i.id!==seat.id)
  .filter(i=>{
   const dx=i.x-seat.x,dz=i.z-seat.z;
   const along=dx*f.x+dz*f.z;
   const side=Math.abs(-dx*f.z+dz*f.x);
   return along>0&&edgeGap(seat,i)<0.9&&side<(seat.w+i.w)/2;
  });
}
export function seatAccessRoute(project,config,targetId){
 const raw=planCirculation(project,{...config,targetId});
 if(raw.ok)return {raw,effective:raw,adjusted:false};
 const target=project.items.find(i=>i.id===targetId);
 if(!target||!SEAT_TYPES.has(target.type))return {raw,effective:raw,adjusted:false};
 const companions=companionsOf(target,project.items);
 if(!companions.length)return {raw,effective:raw,adjusted:false};
 const ids=new Set(companions.map(i=>i.id));
 const reduced={...project,items:project.items.filter(i=>!ids.has(i.id))};
 const adjusted=planCirculation(reduced,{...config,targetId});
 return {raw,effective:adjusted.ok?adjusted:raw,adjusted:adjusted.ok,companionIds:[...ids]};
}

// Dual-口径 assessment: `reachable`/`target.ok` are the effective
// (seat-access)口径 the search optimises; `rawReachable`/`target.rawOk`
// keep the strict planCirculation口径 for reporting.
export function assessLayout(project,config){
 const routes=routeTargets(project.items,config.targetId).map(i=>{
  const {raw,effective,adjusted}=seatAccessRoute(project,config,i.id);
  return {id:i.id,raw,effective,adjusted};
 });
 const target=routes.find(r=>r.id===config.targetId);
 const empty={ok:false,length:0,turns:0,reason:'目的家具不存在。'};
 const raw=target?.raw||empty,effective=target?.effective||empty;
 return {
  reachable:routes.filter(r=>r.effective.ok).map(r=>r.id),
  rawReachable:routes.filter(r=>r.raw.ok).map(r=>r.id),
  total:routes.length,
  target:{
   ok:effective.ok,rawOk:raw.ok,adjusted:!!target?.adjusted,
   length:effective.length||0,rawLength:raw.length||0,
   turns:effective.turns||0,reason:effective.reason,
  },
  route:effective,
  rawRoute:raw,
 };
}

export function validateCandidate(project,placements,config){
 if(!Array.isArray(placements)||placements.length!==project.items.length||new Set(placements.map(i=>i?.id)).size!==project.items.length)throw new Error('AI 必須保留每件家具，且不能重複。');
 const ids=new Set(project.items.map(i=>i.id));if(placements.some(i=>!i||!ids.has(i.id)||!['x','z','rotation'].every(k=>Number.isFinite(i[k])&&Math.abs(i[k])<10000)||Object.keys(i).some(k=>!['id','x','z','rotation','reason'].includes(k))))throw new Error('AI 只能調整現有家具的位置與朝向。');
 const poly=roomPolygon(project.room);
 const items=project.items.map(old=>{const p=placements.find(p=>p.id===old.id),rotation=((p.rotation%360)+360)%360;const item={...old,x:p.x,z:p.z,rotation};if((old.locked||FIXED_TYPES.has(old.type))&&(Math.hypot(p.x-old.x,p.z-old.z)>.001||Math.abs(rotation-((old.rotation%360)+360)%360)>.001))throw new Error('固定設備不能移動。');
  // Polygon rooms: rotated corners inside and no edge spanning a notch.
  // Rectangle rooms keep the exact previous bounds check.
  if(poly){if(!itemInPolygon(item,poly))throw new Error('家具超出房間邊界。');}
  else{const b=itemBounds(item);if(Math.abs(item.x)+b.w/2>project.room.width/2+.0001||Math.abs(item.z)+b.d/2>project.room.depth/2+.0001)throw new Error('家具超出房間邊界。');}
  return item;});
 for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++)if(overlaps(items[i],items[j]))throw new Error('家具占地重疊。');
 for(const o of layoutOpenings(project.room).filter(o=>o.kind==='door')){const horizontal=['top','bottom'].includes(o.edge),length=horizontal?project.room.width:project.room.depth,reach=Math.max(.8,MOBILITY_PROFILES[config.profile].width),along=(o.offset+o.width/2-.5)*length;const zone={type:'door',x:horizontal?along:(o.edge==='left'?-1:1)*(project.room.width/2-reach/2),z:horizontal?(o.edge==='top'?-1:1)*(project.room.depth/2-reach/2):along,w:horizontal?o.width*length:reach,d:horizontal?reach:o.width*length,rotation:0};
  // Polygon rooms: a door zone whose centre falls in a notch is not a door
  // opening into this room (openings still reference bounding-rect edges),
  // so it does not reserve floor area. Furniture is already inside the
  // polygon, so an enforced zone only ever bites on real floor.
  if(poly&&!pointInPolygon([zone.x,zone.z],poly))continue;
  if(items.some(i=>overlaps(i,zone)))throw new Error('門口通行區被家具阻擋。');}
 // Wall-facing storage and seating must retain their use direction.
 for(const item of items){const old=project.items.find(i=>i.id===item.id);if(['bed','cabinet','bookshelf','desk','wardrobe'].includes(item.type)){const f=furnitureFront(item.rotation),front=[item.x+f.x*(item.d/2+.3),item.z+f.z*(item.d/2+.3)];
   // Polygon: the front point must be inside the room and reachable from
   // the piece without crossing a notch wall (facing across a notch into
   // the other arm is still facing a wall).
   const frontOk=poly?pointInPolygon(front,poly)&&segmentInPolygon([item.x,item.z],front,poly)
    :Math.abs(front[0])<=project.room.width/2&&Math.abs(front[1])<=project.room.depth/2;
   if(!frontOk)throw new Error('家具正面朝向牆壁，無法使用。');}
  if(['chair','sofa'].includes(item.type)){const focus=items.find(i=>i.type==='desk'&&item.type==='chair')||items.find(i=>['table','dining'].includes(i.type));if(focus){const facing=i=>{const f=furnitureFront(i.rotation),d=Math.hypot(focus.x-i.x,focus.z-i.z);return d>.01?(f.x*(focus.x-i.x)+f.z*(focus.z-i.z))/d:1;};const oldFocus=project.items.find(i=>i.id===focus.id),oldDirection=furnitureFront(old.rotation),wasFacing=oldFocus&&(oldDirection.x*(oldFocus.x-old.x)+oldDirection.z*(oldFocus.z-old.z))>0;if(wasFacing&&facing(item)<.35)throw new Error('座位背對原有使用區。');}}}
 return items;
}

// Arbitration uses the same effective (seat-access)口径 as the search, so a
// candidate the search found better is not vetoed by the stricter raw口径
// (e.g. a sofa whose coffee table occupies the raw front zone). Raw counts
// are still reported. No verified effective improvement keeps the original.
export function chooseOptimization(project,candidates,config){
 const before=assessLayout(project,config);let best=null,rejected=0;
 for(const candidate of (Array.isArray(candidates)?candidates:[]).slice(0,3)){try{const items=validateCandidate(project,candidate.placements,config),after=assessLayout({...project,items},config);if(!after.target.ok||before.reachable.some(id=>!after.reachable.includes(id)))throw new Error('可達性未改善。');const gained=after.reachable.length-before.reachable.length,shorter=before.target.length-after.target.length,fewer=before.target.turns-after.target.turns;if(!gained&&before.target.ok&&!(shorter>.15||fewer>0&&shorter>=-.15))throw new Error('未取得可驗證的改善。');const changes=items.flatMap((i,n)=>Math.hypot(i.x-project.items[n].x,i.z-project.items[n].z)>.01||Math.abs(i.rotation-project.items[n].rotation)>.5?[{id:i.id,name:i.name||CATALOG[i.type].name,distance:Math.hypot(i.x-project.items[n].x,i.z-project.items[n].z),rotation:i.rotation,reason:String(candidate.placements.find(p=>p.id===i.id)?.reason||'讓出通道與家具正面使用空間。').slice(0,160)}]:[]);const score=gained*1000+(before.target.ok?shorter:100)+fewer*.12-changes.reduce((n,c)=>n+c.distance,0)*1;if(!best||score>best.score)best={items,after,changes,score};}catch{rejected++;}}
 const metrics=m=>({reachable:m.reachable.length,rawReachable:m.rawReachable.length,total:m.total,target:m.target});
 return best?{improved:true,placements:best.items.map(({id,x,z,rotation})=>({id,x,z,rotation})),before:metrics(before),after:metrics(best.after),changes:best.changes,route:best.after.route,rejected}:{improved:false,before:metrics(before),after:metrics(before),changes:[],rejected,message:'未找到通過幾何檢查且更好的擺位，已保留原設計。可先移除多餘家具，或核對門位與尺寸。'};
}
