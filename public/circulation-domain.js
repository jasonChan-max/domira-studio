// Local geometric planning; widths are design targets, not certification.
import {layoutOpenings} from './domain.js';
// 三檔數值必須能說出來源：只有輪椅檔有法規可引，其餘兩檔是設計慣例。
// width 是「走道淨寬」，不是迴旋空間；迴旋另由 checkClearances 的 turning 檢查。
export const MOBILITY_PROFILES={standard:{name:'日常步行',width:.7,basis:'經驗值'},senior:{name:'適老步行',width:.9,basis:'經驗值'},wheelchair:{name:'輪椅／行動不便',width:1.05,basis:'《設計手冊》'}};
export function planningSignature(project){return JSON.stringify([project.id,project.activeRoomId,project.homeView,project.mobility,project.style,project.purpose,project.room,project.items.map(i=>[i.id,i.type,i.w,i.d,i.x,i.z,i.rotation,i.locked])]);}
export function pointClearance(point,item){const a=(item.rotation||0)*Math.PI/180,dx=point[0]-item.x,dz=point[1]-item.z,x=dx*Math.cos(a)+dz*Math.sin(a),z=-dx*Math.sin(a)+dz*Math.cos(a);return Math.hypot(Math.max(Math.abs(x)-item.w/2,0),Math.max(Math.abs(z)-item.d/2,0));}
// Exact distance between a line segment and a rotated furniture rectangle.
export function segmentClearance(a,b,item){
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

// Validate + normalise room.polygon. Returns null when absent (rectangle
// room); throws on malformed data so bad imports fail loudly instead of
// silently planning in the bounding rectangle.
export function roomPolygon(room){
 if(!room||room.polygon==null)return null;
 const raw=room.polygon;
 if(!Array.isArray(raw)||raw.length<3||raw.length>64)throw new Error('房間多邊形不正確。');
 const poly=[];
 for(const p of raw){
  if(!Array.isArray(p)||p.length!==2||!p.every(v=>Number.isFinite(v)&&Math.abs(v)<100))throw new Error('房間多邊形不正確。');
  const point=[p[0],p[1]];
  if(!poly.length||Math.hypot(point[0]-poly.at(-1)[0],point[1]-poly.at(-1)[1])>1e-9)poly.push(point);
 }
 if(poly.length>1&&Math.hypot(poly[0][0]-poly.at(-1)[0],poly[0][1]-poly.at(-1)[1])<=1e-9)poly.pop();
 if(poly.length<3||polygonArea(poly)<=.05)throw new Error('房間多邊形不正確。');
 for(let i=0;i<poly.length;i++)for(let j=i+2;j<poly.length;j++){
  if(i===0&&j===poly.length-1)continue;
  if(segmentsCross(poly[i],poly[(i+1)%poly.length],poly[j],poly[(j+1)%poly.length]))throw new Error('房間多邊形不正確。');
 }
 return poly;
}
export function polygonArea(poly){let sum=0;for(let i=0;i<poly.length;i++){const [x,z]=poly[i],[nx,nz]=poly[(i+1)%poly.length];sum+=x*nz-nx*z;}return Math.abs(sum)/2;}
export function polygonBounds(poly){const xs=poly.map(p=>p[0]),zs=poly.map(p=>p[1]);return {minX:Math.min(...xs),maxX:Math.max(...xs),minZ:Math.min(...zs),maxZ:Math.max(...zs)};}
// Room floor area: polygon area when present, else the rectangle.
export function roomArea(room){const poly=roomPolygon(room);return poly?polygonArea(poly):room.width*room.depth;}
// Inclusive of the boundary (flush-against-wall corners count as inside).
export function pointInPolygon(p,poly){
 if(polygonDistance(p,poly)<=1e-7)return true;
 let inside=false;
 for(let i=0,j=poly.length-1;i<poly.length;j=i++){
  const [xi,zi]=poly[i],[xj,zj]=poly[j];
  if((zi>p[1])!==(zj>p[1])&&p[0]<(xj-xi)*(p[1]-zi)/(zj-zi)+xi)inside=!inside;
 }
 return inside;
}
// Distance to the polygon boundary (walls), inside or outside.
export function polygonDistance(p,poly){let best=Infinity;for(let i=0;i<poly.length;i++)best=Math.min(best,pointSegmentDistance(p,poly[i],poly[(i+1)%poly.length]));return best;}
// Distance from a segment to the polygon boundary. A corridor of radius r
// around the segment stays inside the room iff an endpoint is inside and
// this distance is >= r (crossing the boundary would make it 0).
export function segmentPolygonDistance(a,b,poly){let best=Infinity;for(let i=0;i<poly.length;i++)best=Math.min(best,segmentSegmentDistance(a,b,poly[i],poly[(i+1)%poly.length]));return best;}
// Segment fully inside the polygon: no proper boundary crossing and the
// quarter points inside. Catches furniture edges spanning a concave notch
// with both corners in the arms; sampling is the approximation (a notch
// narrower than a quarter edge could in principle slip through, but the
// crossing test still catches transversal exits).
export function segmentInPolygon(a,b,poly){
 for(let i=0;i<poly.length;i++)if(segmentsCross(a,b,poly[i],poly[(i+1)%poly.length]))return false;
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
 const corners=itemCorners(item);
 return corners.every(p=>pointInPolygon(p,poly))
  &&corners.every((p,i)=>segmentInPolygon(p,corners[(i+1)%4],poly));
}
// Distance from a footprint to the nearest wall (0 when touching/crossing).
export function itemPolygonDistance(item,poly){
 const corners=itemCorners(item);let best=Infinity;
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

// Grid wall-mask cache: search evaluates the same room thousands of times,
// and the polygon test per grid point is the only new cost vs rectangles.
// Keyed by polygon + grid geometry; obstacles are still tested per call.
const gridCache=new Map();
function polygonGrid(poly,bounds,margin,step){
 const key=JSON.stringify([poly,margin,step]);
 let grid=gridCache.get(key);
 if(grid){gridCache.delete(key);gridCache.set(key,grid);return grid;}
 const bw=bounds.maxX-bounds.minX,bd=bounds.maxZ-bounds.minZ;
 const cols=Math.floor((bw-2*margin)/step)+1,rows=Math.floor((bd-2*margin)/step)+1;
 const points=[],wallFree=[];
 for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
  const p=[bounds.minX+margin+col*step,bounds.minZ+margin+row*step];
  points.push(p);
  // Inset approximation: a grid point is walkable only when the whole
  // corridor radius fits between it and every wall (distance >= margin,
  // margin = radius + step*.72 as in the rectangle grid). Near concave
  // corners this is conservative by up to ~step, same trade-off the
  // rectangle grid already makes against furniture.
  wallFree.push(pointInPolygon(p,poly)&&polygonDistance(p,poly)>=margin-1e-9);
 }
 grid={points,wallFree,cols,rows};
 gridCache.set(key,grid);
 if(gridCache.size>8)gridCache.delete(gridCache.keys().next().value);
 return grid;
}

export function planCirculation(project,{profile='senior',entry='bottom',offset=.5,targetId,step=.15,door=null}={}){
 const room=project.room,items=project.items,target=items.find(i=>i.id===targetId),preset=MOBILITY_PROFILES[profile];
 if(!preset||!target||!['top','bottom','left','right'].includes(entry)||!Number.isFinite(offset)||offset<0||offset>1||!Number.isFinite(step)||step<.1||step>.3)throw new Error('請選擇有效的起點、目的地與使用需求。');
 const radius=preset.width/2,margin=radius+step*.72,obstacles=items.filter(i=>i.type!=='rug'),w=room.width,d=room.depth;
 if(!Number.isFinite(w)||!Number.isFinite(d)||w<=0||d<=0||w>40||d>40)throw new Error('房間尺寸不正確。');
 const poly=roomPolygon(room),bounds=poly?polygonBounds(poly):null;
 const cols=poly?Math.floor((bounds.maxX-bounds.minX-2*margin)/step)+1:Math.floor((w-2*margin)/step)+1;
 const rows=poly?Math.floor((bounds.maxZ-bounds.minZ-2*margin)/step)+1:Math.floor((d-2*margin)/step)+1;
 const empty={ok:false,path:[],visited:[],length:0,width:preset.width,profile,reason:'空間不足以容納所選通道寬度。'};if(cols<1||rows<1)return empty;
 if(door){const actual=layoutOpenings(room).find(o=>o.kind==='door'&&o.edge===entry&&o.edge===door.edge&&Math.abs(o.offset-door.offset)<.00001&&Math.abs(o.width-door.width)<.00001);if(!actual||Math.abs(offset-(actual.offset+actual.width/2))>.00001)throw new Error('起點門位與房間資料不一致。');if(actual.width*(['top','bottom'].includes(entry)?w:d)<preset.width)return {...empty,reason:'圖紙門寬小於所選通道目標；家具擺位無法改變門寬，請先現場核對。'};}
 let points,free;
 if(poly){
  const grid=polygonGrid(poly,bounds,margin,step);
  points=grid.points;
  free=points.map((p,i)=>grid.wallFree[i]&&obstacles.every(o=>pointClearance(p,o)>=margin));
 }else{
  points=[];free=[];for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){const p=[-w/2+margin+col*step,-d/2+margin+row*step];points.push(p);free.push(obstacles.every(i=>pointClearance(p,i)>=margin));}
 }
 // Entry edge/offset still refer to the bounding rectangle. With a polygon
 // the desired start can land in a notch (outside the room): slide along
 // the inset entry line to the nearest position whose corridor fits inside
 // the polygon. Obstacles never cause sliding — a blocked door stays blocked.
 let startPoint=entry==='bottom'?[(offset-.5)*w,d/2-margin]:entry==='top'?[(offset-.5)*w,-d/2+margin]:entry==='left'?[-w/2+margin,(offset-.5)*d]:[w/2-margin,(offset-.5)*d];
 if(poly){
  const fits=p=>pointInPolygon(p,poly)&&polygonDistance(p,poly)>=radius-1e-9;
  if(!fits(startPoint)){
   const horizontal=['top','bottom'].includes(entry);
   const lo=horizontal?bounds.minX+margin:bounds.minZ+margin,hi=horizontal?bounds.maxX-margin:bounds.maxZ-margin;
   let best=null,bestGap=Infinity;
   for(let t=lo;t<=hi+1e-9;t+=step/2){
    const p=horizontal?[t,startPoint[1]]:[startPoint[0],t];
    const gap=Math.abs(t-(horizontal?startPoint[0]:startPoint[1]));
    // Also require a free grid point within reach, so the slid start can
    // actually connect instead of landing in a wall-clearance pocket.
    const connects=points.some((q,i)=>free[i]&&Math.hypot(q[0]-p[0],q[1]-p[1])<step*1.6
     &&segmentPolygonDistance(p,q,poly)>=radius-1e-9
     &&obstacles.every(o=>segmentClearance(p,q,o)>=radius-1e-9));
    if(gap<bestGap&&fits(p)&&connects){best=p;bestGap=gap;}
   }
   if(best)startPoint=best;
  }
 }
 let boundary=entry==='bottom'?[startPoint[0],d/2]:entry==='top'?[startPoint[0],-d/2]:entry==='left'?[-w/2,startPoint[1]]:[w/2,startPoint[1]];
 // If the bounding-edge point is not on the polygon (door edge over a
 // notch), there is no wall segment to connect through; start inside.
 if(poly&&!pointInPolygon(boundary,poly))boundary=startPoint;
 if(obstacles.some(i=>segmentClearance(boundary,startPoint,i)<radius))return {...empty,startPoint,reason:'入口到室內的連接段被家具阻擋，請先移開門邊家具。'};
 const a=(target.rotation||0)*Math.PI/180,front=target.d/2+margin+step;
 const goalPoint=[target.x-Math.sin(a)*front,target.z+Math.cos(a)*front];
 const inside=poly
  ?p=>pointInPolygon(p,poly)&&polygonDistance(p,poly)>=radius-1e-9
  :p=>Math.abs(p[0])+radius<=w/2&&Math.abs(p[1])+radius<=d/2;
 const clearSegment=poly
  ?(a,b)=>inside(a)&&inside(b)&&segmentPolygonDistance(a,b,poly)>=radius-1e-9&&obstacles.every(i=>segmentClearance(a,b,i)>=radius-1e-9)
  :(a,b)=>inside(a)&&inside(b)&&obstacles.every(i=>segmentClearance(a,b,i)>=radius-1e-9);
 function nearest(p){if(!inside(p)||!obstacles.every(i=>pointClearance(p,i)>=radius))return -1;let found=-1,best=step*1.6;points.forEach((q,i)=>{const distance=Math.hypot(q[0]-p[0],q[1]-p[1]);if(free[i]&&distance<best&&clearSegment(p,q)){best=distance;found=i;}});return found;}
 const start=nearest(startPoint),goal=nearest(goalPoint);
 if(start<0)return {...empty,reason:'起點被家具或牆邊淨空阻擋，請移動入口附近家具或調整起點。',startPoint,goalPoint};
 if(goal<0)return {...empty,reason:'目的家具正面沒有足夠使用淨空，請調整家具位置或朝向。',startPoint,goalPoint};
 const queue=[start],parents=new Int32Array(points.length).fill(-2);parents[start]=-1;let head=0;
 while(head<queue.length){const current=queue[head++];if(current===goal)break;const col=current%cols,row=Math.floor(current/cols);for(const n of [col>0?current-1:-1,col<cols-1?current+1:-1,row>0?current-cols:-1,row<rows-1?current+cols:-1])if(n>=0&&free[n]&&parents[n]===-2){parents[n]=current;queue.push(n);}}
 const visited=queue.slice(0,head).map(i=>points[i]);if(parents[goal]===-2)return {...empty,visited,reason:'目前家具把通道分隔，找不到符合所選淨寬的路徑。請移開阻塞家具後重新規劃。',startPoint,goalPoint};
 const grid=[];for(let n=goal;n>=0;n=parents[n])grid.push(points[n]);grid.reverse();const raw=[startPoint,...grid,goalPoint],path=[raw[0]];
 // Visibility shortcutting removes grid zigzags only when the full corridor is clear.
 // Adjacent grid points need no check: both sit >= margin from walls and
 // furniture, so the step-length segment between them keeps >= radius.
 for(let i=0;i<raw.length-1;){let next=i+1;for(let j=raw.length-1;j>i;j--)if(clearSegment(raw[i],raw[j])){next=j;break;}if(Math.hypot(raw[next][0]-path.at(-1)[0],raw[next][1]-path.at(-1)[1])>1e-8)path.push(raw[next]);i=next;}
 let length=0,turns=0;for(let i=1;i<path.length;i++){length+=Math.hypot(path[i][0]-path[i-1][0],path[i][1]-path[i-1][1]);if(i>1){const a=path[i-1],b=path[i-2],c=path[i];if(Math.abs((a[0]-b[0])*(c[1]-a[1])-(a[1]-b[1])*(c[0]-a[0]))>.0001)turns++;}}
 const rugs=items.filter(i=>i.type==='rug'&&path.some((p,n)=>n?segmentClearance(path[n-1],p,i)<radius:pointClearance(p,i)<radius));
 return {ok:true,path,visited,length,width:preset.width,turns,profile,startPoint,goalPoint,targetName:target.name,rugs:rugs.map(i=>i.name),reason:'沿家具外側通行，抵達目的家具正面；以保守網格避開旋轉後的家具占地。'};
}
export function agingAdvice(project){const list=[];if(project.items.some(i=>i.type==='rug'))list.push('地毯需固定、防滑並確認邊緣平整，避免絆倒。');if(project.items.some(i=>['sofa','chair','bed'].includes(i.type)))list.push('座高、床高與扶手規格未核實，請按使用者需要實物試坐。');if(project.items.some(i=>['table','desk','dining'].includes(i.type)))list.push('桌角圓角、防撞與桌下膝部空間需另行核對。');list.push('補足入口、床邊與夜間照明；門檻、高差、地面防滑及門扇開啟範圍需現場檢查。');return list;}
export function routePoint(path,progress){if(!path.length)return null;const lengths=path.slice(1).map((p,i)=>Math.hypot(p[0]-path[i][0],p[1]-path[i][1]));let distance=lengths.reduce((a,b)=>a+b,0)*Math.max(0,Math.min(1,progress));for(let i=0;i<lengths.length;i++){if(distance<=lengths[i]){const t=distance/(lengths[i]||1);return [path[i][0]+(path[i+1][0]-path[i][0])*t,path[i][1]+(path[i+1][1]-path[i][1])*t];}distance-=lengths[i];}return path.at(-1);}
