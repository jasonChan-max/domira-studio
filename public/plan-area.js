import clipping from './vendor/polygon-clipping.js';
import {signedArea} from './wall-contours.js';
import {contourWallLayers} from './wall-mesh.js';

const area=polygons=>polygons.reduce((sum,p)=>sum+p.reduce((n,r)=>n+signedArea(r),0),0);
const round=n=>Math.round(n*1000)/1000;

// Use the same material as the 3D model above the lintels. Subtract
// partitions exactly once and exclude bay seats from walkable floor.
export function measureHome(home){
 home.areaAudit=null;
 if(!home.walls?.contours?.length||!home.rooms.length||home.rooms.some(r=>!r.polygon?.length))return null;
 const layers=contourWallLayers(home);
 if(!layers.length)return null;
 const walls=layers.at(-1).polygons;
 const floors=home.rooms.map(r=>[r.polygon.map(([x,z])=>[x+r.x,z+r.z])]);
 const occupied=clipping.union(walls,layers[0].polygons);
 const net=floors.map(f=>area(clipping.difference(f,occupied)));
 if(net.some(a=>!Number.isFinite(a)||a<=0))return null;
 const footprint=area(clipping.union(occupied,...floors));
 const floorUnion=clipping.union(...floors);
 const clear=area(clipping.difference(floorUnion,occupied));
 // Compute all conventions from unchanged metric rings. Never feed an
 // already discounted room.area_sqm into the half-thickness estimate.
 const ts=(home.walls.blocks||[]).map(b=>b.thickness).filter(t=>Number.isFinite(t)&&t>0).sort((a,b)=>a-b);
 const thickness=ts[ts.length>>1]||0;
 const rooms=floors.map(([ring],i)=>{
  const polygon=Math.abs(signedArea(ring));
  const perimeter=ring.reduce((s,[x,y],j)=>{
   const [a,b]=ring[(j+1)%ring.length];return s+Math.hypot(x-a,y-b);
  },0);
  const half=round(polygon)-perimeter*thickness/2;
  return {id:home.rooms[i].id,shoelace:round(polygon),halfWall:half>.1?round(half):round(polygon),clear:round(net[i])};
 });
 const sum=k=>round(rooms.reduce((s,r)=>s+r[k],0));
 const inside=area(clipping.intersection(floorUnion,occupied));
 home.areaAudit={rooms,shoelace:sum('shoelace'),halfWall:sum('halfWall'),medianThickness:thickness,
  measureHome:round(clear),roomClearSum:sum('clear'),polygonUnion:round(area(floorUnion)),
  insideWallsAndSeats:round(inside),balanceError:round(area(floorUnion)-inside-clear),footprint:round(footprint)};
 home.rooms.forEach((r,i)=>{r.area_sqm=round(net[i]);});
 return {footprint:round(footprint),clear:round(clear)};
}

// Count ink and enclosed pixels inside the two complete dimension spans.
// Seed every white border pixel since the drawing can touch all four sides.
function trace(gray,x,y,threshold){
 const w=x.end-x.start,h=y.end-y.start,n=w*h;
 const open=new Uint8Array(n),queue=new Int32Array(n);
 let end=0;
 function visit(i){if(open[i]){open[i]=0;queue[end++]=i;}}
 for(let j=0;j<h;j++)for(let i=0;i<w;i++){
  const k=j*w+i;
  open[k]=gray.data[(j+y.start)*gray.width+i+x.start]>=threshold;
  if(!i||!j||i===w-1||j===h-1)visit(k);
 }
 for(let a=0;a<end;a++){
  const k=queue[a];
  if(k%w)visit(k-1);
  if(k%w!==w-1)visit(k+1);
  visit(k-w);visit(k+w);
 }
 return (n-end)/n*x.mm*y.mm/1e6;
}

// This comparison is independent of the scale chosen for the saved home.
// Never infer a scale, or change a room area, from agreement with a label.
export function compareDrawing(gray,ticks,home,printedArea){
 if(ticks?.source!=='ticks'||!ticks.width||!ticks.depth||!gray?.data||!home.measurements)return null;
 const {width,depth,evidence}=ticks;
 const axis=(horizontal,length,limit)=>evidence.find(r=>r.horizontal===horizontal&&r.mm/1000===length&&
  Number.isInteger(r.start)&&Number.isInteger(r.end)&&r.start>=0&&r.start<r.end&&r.end<=limit);
 const x=axis(true,width,gray.width),y=axis(false,depth,gray.height);
 if(!x||!y||gray.data.length!==gray.width*gray.height)return null;
 const ratio=width*depth/(home.width*home.depth);
 const footprint=round(home.measurements.footprint*ratio),clear=round(home.measurements.clear*ratio);
 const low=trace(gray,x,y,200),high=trace(gray,x,y,235);
 // Leaking outlines and exterior annotations can both corrupt a flood fill.
 const stable=low>0&&high-low<.01*low&&Math.abs(high-footprint)<.05*footprint;
 const outline=stable?round((low+high)/2):null;
 return {width,depth,segments:evidence.length,footprint,clear,outline,printedArea,
  nearOutline:!!(outline&&printedArea>0&&Math.abs(outline-printedArea)<.03*printedArea&&Math.abs(clear-printedArea)>.06*printedArea)};
}
