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
