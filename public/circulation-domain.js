// Local geometric planning; widths are design targets, not certification.
import {layoutOpenings} from './domain.js';
// 三檔數值必須能說出來源：只有輪椅檔有法規可引，其餘兩檔是設計慣例。
// width 是「走道淨寬」，不是迴旋空間；迴旋另由 checkClearances 的 turning 檢查。
export const MOBILITY_PROFILES={standard:{name:'日常步行',width:.7,basis:'經驗值'},senior:{name:'適老步行',width:.9,basis:'經驗值'},wheelchair:{name:'輪椅／行動不便',width:1.05,basis:'《設計手冊》'}};
export function planningSignature(project){return JSON.stringify([project.id,project.activeRoomId,project.homeView,project.mobility,project.style,project.purpose,project.room,project.items.map(i=>[i.id,i.type,i.subtype||null,i.shape||null,i.diameter_m||null,i.w,i.d,i.x,i.z,i.rotation,i.locked])]);}
// --- Imported footprint shape / subtype (dataset v1.3) ---------------------
// Items may carry shape:'circle' with diameter_m (round dining/side tables,
// stools): their footprint is the disk, not the square bounding box the
// import w/d describe (bbox area overstates a circle by 4/pi and made
// correctly tucked chairs read as overlapping the table corners).
// shape:'rounded_rectangle'/'curved_irregular' keep the conservative bbox:
// no exact outline is imported, so shrinking them would invent geometry.
// subtype:'tv_screen' (or type:'tv') is a thin screen, not storage: it
// stays a route obstacle but leaves the reachability denominator and gets
// screen-facing scoring instead of cabinet-front treatment (see
// layout-optimization / layout-search).
export function isCircle(item){return item?.shape==='circle';}
export function circleRadius(item){
 const diameter=Number(item?.diameter_m);
 return Number.isFinite(diameter)&&diameter>0?diameter/2:Math.min(item.w,item.d)/2;
}
export function isTvScreen(item){return item?.subtype==='tv_screen'||item?.type==='tv';}
export function pointClearance(point,item){if(isCircle(item))return Math.max(0,Math.hypot(point[0]-item.x,point[1]-item.z)-circleRadius(item));const a=(item.rotation||0)*Math.PI/180,dx=point[0]-item.x,dz=point[1]-item.z,x=dx*Math.cos(a)+dz*Math.sin(a),z=-dx*Math.sin(a)+dz*Math.cos(a);return Math.hypot(Math.max(Math.abs(x)-item.w/2,0),Math.max(Math.abs(z)-item.d/2,0));}
// Exact distance between a line segment and a rotated furniture rectangle.
export function segmentClearance(a,b,item){
 if(isCircle(item)){const dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((item.x-a[0])*dx+(item.z-a[1])*dz)/(dx*dx+dz*dz||1)));return Math.max(0,Math.hypot(a[0]+dx*t-item.x,a[1]+dz*t-item.z)-circleRadius(item));}
 const angle=(item.rotation||0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle),local=p=>[(p[0]-item.x)*c+(p[1]-item.z)*s,-(p[0]-item.x)*s+(p[1]-item.z)*c];
 const p=local(a),q=local(b),hw=item.w/2,hd=item.d/2;
 if([p,q].some(v=>Math.abs(v[0])<=hw&&Math.abs(v[1])<=hd))return 0;
 const corners=[[-hw,-hd],[hw,-hd],[hw,hd],[-hw,hd]],cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
 const pointLine=(a,b,p)=>{const dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1)));return Math.hypot(a[0]+dx*t-p[0],a[1]+dy*t-p[1]);};
 let best=Infinity;for(let i=0;i<4;i++){const r=corners[i],t=corners[(i+1)%4];const overlap=Math.max(Math.min(p[0],q[0]),Math.min(r[0],t[0]))<=Math.min(Math.max(p[0],q[0]),Math.max(r[0],t[0]))&&Math.max(Math.min(p[1],q[1]),Math.min(r[1],t[1]))<=Math.min(Math.max(p[1],q[1]),Math.max(r[1],t[1]));if(overlap&&cross(p,q,r)*cross(p,q,t)<=0&&cross(r,t,p)*cross(r,t,q)<=0)return 0;best=Math.min(best,pointLine(p,q,r),pointLine(p,q,t),pointLine(r,t,p),pointLine(r,t,q));}return best;
}

// --- Room polygon -----------------------------------------------------------
// Optional project.room.polygon: [[x,z],...] in room-local coordinates (same
// frame as furniture x/z: origin at room centre, x right, z down/south),
// closed without repeating the first point. Absent polygon = the rectangle
// width×depth, with behaviour identical to before. width/depth remain the
// polygon bounding box dimensions and still drive entry edge/offset.
const cross2=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
// Proper crossing only: touching at endpoints or collinear overlap (furniture
// flush against a wall) does not count as crossing the boundary.
function segmentsCross(a,b,c,d){const s1=Math.sign(cross2(a,b,c)),s2=Math.sign(cross2(a,b,d)),s3=Math.sign(cross2(c,d,a)),s4=Math.sign(cross2(c,d,b));return s1*s2<0&&s3*s4<0;}
function pointSegmentDistance(p,a,b){const dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1)));return Math.hypot(a[0]+dx*t-p[0],a[1]+dy*t-p[1]);}
function segmentSegmentDistance(a,b,c,d){if(segmentsCross(a,b,c,d))return 0;return Math.min(pointSegmentDistance(a,c,d),pointSegmentDistance(b,c,d),pointSegmentDistance(c,a,b),pointSegmentDistance(d,a,b));}
// Lower bound on the distance between two axis-aligned boxes (0 when they
// overlap); lets distance scans skip exact segment maths for far edges.
function bboxGap(aMinX,aMinZ,aMaxX,aMaxZ,bMinX,bMinZ,bMaxX,bMaxZ){
 const dx=Math.max(bMinX-aMaxX,aMinX-bMaxX,0),dz=Math.max(bMinZ-aMaxZ,aMinZ-bMaxZ,0);
 return Math.hypot(dx,dz);
}

// Vertex budget (plan-test-v4): wallFace-fitted polygons arrive dense —
// the real 東湖客餐厅/儿子房 outlines carry 164/138 points and the old
// 64-vertex cap rejected the import outright. The working cap is now 256
// (those outlines are kept exact, no simplification), raw input may carry
// up to 1024 points, and anything denser than the working cap is
// Douglas-Peucker simplified with the smallest tolerance that fits, so a
// dense-but-valid import is never refused for vertex count alone. The
// simplification actually applied is reported by roomPolygonInfo and rides
// along in layout diagnostics; search cost is controlled by the worker
// budget model scaling with vertex count, plus the caches below.
export const MAX_POLYGON_INPUT_VERTICES=1024;
export const MAX_POLYGON_VERTICES=256;
const SIMPLIFY_TOLERANCES=[.01,.02,.03,.05,.08,.12,.2];
// Douglas-Peucker on a closed ring: anchor at vertex 0 and the vertex
// farthest from it, simplify both chains, keep every vertex whose distance
// to the simplified chain exceeds `tolerance`. Iterative (explicit stack)
// so dense inputs cannot overflow the call stack.
export function simplifyPolygon(poly,tolerance){
 const n=poly.length;
 if(n<4||!(tolerance>0))return poly.map(p=>[p[0],p[1]]);
 let far=0,farDist=-1;
 for(let i=1;i<n;i++){
  const dist=Math.hypot(poly[i][0]-poly[0][0],poly[i][1]-poly[0][1]);
  if(dist>farDist){farDist=dist;far=i;}
 }
 const keep=new Array(n).fill(false);
 keep[0]=keep[far]=true;
 const chain=(from,to)=>{ // indices walking forward (mod n) from->to
  const idx=[];
  for(let i=from;;i=(i+1)%n){idx.push(i);if(i===to)break;}
  const stack=[[0,idx.length-1]];
  while(stack.length){
   const [lo,hi]=stack.pop();
   if(hi-lo<2)continue;
   const a=poly[idx[lo]],b=poly[idx[hi]];
   let worst=-1,worstDist=tolerance;
   for(let k=lo+1;k<hi;k++){
    const dist=pointSegmentDistance(poly[idx[k]],a,b);
    if(dist>worstDist){worstDist=dist;worst=k;}
   }
   if(worst>=0){keep[idx[worst]]=true;stack.push([lo,worst],[worst,hi]);}
  }
 };
 chain(0,far);chain(far,0);
 return poly.filter((_,i)=>keep[i]).map(p=>[p[0],p[1]]);
}
function polygonSelfIntersects(poly){
 for(let i=0;i<poly.length;i++)for(let j=i+2;j<poly.length;j++){
  if(i===0&&j===poly.length-1)continue;
  if(segmentsCross(poly[i],poly[(i+1)%poly.length],poly[j],poly[(j+1)%poly.length]))return true;
 }
 return false;
}
// Validate + normalise room.polygon. Returns null when absent (rectangle
// room); throws on malformed data so bad imports fail loudly instead of
// silently planning in the bounding rectangle. Validation is O(n^2) in the
// vertex count and search evaluates the same room thousands of times, so
// the result is cached by the polygon array identity (rooms are treated as
// immutable during a search; a fresh import is a fresh array).
const polygonCache=new WeakMap();
const polygonInfoCache=new WeakMap();
export function roomPolygon(room){
 if(!room||room.polygon==null)return null;
 const raw=room.polygon;
 if(Array.isArray(raw)&&polygonCache.has(raw))return polygonCache.get(raw);
 if(!Array.isArray(raw)||raw.length<3||raw.length>MAX_POLYGON_INPUT_VERTICES)throw new Error('房間多邊形不正確。');
 const deduped=[];
 for(const p of raw){
  if(!Array.isArray(p)||p.length!==2||!p.every(v=>Number.isFinite(v)&&Math.abs(v)<100))throw new Error('房間多邊形不正確。');
  const point=[p[0],p[1]];
  if(!deduped.length||Math.hypot(point[0]-deduped.at(-1)[0],point[1]-deduped.at(-1)[1])>1e-9)deduped.push(point);
 }
 if(deduped.length>1&&Math.hypot(deduped[0][0]-deduped.at(-1)[0],deduped[0][1]-deduped.at(-1)[1])<=1e-9)deduped.pop();
 if(deduped.length<3||polygonArea(deduped)<=.05)throw new Error('房間多邊形不正確。');
 let poly=deduped,simplified=false,tolerance=null;
 if(deduped.length>MAX_POLYGON_VERTICES){
  // Dense import: smallest DP tolerance that fits the working cap with a
  // simple (non-self-intersecting) ring. If every tolerance either stays
  // over the cap or folds the ring, fall back to the exact raw outline
  // (when it is itself simple) rather than refusing the import; the
  // worker budget model then pays for the extra vertices.
  let chosen=null;
  for(const tol of SIMPLIFY_TOLERANCES){
   const candidate=simplifyPolygon(deduped,tol);
   if(candidate.length>MAX_POLYGON_VERTICES||candidate.length<3)continue;
   if(polygonArea(candidate)<=.05||polygonSelfIntersects(candidate))continue;
   chosen={candidate,tol};break;
  }
  if(chosen){poly=chosen.candidate;simplified=true;tolerance=chosen.tol;}
  else if(polygonSelfIntersects(deduped))throw new Error('房間多邊形不正確。');
 }else if(polygonSelfIntersects(deduped))throw new Error('房間多邊形不正確。');
 polygonCache.set(raw,poly);
 polygonInfoCache.set(raw,{
  inputVertices:raw.length,
  vertices:poly.length,
  simplified,
  tolerance,
  area:Math.round(polygonArea(poly)*10000)/10000,
  inputArea:Math.round(polygonArea(deduped)*10000)/10000,
 });
 return poly;
}
// How the working polygon relates to the imported one (vertex counts,
// whether DP simplification ran and at what tolerance). Null for rectangle
// rooms; throws exactly where roomPolygon throws.
export function roomPolygonInfo(room){
 if(!room||room.polygon==null)return null;
 roomPolygon(room);
 return {...polygonInfoCache.get(room.polygon)};
}
export function polygonArea(poly){let sum=0;for(let i=0;i<poly.length;i++){const [x,z]=poly[i],[nx,nz]=poly[(i+1)%poly.length];sum+=x*nz-nx*z;}return Math.abs(sum)/2;}
export function polygonBounds(poly){const xs=poly.map(p=>p[0]),zs=poly.map(p=>p[1]);return {minX:Math.min(...xs),maxX:Math.max(...xs),minZ:Math.min(...zs),maxZ:Math.max(...zs)};}
// Room floor area: polygon area when present, else the rectangle.
export function roomArea(room){const poly=roomPolygon(room);return poly?polygonArea(poly):room.width*room.depth;}
// Inclusive of the boundary (flush-against-wall corners count as inside).
export function pointInPolygon(p,poly){
 let inside=false;
 for(let i=0,j=poly.length-1;i<poly.length;j=i++){
  const [xi,zi]=poly[i],[xj,zj]=poly[j];
  if((zi>p[1])!==(zj>p[1])&&p[0]<(xj-xi)*(p[1]-zi)/(zj-zi)+xi)inside=!inside;
 }
 if(inside)return true;
 // Boundary points can ray-cast either way; count them as inside. The
 // bbox reject keeps this O(edges) scan to cheap comparisons.
 for(let i=0;i<poly.length;i++){
  const a=poly[i],b=poly[(i+1)%poly.length];
  if(p[0]<Math.min(a[0],b[0])-1e-7||p[0]>Math.max(a[0],b[0])+1e-7
   ||p[1]<Math.min(a[1],b[1])-1e-7||p[1]>Math.max(a[1],b[1])+1e-7)continue;
  if(pointSegmentDistance(p,a,b)<=1e-7)return true;
 }
 return false;
}
// Polygon edges with precomputed bboxes, cached per polygon: distance
// scans run per BFS edge / goal connection during search.
const edgeCache=new WeakMap();
function polyEdges(poly){
 let edges=edgeCache.get(poly);
 if(edges)return edges;
 edges=poly.map((a,i)=>{
  const b=poly[(i+1)%poly.length];
  return {a,b,minX:Math.min(a[0],b[0]),maxX:Math.max(a[0],b[0]),
   minZ:Math.min(a[1],b[1]),maxZ:Math.max(a[1],b[1])};
 });
 edgeCache.set(poly,edges);
 return edges;
}
// Distance to the polygon boundary (walls), inside or outside.
export function polygonDistance(p,poly){
 let best=Infinity;
 for(const e of polyEdges(poly)){
  if(bboxGap(p[0],p[1],p[0],p[1],e.minX,e.minZ,e.maxX,e.maxZ)>=best)continue;
  best=Math.min(best,pointSegmentDistance(p,e.a,e.b));
 }
 return best;
}
// Distance from a segment to the polygon boundary. A corridor of radius r
// around the segment stays inside the room iff an endpoint is inside and
// this distance is >= r (crossing the boundary would make it 0).
export function segmentPolygonDistance(a,b,poly){
 let best=Infinity;
 const minX=Math.min(a[0],b[0]),maxX=Math.max(a[0],b[0]),minZ=Math.min(a[1],b[1]),maxZ=Math.max(a[1],b[1]);
 for(const e of polyEdges(poly)){
  if(bboxGap(minX,minZ,maxX,maxZ,e.minX,e.minZ,e.maxX,e.maxZ)>=best)continue;
  best=Math.min(best,segmentSegmentDistance(a,b,e.a,e.b));
  if(best===0)break;
 }
 return best;
}
// Segment fully inside the polygon: no proper boundary crossing and the
// quarter points inside. Catches furniture edges spanning a concave notch
// with both corners in the arms; sampling is the approximation (a notch
// narrower than a quarter edge could in principle slip through, but the
// crossing test still catches transversal exits).
export function segmentInPolygon(a,b,poly){
 for(let i=0;i<poly.length;i++)if(segmentsCross(a,b,poly[i],poly[(i+1)%poly.length]))return false;
 // No proper crossing and no boundary contact at all: the segment cannot
 // leave the polygon, so one endpoint decides. Contact (flush against a
 // wall, exiting through a vertex) falls back to quarter-point sampling.
 if(segmentPolygonDistance(a,b,poly)>1e-9)return pointInPolygon(a,poly);
 return [.25,.5,.75].every(t=>pointInPolygon([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t],poly));
}
// Rotated footprint corners, local +z = front (rotation 0 faces +z/south).
export function itemCorners(item){
 const a=(item.rotation||0)*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
 return [[-item.w/2,-item.d/2],[item.w/2,-item.d/2],[item.w/2,item.d/2],[-item.w/2,item.d/2]]
  .map(([x,z])=>[item.x+x*c-z*s,item.z+x*s+z*c]);
}
// Footprint fully inside the polygon: every corner inside and no edge
// cutting across a notch.
export function itemInPolygon(item,poly){
 if(isCircle(item)){
  // A disk is inside iff its centre is inside and at least a radius from
  // every wall; bbox corners would reject round tables near notch walls
  // their disk never touches.
  const centre=[item.x,item.z];
  return pointInPolygon(centre,poly)&&polygonDistance(centre,poly)>=circleRadius(item)-1e-9;
 }
 // Fast path: centre inside and farther from every wall than the
 // footprint circumradius means the whole footprint is inside.
 const centre=[item.x,item.z];
 if(pointInPolygon(centre,poly)
  &&polygonDistance(centre,poly)>Math.hypot(item.w,item.d)/2)return true;
 const corners=itemCorners(item);
 return corners.every(p=>pointInPolygon(p,poly))
  &&corners.every((p,i)=>segmentInPolygon(p,corners[(i+1)%4],poly));
}
// Distance from a footprint to the nearest wall (0 when touching/crossing).
export function itemPolygonDistance(item,poly){
 if(isCircle(item))return Math.max(0,polygonDistance([item.x,item.z],poly)-circleRadius(item));
 const corners=itemCorners(item);
 // Corner distances seed the bound so far polygon edges reject quickly.
 let best=Math.min(...corners.map(p=>polygonDistance(p,poly)));
 for(let i=0;i<4;i++)best=Math.min(best,segmentPolygonDistance(corners[i],corners[(i+1)%4],poly));
 return best;
}
// Ray from a point along a unit direction to the polygon boundary;
// Infinity when the ray never hits (point outside facing away).
export function rayPolygonDistance(p,dir,poly){
 let best=Infinity;
 for(let i=0;i<poly.length;i++){
  const a=poly[i],b=poly[(i+1)%poly.length],ex=b[0]-a[0],ez=b[1]-a[1];
  const denom=dir[0]*ez-dir[1]*ex;if(Math.abs(denom)<1e-12)continue;
  const t=((a[0]-p[0])*ez-(a[1]-p[1])*ex)/denom,u=((a[0]-p[0])*dir[1]-(a[1]-p[1])*dir[0])/denom;
  if(t>1e-9&&u>=0&&u<=1)best=Math.min(best,t);
 }
 return best;
}

// --- Route planner core -----------------------------------------------------
// Corridor口径 calibration (plan-test-v2): a grid point is walkable when it
// sits at least `radius` (half the profile width) from every wall and
// obstacle — not radius + step*0.72 as before, which silently required a
// 1.116 m gap for the 0.9 m senior profile and judged a real 1.109 m
// channel "separated". The conservatism the old margin bought (adjacent
// grid points automatically keep radius clearance along the segment
// between them) is now bought exactly: BFS edges whose endpoints are not
// both radius+step/2 clear (where the Lipschitz bound already guarantees
// the segment) get an exact segment-clearance check. So a channel of net
// width W passes whenever a grid point fits its centre band
// (|W - width| slack vs grid phase), and every returned path segment keeps
// >= radius clearance from walls and furniture, as before.
//
// One planner instance shares the grid, the obstacle-clearance field and
// the entry BFS across every target in a layout, instead of re-planning
// per furniture piece (the old per-target planCirculation calls cost
// 35-70 ms per scored neighbour in a 10-target polygon room). Variants
// that exclude a companion table re-run only the BFS on the same field:
// the field stores the nearest and second-nearest obstacle clearance per
// grid point, so excluding one obstacle is a lookup, not a recompute.

// Grid wall-distance cache: search evaluates the same room thousands of
// times, and the polygon test per grid point is the only room-only cost.
// wallDist is signed (negative outside the polygon).
const gridCache=new WeakMap();
function polygonGrid(poly,bounds,margin,step){
 let byKey=gridCache.get(poly);
 if(!byKey){byKey=new Map();gridCache.set(poly,byKey);}
 const key=`${margin}|${step}`;
 const cached=byKey.get(key);
 if(cached)return cached;
 const cols=Math.floor((bounds.maxX-bounds.minX-2*margin)/step)+1;
 const rows=Math.floor((bounds.maxZ-bounds.minZ-2*margin)/step)+1;
 const originX=bounds.minX+margin,originZ=bounds.minZ+margin;
 const points=[],wallDist=new Float32Array(Math.max(0,cols*rows));
 for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
  const p=[originX+col*step,originZ+row*step];
  points.push(p);
  const dist=polygonDistance(p,poly);
  wallDist[row*cols+col]=pointInPolygon(p,poly)?dist:-dist;
 }
 const grid={points,wallDist,cols,rows,originX,originZ};
 if(byKey.size>8)byKey.clear();
 byKey.set(key,grid);
 return grid;
}

// Precomputed obstacle geometry (trig once, bbox for rejects).
function prepareObstacle(item){
 const a=(item.rotation||0)*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
 const circle=isCircle(item),radius=circle?circleRadius(item):0;
 const bw=circle?radius*2:Math.abs(c)*item.w+Math.abs(s)*item.d;
 const bd=circle?radius*2:Math.abs(s)*item.w+Math.abs(c)*item.d;
 return {id:item.id,item,c,s,hw:item.w/2,hd:item.d/2,circle,radius,
  minX:item.x-bw/2,maxX:item.x+bw/2,minZ:item.z-bd/2,maxZ:item.z+bd/2};
}
function pointClearanceFast(p,o){
 if(o.circle)return Math.max(0,Math.hypot(p[0]-o.item.x,p[1]-o.item.z)-o.radius);
 const dx=p[0]-o.item.x,dz=p[1]-o.item.z;
 const x=dx*o.c+dz*o.s,z=-dx*o.s+dz*o.c;
 return Math.hypot(Math.max(Math.abs(x)-o.hw,0),Math.max(Math.abs(z)-o.hd,0));
}
function segmentClearanceFast(a,b,o){
 if(o.circle){const dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((o.item.x-a[0])*dx+(o.item.z-a[1])*dz)/(dx*dx+dz*dz||1)));return Math.max(0,Math.hypot(a[0]+dx*t-o.item.x,a[1]+dz*t-o.item.z)-o.radius);}
 const local=p=>{const dx=p[0]-o.item.x,dz=p[1]-o.item.z;return [dx*o.c+dz*o.s,-dx*o.s+dz*o.c];};
 const p=local(a),q=local(b),hw=o.hw,hd=o.hd;
 if([p,q].some(v=>Math.abs(v[0])<=hw&&Math.abs(v[1])<=hd))return 0;
 const corners=[[-hw,-hd],[hw,-hd],[hw,hd],[-hw,hd]];
 const pointLine=(u,v,w)=>{const dx=v[0]-u[0],dy=v[1]-u[1],t=Math.max(0,Math.min(1,((w[0]-u[0])*dx+(w[1]-u[1])*dy)/(dx*dx+dy*dy||1)));return Math.hypot(u[0]+dx*t-w[0],u[1]+dy*t-w[1]);};
 let best=Infinity;
 for(let i=0;i<4;i++){
  const r=corners[i],t=corners[(i+1)%4];
  const overlap=Math.max(Math.min(p[0],q[0]),Math.min(r[0],t[0]))<=Math.min(Math.max(p[0],q[0]),Math.max(r[0],t[0]))
   &&Math.max(Math.min(p[1],q[1]),Math.min(r[1],t[1]))<=Math.min(Math.max(p[1],q[1]),Math.max(r[1],t[1]));
  if(overlap&&cross2(p,q,r)*cross2(p,q,t)<=0&&cross2(r,t,p)*cross2(r,t,q)<=0)return 0;
  best=Math.min(best,pointLine(p,q,r),pointLine(p,q,t),pointLine(r,t,p),pointLine(r,t,q));
 }
 return best;
}

// Entry slide candidates for polygon rooms, nearest to the projected door
// point first. Cached per polygon+entry geometry: generating them scans
// the polygon distance field, which search must not redo per neighbour.
const entryCache=new WeakMap();
function entryCandidates(poly,bounds,entry,desired,margin,step){
 let byKey=entryCache.get(poly);
 if(!byKey){byKey=new Map();entryCache.set(poly,byKey);}
 const key=`${entry}|${desired[0].toFixed(3)},${desired[1].toFixed(3)}|${margin}|${step}`;
 const cached=byKey.get(key);
 if(cached)return cached;
 const horizontal=['top','bottom'].includes(entry);
 const lo=horizontal?bounds.minX+margin:bounds.minZ+margin;
 const hi=horizontal?bounds.maxX-margin:bounds.maxZ-margin;
 const inward=entry==='bottom'?[0,-1]:entry==='top'?[0,1]:entry==='left'?[1,0]:[-1,0];
 const candidates=[];
 for(let extra=0;extra<=1.65+1e-9;extra+=step/2){
  for(let t=lo;t<=hi+1e-9;t+=step/2){
   const p=horizontal?[t,desired[1]+inward[1]*extra]:[desired[0]+inward[0]*extra,t];
   const dist=Math.hypot(p[0]-desired[0],p[1]-desired[1]);
   if(pointInPolygon(p,poly)&&polygonDistance(p,poly)>=margin-1e-9)
    candidates.push({p,dist});
  }
 }
 candidates.sort((a,b)=>a.dist-b.dist);
 const points=candidates.slice(0,400).map(c=>c.p);
 if(byKey.size>16)byKey.clear();
 byKey.set(key,points);
 return points;
}

// Exported for batch assessment in layout-optimization.js; planCirculation
// and planAccessRoutes are the stable entry points for other callers.
export function createRoutePlanner(project,config){
 const {profile='senior',entry='bottom',offset=.5,step=.15,door=null}=config||{};
 const room=project.room,items=project.items,preset=MOBILITY_PROFILES[profile];
 if(!preset||!['top','bottom','left','right'].includes(entry)||!Number.isFinite(offset)||offset<0||offset>1||!Number.isFinite(step)||step<.1||step>.3)throw new Error('請選擇有效的起點、目的地與使用需求。');
 const radius=preset.width/2,w=room.width,d=room.depth;
 if(!Number.isFinite(w)||!Number.isFinite(d)||w<=0||d<=0||w>40||d>40)throw new Error('房間尺寸不正確。');
 const poly=roomPolygon(room),bounds=poly?polygonBounds(poly):null;
 const margin=radius;
 let points,wallDist,cols,rows,originX,originZ;
 if(poly){
  ({points,wallDist,cols,rows,originX,originZ}=polygonGrid(poly,bounds,margin,step));
 }else{
  cols=Math.floor((w-2*margin)/step)+1;rows=Math.floor((d-2*margin)/step)+1;
  originX=-w/2+margin;originZ=-d/2+margin;
  points=[];wallDist=new Float32Array(Math.max(0,cols*rows));
  for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
   const p=[originX+col*step,originZ+row*step];
   points.push(p);
   wallDist[row*cols+col]=Math.min(p[0]+w/2,w/2-p[0],p[1]+d/2,d/2-p[1]);
  }
 }
 const base={radius,step,profile,width:preset.width,poly,points,cols,rows};
 if(cols<1||rows<1)return {...base,empty:'空間不足以容納所選通道寬度。'};
 if(door){
  const actual=layoutOpenings(room).find(o=>o.kind==='door'&&o.edge===entry&&o.edge===door.edge&&Math.abs(o.offset-door.offset)<.00001&&Math.abs(o.width-door.width)<.00001);
  if(!actual||Math.abs(offset-(actual.offset+actual.width/2))>.00001)throw new Error('起點門位與房間資料不一致。');
  if(actual.width*(['top','bottom'].includes(entry)?w:d)<preset.width)return {...base,empty:'圖紙門寬小於所選通道目標；家具擺位無法改變門寬，請先現場核對。'};
 }

 const obstacles=items.filter(i=>i.type!=='rug').map(prepareObstacle);
 const obstacleIndex=new Map(obstacles.map((o,i)=>[o.id,i]));
 // Clearance field, capped just above the edge auto-pass threshold: exact
 // values beyond radius+step/2 never change a decision. Only grid points
 // within `cap` of an obstacle bbox can fall below the cap, so each
 // obstacle touches a small window of the grid.
 const cap=radius+step/2+.02;
 const clear1=new Float32Array(points.length).fill(cap);
 const clear2=new Float32Array(points.length).fill(cap);
 const clearArg=new Int32Array(points.length).fill(-1);
 obstacles.forEach((o,oi)=>{
  const col0=Math.max(0,Math.ceil((o.minX-cap-originX)/step)),col1=Math.min(cols-1,Math.floor((o.maxX+cap-originX)/step));
  const row0=Math.max(0,Math.ceil((o.minZ-cap-originZ)/step)),row1=Math.min(rows-1,Math.floor((o.maxZ+cap-originZ)/step));
  for(let row=row0;row<=row1;row++)for(let col=col0;col<=col1;col++){
   const i=row*cols+col,clear=pointClearanceFast(points[i],o);
   if(clear<clear1[i]){clear2[i]=clear1[i];clear1[i]=clear;clearArg[i]=oi;}
   else if(clear<clear2[i])clear2[i]=clear;
  }
 });
 // Effective clearance field with some obstacles excluded (companion
 // tables). One exclusion is a min/second-min lookup; several exclusions
 // recompute exactly, still bbox-rejected per obstacle.
 function effectiveClearance(excludeIdx){
  if(!excludeIdx.size)return clear1;
  const eff=new Float32Array(points.length);
  if(excludeIdx.size===1){
   const only=[...excludeIdx][0];
   for(let i=0;i<points.length;i++)eff[i]=clearArg[i]===only?clear2[i]:clear1[i];
   return eff;
  }
  eff.fill(cap);
  obstacles.forEach((o,oi)=>{
   if(excludeIdx.has(oi))return;
   const col0=Math.max(0,Math.ceil((o.minX-cap-originX)/step)),col1=Math.min(cols-1,Math.floor((o.maxX+cap-originX)/step));
   const row0=Math.max(0,Math.ceil((o.minZ-cap-originZ)/step)),row1=Math.min(rows-1,Math.floor((o.maxZ+cap-originZ)/step));
   for(let row=row0;row<=row1;row++)for(let col=col0;col<=col1;col++){
    const i=row*cols+col,clear=pointClearanceFast(points[i],o);
    if(clear<eff[i])eff[i]=clear;
   }
  });
  return eff;
 }
 const isFree=(i,eff)=>wallDist[i]>=radius-1e-9&&eff[i]>=radius-1e-9;

 // Exact segment checks with bbox rejects. `clearance` is the required
 // distance from the segment to every (non-excluded) obstacle / wall.
 function segmentObstacleClear(a,b,clearance,excludeIdx){
  const minX=Math.min(a[0],b[0])-clearance,maxX=Math.max(a[0],b[0])+clearance;
  const minZ=Math.min(a[1],b[1])-clearance,maxZ=Math.max(a[1],b[1])+clearance;
  for(let oi=0;oi<obstacles.length;oi++){
   if(excludeIdx.has(oi))continue;
   const o=obstacles[oi];
   if(o.maxX<minX||o.minX>maxX||o.maxZ<minZ||o.minZ>maxZ)continue;
   if(segmentClearanceFast(a,b,o)<clearance-1e-9)return false;
  }
  return true;
 }
 function segmentWallClear(a,b,clearance){
  if(poly)return segmentPolygonDistance(a,b,poly)>=clearance-1e-9;
  return Math.abs(a[0])+clearance<=w/2+1e-9&&Math.abs(a[1])+clearance<=d/2+1e-9
   &&Math.abs(b[0])+clearance<=w/2+1e-9&&Math.abs(b[1])+clearance<=d/2+1e-9;
 }
 function pointInsideClear(p,clearance){
  if(poly)return pointInPolygon(p,poly)&&polygonDistance(p,poly)>=clearance-1e-9;
  return Math.abs(p[0])+clearance<=w/2+1e-9&&Math.abs(p[1])+clearance<=d/2+1e-9;
 }
 function nearbyIndices(p,dist){
  const col0=Math.max(0,Math.floor((p[0]-dist-originX)/step)),col1=Math.min(cols-1,Math.ceil((p[0]+dist-originX)/step));
  const row0=Math.max(0,Math.floor((p[1]-dist-originZ)/step)),row1=Math.min(rows-1,Math.ceil((p[1]+dist-originZ)/step));
  const out=[];
  for(let row=row0;row<=row1;row++)for(let col=col0;col<=col1;col++){
   const i=row*cols+col;
   if(Math.hypot(points[i][0]-p[0],points[i][1]-p[1])<=dist)out.push(i);
  }
  return out;
 }

 // Entry edge/offset still refer to the bounding rectangle. With a polygon
 // the desired start can land in a notch (outside the room): slide along
 // the inset entry line to the nearest position whose corridor fits inside
 // the polygon. Obstacles never cause sliding — a blocked door stays blocked.
 let startPoint=entry==='bottom'?[(offset-.5)*w,d/2-margin]:entry==='top'?[(offset-.5)*w,-d/2+margin]:entry==='left'?[-w/2+margin,(offset-.5)*d]:[w/2-margin,(offset-.5)*d];
 if(poly&&!pointInsideClear(startPoint,radius)){
  // The projected door point can sit outside the polygon or too close to
  // a notch wall (the bounding-box edge is not the room wall). Slide to
  // the nearest point to the projection — along the entry edge and/or
  // inward — whose corridor fits inside the polygon and connects to the
  // grid. Candidates are room-only and cached; the obstacle-dependent
  // connection check runs per planner. Obstacles alone never cause
  // sliding when the projected point itself fits: a blocked door stays
  // blocked.
  for(const p of entryCandidates(poly,bounds,entry,startPoint,margin,step)){
   const connects=nearbyIndices(p,step*1.6).some(i=>isFree(i,clear1)
    &&segmentWallClear(p,points[i],radius)
    &&segmentObstacleClear(p,points[i],radius,EMPTY_SET));
   if(connects){startPoint=p;break;}
  }
 }
 let boundary=entry==='bottom'?[startPoint[0],d/2]:entry==='top'?[startPoint[0],-d/2]:entry==='left'?[-w/2,startPoint[1]]:[w/2,startPoint[1]];
 // If the bounding-edge point is not on the polygon (door edge over a
 // notch), there is no wall segment to connect through; start inside.
 if(poly&&!pointInPolygon(boundary,poly))boundary=startPoint;
 const boundaryBlocked=!segmentObstacleClear(boundary,startPoint,radius,EMPTY_SET);
 let startIndex=-1,startDist=Infinity;
 if(!boundaryBlocked){
  for(const i of nearbyIndices(startPoint,step*1.6)){
   if(!isFree(i,clear1))continue;
   const dist=Math.hypot(points[i][0]-startPoint[0],points[i][1]-startPoint[1]);
   if(dist<startDist&&segmentWallClear(startPoint,points[i],radius)
    &&segmentObstacleClear(startPoint,points[i],radius,EMPTY_SET)){startIndex=i;startDist=dist;}
  }
 }
 const startBlocked=boundaryBlocked||startIndex<0;

 const bfsCache=new Map();
 function bfs(excludeIdx,scale=1){
  const corridor=radius*scale;
  const key=`${scale}|${[...excludeIdx].sort((a,b)=>a-b).join(',')}`;
  const cached=bfsCache.get(key);
  if(cached)return cached;
  const eff=effectiveClearance(excludeIdx);
  const parents=new Int32Array(points.length).fill(-2);
  const depth=new Int32Array(points.length).fill(-1);
  const order=[];
  if(!startBlocked){
   const queue=[startIndex];parents[startIndex]=-1;depth[startIndex]=0;
   const auto=corridor+step/2-1e-9;
   for(let head=0;head<queue.length;head++){
    const current=queue[head];order.push(current);
    const col=current%cols,row=Math.floor(current/cols);
    for(const n of [col>0?current-1:-1,col<cols-1?current+1:-1,row>0?current-cols:-1,row<rows-1?current+cols:-1]){
     if(n<0||parents[n]!==-2||wallDist[n]<corridor-1e-9||eff[n]<corridor-1e-9)continue;
     // Segment clearance: endpoint clearances above radius+step/2 already
     // guarantee the whole segment (distance fields are 1-Lipschitz);
     // nearer obstacles/walls get the exact segment check.
     const clear=(eff[current]>=auto&&eff[n]>=auto||segmentObstacleClear(points[current],points[n],corridor,excludeIdx))
      &&(wallDist[current]>=auto&&wallDist[n]>=auto||segmentWallClear(points[current],points[n],corridor));
     if(!clear)continue;
     parents[n]=current;depth[n]=depth[current]+1;queue.push(n);
    }
   }
  }
  const result={parents,depth,order,eff};
  bfsCache.set(key,result);
  return result;
 }

 function shortcut(raw,clearance,excludeIdx){
  const path=[raw[0]];
  for(let i=0;i<raw.length-1;){
   let next=i+1;
   for(let j=raw.length-1;j>i;j--){
    if(segmentWallClear(raw[i],raw[j],clearance)
     &&segmentObstacleClear(raw[i],raw[j],clearance,excludeIdx)){next=j;break;}
   }
   if(Math.hypot(raw[next][0]-path.at(-1)[0],raw[next][1]-path.at(-1)[1])>1e-8)path.push(raw[next]);
   i=next;
  }
  return path;
 }

 // One route variant: try its goal points in order. A goal point carries
 // its own clearance (corridor radius for a furniture front, less for a
 // final approach / pull-out standing point — see layout-optimization
 // access口径) and connection reach. The corridor part of the path always
 // keeps full radius clearance; only the final approach segment into a
 // reduced-clearance goal point may narrow, so an access point can never
 // shortcut the corridor itself.
 function routeVariant(variant,wantPath,exactFailure=false){
  const excludeIdx=new Set((variant.excludeIds||[])
   .map(id=>obstacleIndex.get(id)).filter(i=>i!==undefined));
  if(startBlocked)return {ok:false,failure:'start'};
  // widthScale<1 is the search's access gradient: can the piece be
  // reached through a corridor at 75%/50% of the profile width? It never
  // counts as reachable for arbitration, only as partial credit guiding
  // search toward opening the corridor.
  const scale=variant.widthScale||1,corridor=radius*scale;
  const {parents,depth,eff}=bfs(excludeIdx,scale);
  let anyCandidate=false;
  for(const goal of variant.goalPoints){
   const clearance=Math.min(goal.clearance??radius,corridor);
   const maxConnect=goal.maxConnect??step*1.6;
   if(!pointInsideClear(goal.point,clearance))continue;
   if(!segmentObstacleClear(goal.point,goal.point,clearance,excludeIdx))continue;
   // Candidate grid points in cost order; the first whose approach
   // segment is clear wins, so most candidates never pay for exact
   // segment checks. Endpoint clearances above clearance+dist/2 already
   // guarantee the segment (1-Lipschitz), skipping the exact check.
   const goalWall=poly?polygonDistance(goal.point,poly)
    :Math.min(goal.point[0]+w/2,w/2-goal.point[0],goal.point[1]+d/2,d/2-goal.point[1]);
   let goalObstacle=clearance+maxConnect;
   for(let oi=0;oi<obstacles.length;oi++){
    if(excludeIdx.has(oi))continue;
    const o=obstacles[oi];
    if(bboxGap(goal.point[0],goal.point[1],goal.point[0],goal.point[1],
     o.minX,o.minZ,o.maxX,o.maxZ)>=goalObstacle)continue;
    goalObstacle=Math.min(goalObstacle,pointClearanceFast(goal.point,o));
   }
   const candidates=[];
   for(const i of nearbyIndices(goal.point,maxConnect)){
    if(wallDist[i]<corridor-1e-9||eff[i]<corridor-1e-9)continue;
    const dist=Math.hypot(points[i][0]-goal.point[0],points[i][1]-goal.point[1]);
    candidates.push({i,dist,cost:parents[i]===-2?Infinity:depth[i]*step+dist});
   }
   candidates.sort((a,b)=>a.cost-b.cost);
   let best=-1,bestCost=Infinity;
   for(const {i,dist,cost} of candidates){
    // Without exactFailure (batch scoring), unvisited candidates cannot
    // succeed and their segment checks only distinguish failure reasons
    // nobody reads; skip them.
    if(!exactFailure&&parents[i]===-2)continue;
    const auto=Math.min(eff[i],wallDist[i],goalWall,goalObstacle)>=clearance+dist/2-1e-9;
    if(!auto&&(!segmentWallClear(goal.point,points[i],clearance)
     ||!segmentObstacleClear(goal.point,points[i],clearance,excludeIdx)))continue;
    anyCandidate=true;
    if(parents[i]!==-2){best=i;bestCost=cost;break;}
   }
   if(best<0)continue;
   if(!wantPath){
    return {ok:true,goalPoint:goal.point,clearance,
     length:startDist+bestCost,turns:0,path:[]};
   }
   const gridPath=[];
   for(let n=best;n>=0;n=parents[n])gridPath.push(points[n]);
   gridPath.reverse();
   let path;
   if(clearance>=radius-1e-9){
    path=shortcut([startPoint,...gridPath,goal.point],radius,excludeIdx);
   }else{
    path=shortcut([startPoint,...gridPath],radius,excludeIdx);
    path.push(goal.point);
   }
   let length=0,turns=0;
   for(let i=1;i<path.length;i++){
    length+=Math.hypot(path[i][0]-path[i-1][0],path[i][1]-path[i-1][1]);
    if(i>1){
     const a=path[i-1],b=path[i-2],c=path[i];
     if(Math.abs((a[0]-b[0])*(c[1]-a[1])-(a[1]-b[1])*(c[0]-a[0]))>.0001)turns++;
    }
   }
   return {ok:true,goalPoint:goal.point,clearance,path,length,turns};
  }
  return {ok:false,failure:anyCandidate?'separated':'goal'};
 }

 return {...base,startPoint,boundaryBlocked,startBlocked,routeVariant,
  visitedPoints:()=>bfs(EMPTY_SET).order.map(i=>points[i])};
}
const EMPTY_SET=new Set();

// Batch access routes for scoring/arbitration: one planner (one grid, one
// clearance field, one entry BFS per exclusion set) serves every request.
// Each request lists route variants in preference order — the raw front
// route first, then access-point / companion-exclusion variants (see
// layout-optimization.js). Only requests with wantPath pay for path
// shortcutting; the rest get reachability plus an approximate length.
export function planAccessRoutes(project,config,requests){
 const planner=createRoutePlanner(project,config);
 return requests.map(request=>{
  if(planner.empty)return {ok:false,reason:planner.empty,path:[],length:0,turns:0,
   width:planner.width,profile:planner.profile,startPoint:planner.startPoint};
  for(let v=0;v<request.variants.length;v++){
   const result=planner.routeVariant(request.variants[v],!!request.wantPath);
   if(result.ok)return {...result,width:planner.width,profile:planner.profile,
    startPoint:planner.startPoint,variantIndex:v};
  }
  return {ok:false,path:[],length:0,turns:0,width:planner.width,
   profile:planner.profile,startPoint:planner.startPoint,
   failure:planner.startBlocked?'start':'separated'};
 });
}

export function planCirculation(project,{profile='senior',entry='bottom',offset=.5,targetId,step=.15,door=null}={}){
 const target=project.items.find(i=>i.id===targetId);
 if(!target)throw new Error('請選擇有效的起點、目的地與使用需求。');
 const planner=createRoutePlanner(project,{profile,entry,offset,step,door});
 const empty={ok:false,path:[],visited:[],length:0,width:planner.width,profile,reason:'空間不足以容納所選通道寬度。'};
 if(planner.empty)return {...empty,reason:planner.empty};
 const a=(target.rotation||0)*Math.PI/180,front=target.d/2+planner.radius+step;
 const goalPoint=[target.x-Math.sin(a)*front,target.z+Math.cos(a)*front];
 if(planner.boundaryBlocked)return {...empty,startPoint:planner.startPoint,reason:'入口到室內的連接段被家具阻擋，請先移開門邊家具。'};
 const result=planner.routeVariant(
  {goalPoints:[{point:goalPoint,clearance:planner.radius,maxConnect:step*1.6}]},true,true);
 const visited=planner.visitedPoints();
 if(!result.ok){
  if(result.failure==='start')return {...empty,visited,reason:'起點被家具或牆邊淨空阻擋，請移動入口附近家具或調整起點。',startPoint:planner.startPoint,goalPoint};
  if(result.failure==='goal')return {...empty,visited,reason:'目的家具正面沒有足夠使用淨空，請調整家具位置或朝向。',startPoint:planner.startPoint,goalPoint};
  return {...empty,visited,reason:'目前家具把通道分隔，找不到符合所選淨寬的路徑。請移開阻塞家具後重新規劃。',startPoint:planner.startPoint,goalPoint};
 }
 const rugs=project.items.filter(i=>i.type==='rug'&&result.path.some((p,n)=>n?segmentClearance(result.path[n-1],p,i)<planner.radius:pointClearance(p,i)<planner.radius));
 return {ok:true,path:result.path,visited,length:result.length,width:planner.width,turns:result.turns,profile,startPoint:planner.startPoint,goalPoint,targetName:target.name,rugs:rugs.map(i=>i.name),reason:'沿家具外側通行，抵達目的家具正面；以保守網格避開旋轉後的家具占地。'};
}
export function agingAdvice(project){const list=[];if(project.items.some(i=>i.type==='rug'))list.push('地毯需固定、防滑並確認邊緣平整，避免絆倒。');if(project.items.some(i=>['sofa','chair','bed'].includes(i.type)))list.push('座高、床高與扶手規格未核實，請按使用者需要實物試坐。');if(project.items.some(i=>['table','desk','dining'].includes(i.type)))list.push('桌角圓角、防撞與桌下膝部空間需另行核對。');list.push('補足入口、床邊與夜間照明；門檻、高差、地面防滑及門扇開啟範圍需現場檢查。');return list;}
export function routePoint(path,progress){if(!path.length)return null;const lengths=path.slice(1).map((p,i)=>Math.hypot(p[0]-path[i][0],p[1]-path[i][1]));let distance=lengths.reduce((a,b)=>a+b,0)*Math.max(0,Math.min(1,progress));for(let i=0;i<lengths.length;i++){if(distance<=lengths[i]){const t=distance/(lengths[i]||1);return [path[i][0]+(path[i+1][0]-path[i][0])*t,path[i][1]+(path[i+1][1]-path[i][1])*t];}distance-=lengths[i];}return path.at(-1);}
