import {CATALOG,validateRoom,itemBounds,layoutOpenings,furnitureFront} from './domain.js';
import {MOBILITY_PROFILES,planCirculation,createRoutePlanner,roomPolygon,roomPolygonInfo,roomArea,pointInPolygon,polygonDistance,segmentInPolygon,itemInPolygon,itemCorners,isCircle,circleRadius,isTvScreen} from './circulation-domain.js';
export {isCircle,circleRadius,isTvScreen};

export const FIXED_TYPES=new Set(['sink','cooktop','stove']);

// Reachability denominator口径: only destination furniture counts — pieces a
// person walks to and uses. Excluded: decor (rug/plant/lamp), companion
// pieces whose front is not a destination (table = coffee/side/bedside
// table and dining = dining table: both are reached via their seats and
// scored by seat spacing; a dining table has no single front, and counting
// it plus its six chairs made real dining sets read 0/10 in plan-test-v2),
// stool/ottoman, and locked built-in storage (fixed cabinets: their front
// point often lands inside a cabinet run, and they cannot move anyway).
// The explicitly selected target always counts, whatever its type, so a
// user can still ask for a route to a stool, a dining table or a fixed
// cabinet (access points below define how those are reached).
const NON_ROUTE_TYPES=new Set(['rug','plant','lamp','table','dining','stool']);
const LOCKED_STORAGE_TYPES=new Set(['cabinet','wardrobe','bookshelf']);
export const routeTargets=(items,targetId)=>items.filter(i=>i.id===targetId
 // A tv_screen is watched from the sofa, not walked to: out of the
 // denominator whatever carrier type the import used (lamp/cabinet/tv),
 // unless explicitly selected as the target.
 ||(!isTvScreen(i)&&!NON_ROUTE_TYPES.has(i.type)&&!(i.locked&&LOCKED_STORAGE_TYPES.has(i.type))));

export function validateOptimizationInput(body){
 validateRoom(body.room);
 // Polygon rooms are measured by polygon area, not the bounding rectangle
 // (an L-shaped room's bbox can be 2-3x its floor area). Malformed polygons
 // throw here via roomPolygon instead of silently planning in the bbox.
 if(roomArea(body.room)>160||body.room.width>20||body.room.depth>20)throw new Error('Layout Agent 暫支援 160 m² 內的單間空間。');
 if(!Array.isArray(body.items)||!body.items.length||body.items.length>24)throw new Error('Layout Agent 每間支援 1–24 件家具。');
 const ids=new Set();for(const i of body.items){if(!i||typeof i.id!=='string'||!i.id||i.id.length>160||ids.has(i.id)||!(CATALOG[i.type]||i.type==='tv')||!['w','d','h'].every(k=>Number.isFinite(i[k])&&i[k]>0&&i[k]<15)||!['x','z','rotation'].every(k=>Number.isFinite(i[k])&&Math.abs(i[k])<10000))throw new Error('目前家具資料不完整，未進行優化。');
  // Optional dataset-v1.3 fields: validate when present so malformed shape
  // data fails loudly instead of silently planning with the wrong footprint.
  if(i.shape!==undefined&&!['rectangle','circle','rounded_rectangle','curved_irregular'].includes(i.shape))throw new Error('目前家具資料不完整，未進行優化。');
  if(i.diameter_m!==undefined&&!(Number.isFinite(i.diameter_m)&&i.diameter_m>0&&i.diameter_m<15))throw new Error('目前家具資料不完整，未進行優化。');
  if(i.overlapAllowedWith!==undefined&&!(Array.isArray(i.overlapAllowedWith)&&i.overlapAllowedWith.length<=24&&i.overlapAllowedWith.every(id=>typeof id==='string'&&id.length<=160)))throw new Error('目前家具資料不完整，未進行優化。');
  if(i.underTable!==undefined&&typeof i.underTable!=='boolean')throw new Error('目前家具資料不完整，未進行優化。');
  if(i.subtype!==undefined&&!(typeof i.subtype==='string'&&i.subtype.length<=40))throw new Error('目前家具資料不完整，未進行優化。');
  ids.add(i.id);}
 const target=body.items.find(i=>i.id===body.config?.targetId);
 if(!MOBILITY_PROFILES[body.config?.profile]||!target||(['rug','plant','lamp'].includes(target.type)&&!isTvScreen(target)))throw new Error('請選擇使用需求及目的家具。');
 planCirculation(body,body.config);return body;
}

// --- Footprint overlap, with the chair-tuck model ---------------------------
// SAT checks actual rotated footprints. One deliberate model correction
// (plan-test-v2): a dining/desk chair tucked under its table is the normal
// resting state, and a round table imported as its square bounding box
// overlaps every correctly placed chair at the corners (real depths
// 0.07-0.26 m). So for a chair facing a table/dining/desk, the chair's
// front TUCK_DEPTH metres are treated as sliding under the tabletop: the
// overlap test uses the chair footprint shrunk from the front by that
// much. Everything else stays hard — chair side/back overlap, sofa-table,
// chair-chair and any overlap deeper than the tuck still count, and the
// chair centre must stay outside the table footprint. Trade-off: the
// optimizer may push chairs in to free corridor space; that is real
// behaviour, and chair reachability is judged at the pull-out point
// behind the chair (below), so tucking cannot fake access.
export const TUCK_DEPTH=.3;
const TUCK_TABLE_TYPES=new Set(['table','dining','desk']);
function tuckShrunk(chair,table){
 if(chair.type!=='chair'||!TUCK_TABLE_TYPES.has(table.type))return null;
 const f=furnitureFront(chair.rotation||0);
 const dx=table.x-chair.x,dz=table.z-chair.z,dist=Math.hypot(dx,dz);
 if(dist<.01||(f.x*dx+f.z*dz)/dist<.5)return null;
 // Chair centre inside the table footprint is swallowed, not tucked.
 if(isCircle(table)){if(Math.hypot(dx,dz)<=circleRadius(table))return null;}
 else{const a=(table.rotation||0)*Math.PI/180;
  const lx=dx*Math.cos(a)+dz*Math.sin(a),lz=-dx*Math.sin(a)+dz*Math.cos(a);
  if(Math.abs(lx)<table.w/2&&Math.abs(lz)<table.d/2)return null;}
 const tuck=Math.min(TUCK_DEPTH,chair.d*.6);
 return {...chair,d:chair.d-tuck,x:chair.x-f.x*tuck/2,z:chair.z-f.z*tuck/2};
}
// Shape-aware penetration: {depth, axis} with depth>0 when footprints
// overlap (axis is the minimum-translation direction, unsigned), depth<=0
// when separated. Rect-rect is SAT; circle footprints (shape:'circle',
// round tables/stools) use exact disk geometry instead of the square
// bounding box, whose corners falsely overlapped tucked chairs by
// millimetres in plan-test-v3. Applies the tuck model to chair/table and
// the dataset's explicit overlapAllowedWith / underTable permission.
function circleRectDepth(circle,rect){
 const r=circleRadius(circle),a=(rect.rotation||0)*Math.PI/180,c=Math.cos(a),sn=Math.sin(a);
 const dx=circle.x-rect.x,dz=circle.z-rect.z;
 const lx=dx*c+dz*sn,lz=-dx*sn+dz*c;
 const cx=Math.max(-rect.w/2,Math.min(rect.w/2,lx)),cz=Math.max(-rect.d/2,Math.min(rect.d/2,lz));
 const dist=Math.hypot(lx-cx,lz-cz);
 const toWorld=(ux,uz)=>[ux*c-uz*sn,ux*sn+uz*c];
 if(dist>1e-9)return {depth:r-dist,axis:toWorld((lx-cx)/dist,(lz-cz)/dist)};
 // Circle centre inside the rectangle: penetration is radius plus the
 // distance to the nearest edge.
 const edgeX=rect.w/2-Math.abs(lx),edgeZ=rect.d/2-Math.abs(lz);
 return edgeX<edgeZ
  ?{depth:r+edgeX,axis:toWorld(Math.sign(lx)||1,0)}
  :{depth:r+edgeZ,axis:toWorld(0,Math.sign(lz)||1)};
}
function shapeDepth(a,b){
 if(isCircle(a)&&isCircle(b)){
  const dx=b.x-a.x,dz=b.z-a.z,dist=Math.hypot(dx,dz);
  return {depth:circleRadius(a)+circleRadius(b)-dist,
   axis:dist>1e-9?[dx/dist,dz/dist]:[1,0]};
 }
 if(isCircle(a))return circleRectDepth(a,b);
 if(isCircle(b))return circleRectDepth(b,a);
 let best=Infinity,axis=[1,0];
 for(const item of [a,b])for(const turn of [0,90]){
  const t=((item.rotation||0)+turn)*Math.PI/180,x=Math.cos(t),z=Math.sin(t);
  const radius=i=>{const r=(i.rotation||0)*Math.PI/180;
   return Math.abs(x*Math.cos(r)+z*Math.sin(r))*i.w/2+Math.abs(-x*Math.sin(r)+z*Math.cos(r))*i.d/2;};
  const overlap=radius(a)+radius(b)-Math.abs((a.x-b.x)*x+(a.z-b.z)*z);
  if(overlap<best){best=overlap;axis=[x,z];}
 }
 return {depth:best,axis};
}
// Explicit dataset permission (overlapAllowedWith, mutual in v1.3, or the
// chair's underTable flag) exempts a chair/table pair beyond the generic
// tuck model — diagonal chairs at a round table, deeper real tucks — but
// only inside guardrails, so the exemption cannot be used to hide a chair
// inside a table to fake corridor space: chair must face the table, its
// centre must stay outside the table footprint, and raw penetration is
// capped (real v1.3 tuck depths are <=0.243 m; cap leaves headroom).
// underTable alone is permission only against a table/dining/desk pair,
// never a blanket overlap licence; other pairs (sofa-table, chair-chair,
// door zones) are never exempt.
export const ALLOWED_TUCK_MAX=.4;
function allowedTuck(a,b){
 const chair=a.type==='chair'?a:b.type==='chair'?b:null;
 if(!chair)return false;
 const table=chair===a?b:a;
 if(!TUCK_TABLE_TYPES.has(table.type))return false;
 const listed=(Array.isArray(a.overlapAllowedWith)&&a.overlapAllowedWith.includes(b.id))
  ||(Array.isArray(b.overlapAllowedWith)&&b.overlapAllowedWith.includes(a.id));
 if(!listed&&!chair.underTable)return false;
 const f=furnitureFront(chair.rotation||0);
 const dx=table.x-chair.x,dz=table.z-chair.z,dist=Math.hypot(dx,dz);
 if(dist<.01||(f.x*dx+f.z*dz)/dist<.5)return false;
 if(isCircle(table))return dist>circleRadius(table);
 const t=(table.rotation||0)*Math.PI/180;
 const lx=dx*Math.cos(t)+dz*Math.sin(t),lz=-dx*Math.sin(t)+dz*Math.cos(t);
 return Math.abs(lx)>=table.w/2||Math.abs(lz)>=table.d/2;
}
export function overlapDepth(a,b){
 if(a.type==='rug'||b.type==='rug')return {depth:-Infinity,axis:[1,0]};
 if(allowedTuck(a,b)){
  const raw=shapeDepth(a,b);
  if(raw.depth<=ALLOWED_TUCK_MAX)return {depth:Math.min(raw.depth,0),axis:raw.axis,allowed:true};
 }
 const aa=tuckShrunk(a,b)||a,bb=tuckShrunk(b,a)||b;
 return shapeDepth(aa,bb);
}
export function overlaps(a,b){return overlapDepth(a,b).depth>1e-6;}

// --- Seat focus -------------------------------------------------------------
// The table/desk a seat is used with: nearest companion within reach, not
// merely the first table in the items array (plan-test-v2: dining chairs
// were judged against a side table listed before the dining table).
export function seatFocus(seat,items){
 const candidates=items.filter(i=>i.id!==seat.id
  &&(i.type==='desk'&&seat.type==='chair'||i.type==='table'||i.type==='dining'));
 if(!candidates.length)return null;
 candidates.sort((a,b)=>edgeGap(seat,a)-edgeGap(seat,b));
 const nearest=candidates[0];
 // A seat metres from the nearest table is a lounge seat, not a badly
 // placed dining chair: no focus beyond companion distance.
 return edgeGap(seat,nearest)<1.2?nearest:null;
}

// --- Access口径 -------------------------------------------------------------
// planCirculation asks for a full corridor-width clear zone in front of
// the target. That is the right raw question for a cabinet front, but the
// wrong use model for several pieces (plan-test-v2 real layouts read
// 0/10): a sofa's front zone is where the coffee table belongs, a dining
// chair is approached from behind and pulled out, a bed is entered from
// the side, and a storage front is used standing close, not a corridor
// radius away. The effective口径 therefore tries, in order:
//   1. the raw front route (unchanged planCirculation口径);
//   2. use-shaped access points (behind/side a chair, beside a bed,
//      close in front of storage, around a dining table) reached by a
//      full-width corridor plus a short final approach segment;
//   3. for seats, the front route with the companion table removed as an
//      obstacle for that target only (the original seat-access口径).
// Access points sit ACCESS_OFFSET from the footprint edge (a standing /
// transfer position, per profile) and must keep ACCESS_CLEARANCE from
// every other obstacle and wall, with the approach segment keeping the
// same clearance — so a point inside other furniture, or reachable only
// by crossing furniture, never counts. The corridor itself never narrows:
// only the final approach does. Raw results are always reported
// alongside; planCirculation itself keeps its front口径.
const SEAT_TYPES=new Set(['sofa','chair']);
const COMPANION_TYPES=new Set(['table','dining']);
export const ACCESS_OFFSET={standard:.28,senior:.3,wheelchair:.4};
export const ACCESS_CLEARANCE={standard:.18,senior:.2,wheelchair:.3};
// Axis-aligned edge gap between two rotated footprints (bounds approximation,
// same convention as domain.js gapBetween).
const boundsCache=new WeakMap();
function boundsOf(item){
 const cached=boundsCache.get(item);
 if(cached&&cached.w===item.w&&cached.d===item.d&&cached.rotation===item.rotation)
  return cached.bounds;
 const bounds=itemBounds(item);
 boundsCache.set(item,{w:item.w,d:item.d,rotation:item.rotation,bounds});
 return bounds;
}
export function edgeGap(a,b){
 if(isCircle(a)&&isCircle(b))
  return Math.hypot(a.x-b.x,a.z-b.z)-circleRadius(a)-circleRadius(b);
 if(isCircle(a)||isCircle(b)){
  // True edge gap to the disk: centre distance minus radius minus the
  // rectangle's support radius toward the circle centre. Negative means
  // tucked under the round tabletop by that much (chairGap band口径).
  const circle=isCircle(a)?a:b,rect=circle===a?b:a;
  const dx=circle.x-rect.x,dz=circle.z-rect.z,dist=Math.hypot(dx,dz)||1;
  const t=(rect.rotation||0)*Math.PI/180;
  const lx=(dx/dist)*Math.cos(t)+(dz/dist)*Math.sin(t);
  const lz=-(dx/dist)*Math.sin(t)+(dz/dist)*Math.cos(t);
  const support=Math.abs(lx)*rect.w/2+Math.abs(lz)*rect.d/2;
  return dist-circleRadius(circle)-support;
 }
 const ab=boundsOf(a),bb=boundsOf(b);
 return Math.max(Math.abs(a.x-b.x)-(ab.w+bb.w)/2,Math.abs(a.z-b.z)-(ab.d+bb.d)/2);
}
// Tables sitting in front of a seat within reach distance, nearest first.
export function companionsOf(seat,items){
 const f=furnitureFront(seat.rotation||0);
 return items.filter(i=>COMPANION_TYPES.has(i.type)&&i.id!==seat.id)
  .filter(i=>{
   const dx=i.x-seat.x,dz=i.z-seat.z;
   const along=dx*f.x+dz*f.z;
   const side=Math.abs(-dx*f.z+dz*f.x);
   return along>0&&edgeGap(seat,i)<0.9&&side<(seat.w+i.w)/2;
  })
  .sort((a,b)=>edgeGap(seat,a)-edgeGap(seat,b));
}
// Chairs sitting in front of a desk (the desk is used from the chair spot).
function deskChairs(desk,items){
 const f=furnitureFront(desk.rotation||0);
 return items.filter(i=>i.type==='chair'&&i.id!==desk.id)
  .filter(i=>{
   const dx=i.x-desk.x,dz=i.z-desk.z;
   return dx*f.x+dz*f.z>0&&edgeGap(desk,i)<0.9;
  });
}
// Use-shaped standing points for a piece, in preference order.
export function accessPointsFor(item,profile='senior'){
 const offset=ACCESS_OFFSET[profile]??ACCESS_OFFSET.senior;
 const clearance=ACCESS_CLEARANCE[profile]??ACCESS_CLEARANCE.senior;
 const f=furnitureFront(item.rotation||0);
 const right={x:f.z,z:-f.x};
 const at=(along,side)=>({point:[
   item.x+f.x*along+right.x*side,
   item.z+f.z*along+right.z*side],clearance,maxConnect:.85});
 const front=item.d/2+offset,back=-(item.d/2+offset);
 const side=item.w/2+offset;
 switch(item.type){
  case 'chair':
   // Pull-out point behind the chair first, then rear diagonals and
   // sides (entering from the side when the back is against a wall).
   return [at(back,0),at(back,item.w/2),at(back,-item.w/2),
    at(-item.d*.1,side),at(-item.d*.1,-side)];
  case 'bed':
   // Beside the bed near the head/middle (front = foot), then the foot.
   return [at(-item.d/6,side),at(-item.d/6,-side),
    at(item.d/6,side),at(item.d/6,-side),at(front,0)];
  case 'sofa':
   return [at(0,side),at(0,-side),at(front,0)];
  case 'dining':case 'table':
   return [at(front,-item.w/4),at(front,item.w/4),at(back,-item.w/4),
    at(back,item.w/4),at(0,side),at(0,-side),at(front,0),at(back,0)];
  default:
   // Storage, desk, appliances: standing close in front of the piece.
   return [at(front,0),at(front,item.w/4),at(front,-item.w/4)];
 }
}
// Route variants for one target, raw first. `kind` labels the口径 that
// succeeded so reporting can say how a piece is reachable.
function routeVariants(project,config,target){
 const step=config.step??.15;
 const radius=(MOBILITY_PROFILES[config.profile]||MOBILITY_PROFILES.senior).width/2;
 const a=(target.rotation||0)*Math.PI/180,front=target.d/2+radius+step;
 const rawGoal={point:[target.x-Math.sin(a)*front,target.z+Math.cos(a)*front],
  clearance:radius,maxConnect:step*1.6};
 const variants=[{kind:'raw',goalPoints:[rawGoal]}];
 const access={kind:'access',goalPoints:accessPointsFor(target,config.profile)};
 // A seat facing a wall is not usable from behind: pull-out/side access
 // only counts when the seated person would face into the room.
 if(SEAT_TYPES.has(target.type)){
  const f=furnitureFront(target.rotation||0);
  const frontPoint=[target.x+f.x*(target.d/2+.3),target.z+f.z*(target.d/2+.3)];
  const poly=roomPolygon(project.room);
  const facesRoom=poly?pointInPolygon(frontPoint,poly)
   :Math.abs(frontPoint[0])<=project.room.width/2
    &&Math.abs(frontPoint[1])<=project.room.depth/2;
  if(!facesRoom)access.goalPoints=[];
 }
 if(target.type==='sofa'){
  const companions=companionsOf(target,project.items);
  if(companions.length)variants.push({kind:'companion',
   goalPoints:[rawGoal],excludeIds:companions.map(i=>i.id)});
  variants.push(access);
 }else if(target.type==='chair'){
  variants.push(access);
  const companions=companionsOf(target,project.items);
  if(companions.length)variants.push({kind:'companion',
   goalPoints:[rawGoal],excludeIds:companions.map(i=>i.id)});
 }else if(target.type==='desk'){
  variants.push(access);
  const chairs=deskChairs(target,project.items);
  if(chairs.length)variants.push({kind:'companion',
   goalPoints:[rawGoal,...access.goalPoints],excludeIds:chairs.map(i=>i.id)});
 }else{
  variants.push(access);
 }
 return variants;
}
// Batch assessment of every route target on one shared planner: raw and
// effective results per target. Only the selected target pays for a
// shortcut path; other targets report reachability + approximate length.
export function assessRoutes(project,config,targets){
 // Finer grid than the UI route checker: at step .15 a channel only
 // ~0.1 m wider than the profile width can fall between grid phases and
 // read as separated (plan-test-v2 son's room: 1.0 m band, senior .9).
 // Batch planning makes step .1 affordable; search and arbitration share
 // this口径 so their verdicts cannot diverge.
 const cfg={...config,step:config.step??.1};
 const planner=createRoutePlanner(project,cfg);
 return targets.map(target=>{
  const variants=routeVariants(project,cfg,target);
  const wantPath=target.id===config.targetId;
  const empty={ok:false,path:[],length:0,turns:0,width:planner.width,
   profile:planner.profile,startPoint:planner.startPoint};
  if(planner.empty)return {id:target.id,type:target.type,
   raw:{...empty,reason:planner.empty},effective:{...empty,reason:planner.empty},
   adjusted:false,accessKind:null,companionIds:[]};
  const raw={...empty,...planner.routeVariant(variants[0],wantPath)};
  if(raw.ok)return {id:target.id,type:target.type,raw,effective:raw,
   adjusted:false,accessKind:'raw',companionIds:[],bottleneck:1};
  for(let v=1;v<variants.length;v++){
   const alt=planner.routeVariant(variants[v],wantPath);
   if(alt.ok)return {id:target.id,type:target.type,raw,
    effective:{...empty,...alt},adjusted:true,accessKind:variants[v].kind,
    companionIds:variants[v].excludeIds||[],bottleneck:1};
  }
  // Access gradient for search scoring: reachable through a narrower
  // corridor (75%/50% of profile width) earns partial credit, so opening
  // a blocked corridor has a slope before it fully opens. Arbitration
  // reachable counts only full width.
  let bottleneck=0;
  const accessVariant=variants.find(v=>v.kind==='access');
  if(accessVariant)for(const scale of [.75,.5]){
   if(planner.routeVariant({...accessVariant,widthScale:scale},false).ok){
    bottleneck=scale;break;
   }
  }
  return {id:target.id,type:target.type,raw,effective:raw,adjusted:false,
   accessKind:null,companionIds:[],bottleneck};
 });
}
export function seatAccessRoute(project,config,targetId){
 const target=project.items.find(i=>i.id===targetId);
 if(!target)return {raw:planCirculation(project,{...config,targetId}),
  effective:null,adjusted:false};
 const [route]=assessRoutes(project,config,[target]);
 // Full raw shape (visited/rugs/reason) for standalone callers, on the
 // same grid step as the batch assessment.
 const raw=planCirculation(project,{...config,step:config.step??.1,targetId});
 return {raw,effective:raw.ok?raw:route.effective,adjusted:route.adjusted,
  accessKind:route.accessKind,companionIds:route.companionIds};
}

// Dual-口径 assessment: `reachable`/`target.ok` are the effective
// (access)口径 the search optimises; `rawReachable`/`target.rawOk` keep
// the strict planCirculation front口径 for reporting.
export function assessLayout(project,config){
 const routes=assessRoutes(project,config,routeTargets(project.items,config.targetId));
 const target=routes.find(r=>r.id===config.targetId);
 const empty={ok:false,length:0,turns:0,reason:'目的家具不存在。'};
 const raw=target?.raw||empty,effective=target?.effective||empty;
 return {
  reachable:routes.filter(r=>r.effective.ok).map(r=>r.id),
  rawReachable:routes.filter(r=>r.raw.ok).map(r=>r.id),
  total:routes.length,
  target:{
   ok:effective.ok,rawOk:raw.ok,adjusted:!!target?.adjusted,
   accessKind:target?.accessKind||null,
   length:effective.length||0,rawLength:raw.length||0,
   turns:effective.turns||0,reason:effective.reason,
  },
  route:effective,
  rawRoute:raw,
 };
}

// --- Hard validity, as graded violations ------------------------------------
// One source of truth for "is this layout legal": validateCandidate throws
// the first violation (hard gate for final output), while search scoring
// sums graded penalties over all of them so an invalid imported layout
// (tucked chairs beyond the model, a bed corner outside the polygon) has
// a slope to climb instead of a flat -1000 with no gradient
// (plan-test-v2: 8/12 runs rejected all 3000 candidates unchanged).
// Each violation carries `amount` in metres (overlap depth, out-of-room
// distance, facing shortfall scaled to metres) for the penalty and for
// repair moves in layout-search.
export function doorZonesFor(project,config){
 const poly=roomPolygon(project.room);
 return layoutOpenings(project.room).filter(o=>o.kind==='door').map(o=>{
  const horizontal=['top','bottom'].includes(o.edge);
  const length=horizontal?project.room.width:project.room.depth;
  const reach=Math.max(.8,(MOBILITY_PROFILES[config.profile]||MOBILITY_PROFILES.senior).width);
  const along=(o.offset+o.width/2-.5)*length;
  return {type:'door',
   x:horizontal?along:(o.edge==='left'?-1:1)*(project.room.width/2-reach/2),
   z:horizontal?(o.edge==='top'?-1:1)*(project.room.depth/2-reach/2):along,
   w:horizontal?o.width*length:reach,d:horizontal?reach:o.width*length,rotation:0};
 // Polygon rooms: a door zone whose centre falls in a notch is not a door
 // opening into this room (openings still reference bounding-rect edges),
 // so it does not reserve floor area. Furniture is already inside the
 // polygon, so an enforced zone only ever bites on real floor.
 }).filter(zone=>!poly||pointInPolygon([zone.x,zone.z],poly));
}
// Import tolerance口径 (plan-test-v4): designer symbols for wall-hugging
// pieces routinely cross the fitted wall-face line by a few centimetres
// (locked tv_screen 0.059-0.086 m, fixed cabinets 0.021-0.092 m in the
// real layouts), and a locked piece cannot be repaired by moving it, so
// that offset made every candidate permanently invalid and the optimizer
// returned improved:false for 12/12 wallFace runs. A bounds excursion of
// at most IMPORT_BOUNDS_TOLERANCE is therefore tolerated — not a
// violation — only for pieces that cannot simply be nudged inside:
// locked / fixed-type pieces (any candidate moving them already fails
// the fixed check) and a tv_screen still at its imported position (a
// wall-mounted screen whose centre is defined on the wall line; once the
// search moves it, the strict bound applies again, so the tolerance
// cannot be farmed for floor space). Movable furniture gets no tolerance:
// repair/search can move it inside, and did (sofas 0.074/0.090 m out).
// Beyond the tolerance the layout stays invalid exactly as before.
// Tolerated excursions are reported in diagnostics, never silently
// swallowed, and placements are not rewritten (no hidden snap).
export const IMPORT_BOUNDS_TOLERANCE=.1;
// A movable piece further out than this is unlikely to be a symbol/wall
// offset; diagnostics flag it as a possible polygon-fit defect (the
// plan-test-v4 son's-room wallFace cut off the bay-window lobe, leaving
// the bed 0.176 m outside a polygon still marked ok).
export const LARGE_OUT_OF_BOUNDS=.15;
function importToleranceFor(item,old){
 if(!old)return 0;
 if(old.locked||FIXED_TYPES.has(old.type))return IMPORT_BOUNDS_TOLERANCE;
 if(isTvScreen(item)
  &&Math.hypot(item.x-old.x,item.z-old.z)<=.01
  &&Math.abs(((item.rotation-old.rotation)%360+360)%360)<=.5)
  return IMPORT_BOUNDS_TOLERANCE;
 return 0;
}
export function layoutViolationsDetailed(project,items,config,reference=project.items){
 const poly=roomPolygon(project.room);
 const violations=[];
 const tolerated=[];
 const refById=new Map(reference.map(i=>[i.id,i]));
 for(const item of items){
  const old=refById.get(item.id);
  const rotation=((item.rotation%360)+360)%360;
  if(old&&(old.locked||FIXED_TYPES.has(old.type))
   &&(Math.hypot(item.x-old.x,item.z-old.z)>.001
    ||Math.abs(rotation-((old.rotation%360)+360)%360)>.001))
   violations.push({kind:'fixed',ids:[item.id],
    amount:Math.hypot(item.x-old.x,item.z-old.z)+.1,message:'固定設備不能移動。'});
  // Out-of-room depth (metres past the wall line) vs penalty amount: the
  // amount keeps its historical +.02 polygon pad for scoring/repair, the
  // depth is the measured excursion the import tolerance is judged on.
  // depth=null means an edge spans a concave notch with all corners
  // inside — not a wall-line offset, never tolerated.
  let depth=0,amount=0;
  if(poly){
   if(!itemInPolygon(item,poly)){
    if(isCircle(item)){
     const dc=polygonDistance([item.x,item.z],poly);
     depth=pointInPolygon([item.x,item.z],poly)?circleRadius(item)-dc:dc+circleRadius(item);
     amount=depth+.02;
    }else{
     const out=itemCorners(item).filter(p=>!pointInPolygon(p,poly))
      .map(p=>polygonDistance(p,poly));
     depth=out.length?Math.max(...out):null;
     amount=(depth??.1)+.02;
    }
   }
  }else{
   const b=isCircle(item)?{w:circleRadius(item)*2,d:circleRadius(item)*2}:itemBounds(item);
   depth=Math.max(Math.abs(item.x)+b.w/2-project.room.width/2,
    Math.abs(item.z)+b.d/2-project.room.depth/2,0);
   amount=depth;
  }
  if(amount>.0001){
   const tolerance=importToleranceFor(item,old);
   if(tolerance&&depth!==null&&depth<=tolerance+1e-9)
    tolerated.push({kind:'bounds',ids:[item.id],depth,tolerance,
     locked:!!(old&&(old.locked||FIXED_TYPES.has(old.type))),
     tvScreen:isTvScreen(item),
     message:'貼牆/鎖定家具超出牆面線在匯入容差內，已按原位接受。'});
   else violations.push({kind:'bounds',ids:[item.id],amount,depth,
    message:'家具超出房間邊界。'});
  }
 }
 for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){
  const {depth,axis}=overlapDepth(items[i],items[j]);
  if(depth>1e-6)violations.push({kind:'overlap',ids:[items[i].id,items[j].id],
   amount:depth,axis,message:'家具占地重疊。'});
 }
 for(const zone of doorZonesFor(project,config)){
  for(const item of items){
   const {depth,axis}=overlapDepth(item,zone);
   if(depth>1e-6)violations.push({kind:'door',ids:[item.id],zone,
    amount:depth,axis,message:'門口通行區被家具阻擋。'});
  }
 }
 // Wall-facing storage and seating must retain their use direction.
 for(const item of items){
  const old=refById.get(item.id);
  // A tv_screen's front is the screen face: facing a wall is unusable,
  // same hard rule as storage fronts (carrier type may be lamp/cabinet).
  if(['bed','cabinet','bookshelf','desk','wardrobe'].includes(item.type)||isTvScreen(item)){
   const f=furnitureFront(item.rotation);
   const front=[item.x+f.x*(item.d/2+.3),item.z+f.z*(item.d/2+.3)];
   // Polygon: the front point must be inside the room and reachable from
   // the piece without crossing a notch wall (facing across a notch into
   // the other arm is still facing a wall).
   const frontOk=poly?pointInPolygon(front,poly)&&segmentInPolygon([item.x,item.z],front,poly)
    :Math.abs(front[0])<=project.room.width/2&&Math.abs(front[1])<=project.room.depth/2;
   // Same import offset, front view: a tolerated wall-hugging piece sits
   // a few cm inside the wall line, so the centre->front segment crosses
   // the boundary even though the front point itself is in the room (the
   // locked tv_screens in plan-test-v4). That crossing alone is not
   // facing a wall; a front point outside the polygon still is.
   if(!frontOk&&poly&&pointInPolygon(front,poly)
    &&tolerated.some(t=>t.kind==='bounds'&&t.ids[0]===item.id)){
    tolerated.push({kind:'front',ids:[item.id],
     tolerance:IMPORT_BOUNDS_TOLERANCE,
     locked:!!(old&&(old.locked||FIXED_TYPES.has(old.type))),
     tvScreen:isTvScreen(item),
     message:'貼牆/鎖定家具正面點在房內，中心至正面的連線穿牆屬匯入容差。'});
   }else if(!frontOk){
    const outside=poly?(pointInPolygon(front,poly)?.15:polygonDistance(front,poly))
     :Math.max(Math.abs(front[0])-project.room.width/2,
       Math.abs(front[1])-project.room.depth/2);
    violations.push({kind:'front',ids:[item.id],amount:.1+Math.max(0,outside),
     message:'家具正面朝向牆壁，無法使用。'});
   }
  }
  if(['chair','sofa'].includes(item.type)&&old){
   const focus=seatFocus(item,items);
   const oldFocus=focus&&refById.get(focus.id);
   if(focus&&oldFocus){
    const cosOf=(seat,at)=>{const f=furnitureFront(seat.rotation);
     const d=Math.hypot(at.x-seat.x,at.z-seat.z);
     return d>.01?(f.x*(at.x-seat.x)+f.z*(at.z-seat.z))/d:1;};
    // Only a seat that was properly facing its focus is held to it; a
    // marginal original angle (cos in (0,.35)) must not freeze the seat
    // or condemn the untouched imported layout.
    if(cosOf(old,oldFocus)>=.35&&cosOf(item,focus)<.35)
     violations.push({kind:'facing',ids:[item.id,focus.id],
      amount:(.35-cosOf(item,focus))*.3,message:'座位背對原有使用區。'});
   }
  }
 }
 return {violations,tolerated};
}
export function layoutViolations(project,items,config,reference=project.items){
 return layoutViolationsDetailed(project,items,config,reference).violations;
}

// --- Diagnostics外露 (plan-test-v4 limitation 5) ------------------------------
// improved:false used to be indistinguishable between "already optimal"
// and "the imported geometry is broken" (locked pieces outside the fitted
// polygon). layoutDiagnostics is the sanitised, JSON-safe summary that
// search/choose/API results now carry as an added `diagnostics` field:
// every violation with kind/ids/amount, every tolerated import offset,
// the locked-out-of-bounds list, and fit self-check warnings that point
// at polygon-fitting defects instead of blaming the layout. Response
// shapes only gain fields; nothing existing is renamed or removed.
const round3=v=>Math.round(v*1000)/1000;
export function layoutDiagnostics(project,items,config,reference=project.items){
 const {violations,tolerated}=layoutViolationsDetailed(project,items,config,reference);
 const refById=new Map(reference.map(i=>[i.id,i]));
 const isLocked=id=>{const old=refById.get(id);
  return !!(old&&(old.locked||FIXED_TYPES.has(old.type)));};
 const clean=v=>({kind:v.kind,ids:v.ids,amount:round3(v.amount),
  ...(v.depth!=null?{depth:round3(v.depth)}:{}),
  locked:v.ids.some(isLocked),message:v.message});
 const lockedOutOfBounds=[];
 const fitWarnings=[];
 for(const t of tolerated)if(t.kind==='bounds'){
  if(t.locked)lockedOutOfBounds.push({id:t.ids[0],depth:round3(t.depth),tolerated:true});
  fitWarnings.push({code:'import-offset-tolerated',severity:'info',
   ids:t.ids,depth:round3(t.depth),
   message:`${t.ids[0]} 超出牆面線 ${round3(t.depth)} m，在匯入容差 ${IMPORT_BOUNDS_TOLERANCE} m 內，已按原位接受；建議核對牆面擬合或家具符號位置。`});
 }
 for(const v of violations){
  if(v.kind==='bounds'&&v.depth!=null){
   if(isLocked(v.ids[0])){
    lockedOutOfBounds.push({id:v.ids[0],depth:round3(v.depth),tolerated:false});
    fitWarnings.push({code:'locked-out-of-bounds',severity:'error',
     ids:v.ids,depth:round3(v.depth),
     message:`鎖定家具 ${v.ids[0]} 超出房間邊界 ${round3(v.depth)} m，超過匯入容差 ${IMPORT_BOUNDS_TOLERANCE} m 且不能移動；請核對牆面多邊形擬合（可能切掉飄窗/凹位）或家具位置。`});
   }else if(v.depth>LARGE_OUT_OF_BOUNDS){
    fitWarnings.push({code:'large-out-of-bounds',severity:'warning',
     ids:v.ids,depth:round3(v.depth),
     message:`家具 ${v.ids[0]} 超出房間邊界 ${round3(v.depth)} m，幅度大於一般符號/牆線偏移；可能是多邊形擬合切掉局部空間（如飄窗葉瓣）或家具位置錯誤，請核對。`});
   }
  }
  if(v.kind==='front'&&isLocked(v.ids[0]))
   fitWarnings.push({code:'locked-front-blocked',severity:'warning',
    ids:v.ids,
    message:`鎖定家具 ${v.ids[0]} 正面朝向牆壁且不能移動；請核對其朝向與牆面多邊形擬合。`});
 }
 return {
  valid:violations.length===0,
  violations:violations.map(clean),
  tolerated:tolerated.map(t=>({kind:t.kind,ids:t.ids,
   ...(t.depth!=null?{depth:round3(t.depth)}:{}),
   tolerance:t.tolerance,locked:t.locked,tvScreen:t.tvScreen,
   message:t.message})),
  lockedOutOfBounds,
  fitWarnings,
  polygon:roomPolygonInfo(project.room),
 };
}
// Why a run did/did not improve, in one machine-readable word. The
// distinction that matters to callers: 'invalid-import' (fix the import
// geometry / locked positions) vs 'already-optimal' (nothing to gain)
// vs 'no-improvement-found' (valid start, search could not open more —
// e.g. a genuinely narrow entry passage, which no tolerance should hide).
export function improvementReason({improved,beforeValid,reachable,total,targetOk}){
 if(improved)return 'improved';
 if(!beforeValid)return 'invalid-import';
 if(reachable>=total&&targetOk)return 'already-optimal';
 return 'no-improvement-found';
}
export function noImprovementMessage(reason,diagnostics){
 if(reason==='invalid-import'){
  const first=diagnostics?.violations?.[0];
  return `原布局不合法${first?`（${first.message.replace(/。$/,'')}：${first.ids.join('、')}）`:''}，未找到能修復的擺位，已保留原設計；請核對匯入幾何與鎖定家具位置，詳見 diagnostics。`;
 }
 if(reason==='already-optimal')
  return '原布局已全可達，未找到評分更好的擺位，已保留原設計。';
 return '搜尋未找到通過幾何檢查且評分更好的擺位，已保留原設計。';
}

export function validateCandidate(project,placements,config){
 if(!Array.isArray(placements)||placements.length!==project.items.length||new Set(placements.map(i=>i?.id)).size!==project.items.length)throw new Error('AI 必須保留每件家具，且不能重複。');
 const ids=new Set(project.items.map(i=>i.id));if(placements.some(i=>!i||!ids.has(i.id)||!['x','z','rotation'].every(k=>Number.isFinite(i[k])&&Math.abs(i[k])<10000)||Object.keys(i).some(k=>!['id','x','z','rotation','reason'].includes(k))))throw new Error('AI 只能調整現有家具的位置與朝向。');
 const items=project.items.map(old=>{const p=placements.find(p=>p.id===old.id);
  return {...old,x:p.x,z:p.z,rotation:((p.rotation%360)+360)%360};});
 const violations=layoutViolations(project,items,config,project.items);
 if(violations.length)throw new Error(violations[0].message);
 return items;
}

// Arbitration uses the same effective (access)口径 and the same validity
// definition as the search, so a candidate the search found better is not
// vetoed by a different口径. Improvements that count, in the open:
//   - reachability gained (no previously reachable piece lost), whether
//     or not the selected target itself opened yet;
//   - an invalid original made valid (imported layouts often start
//     illegal; fixing that is progress even before the target opens);
//   - a shorter / fewer-turn target route when it was already open.
// Raw counts are still reported. No verified improvement keeps the
// original.
export function chooseOptimization(project,candidates,config){
 const before=assessLayout(project,config);
 const beforeValid=layoutViolations(project,project.items,config,project.items).length===0;
 let best=null,rejected=0;
 for(const candidate of (Array.isArray(candidates)?candidates:[]).slice(0,3)){
  try{
   const items=validateCandidate(project,candidate.placements,config);
   const after=assessLayout({...project,items},config);
   if(before.reachable.some(id=>!after.reachable.includes(id)))
    throw new Error('可達性未改善。');
   const gained=after.reachable.length-before.reachable.length;
   const targetOpened=!before.target.ok&&after.target.ok;
   const madeValid=!beforeValid;
   const shorter=before.target.length-after.target.length;
   const fewer=before.target.turns-after.target.turns;
   const routeBetter=before.target.ok&&after.target.ok
    &&(shorter>.15||fewer>0&&shorter>=-.15);
   if(!(gained>0||madeValid||routeBetter))throw new Error('未取得可驗證的改善。');
   // Validity alone does not justify rearranging the whole room.
   const totalMovement=items.reduce((sum,i,n)=>sum
    +Math.hypot(i.x-project.items[n].x,i.z-project.items[n].z),0);
   if(gained<=0&&!routeBetter
    &&totalMovement>Math.max(2,project.items.length*.5))
    throw new Error('未取得可驗證的改善。');
   const improvement=gained>0?'reachability':madeValid?'validity':'route';
   const changes=items.flatMap((i,n)=>Math.hypot(i.x-project.items[n].x,i.z-project.items[n].z)>.01||Math.abs(i.rotation-project.items[n].rotation)>.5?[{id:i.id,name:i.name||CATALOG[i.type]?.name||i.type,distance:Math.hypot(i.x-project.items[n].x,i.z-project.items[n].z),rotation:i.rotation,reason:String(candidate.placements.find(p=>p.id===i.id)?.reason||'讓出通道與家具正面使用空間。').slice(0,160)}]:[]);
   const score=gained*1000+(targetOpened?100:0)+(madeValid?50:0)
    +(before.target.ok?shorter:0)+fewer*.12
    -changes.reduce((n,c)=>n+c.distance,0)*1;
   if(!best||score>best.score)best={items,after,changes,score,improvement};
  }catch{rejected++;}
 }
 const metrics=m=>({reachable:m.reachable.length,rawReachable:m.rawReachable.length,total:m.total,target:m.target});
 // Added field only: why the original stood as it did (violations,
 // tolerated import offsets, locked-out list, fit warnings), so an
 // improved:false caused by broken import geometry is not read as
 // "already optimal". See layoutDiagnostics.
 const beforeDiagnostics=layoutDiagnostics(project,project.items,config,project.items);
 const reason=improvementReason({improved:!!best,beforeValid,
  reachable:before.reachable.length,total:before.total,targetOk:before.target.ok});
 const diagnostics={reason,before:beforeDiagnostics};
 return best
  ?{improved:true,improvement:best.improvement,
    placements:best.items.map(({id,x,z,rotation})=>({id,x,z,rotation})),
    before:metrics(before),after:metrics(best.after),changes:best.changes,
    route:best.after.route,rawRoute:best.after.rawRoute,rejected,diagnostics}
  :{improved:false,before:metrics(before),after:metrics(before),changes:[],rejected,
    diagnostics,
    message:reason==='no-improvement-found'
     ?'未找到通過幾何檢查且更好的擺位，已保留原設計。可先移除多餘家具，或核對門位與尺寸。'
     :noImprovementMessage(reason,beforeDiagnostics)};
}
