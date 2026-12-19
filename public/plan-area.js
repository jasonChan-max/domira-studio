import clipping from './vendor/polygon-clipping.js';
import {signedArea} from './wall-contours.js';
import {contourWallLayers} from './wall-mesh.js';

const area=polygons=>polygons.reduce((sum,p)=>sum+p.reduce((n,r)=>n+signedArea(r),0),0);
const round=n=>Math.round(n*1000)/1000;

// Use the same material as the 3D model above the lintels. Subtract
// partitions exactly once and exclude bay seats from walkable floor.
export function measureHome(home){
 if(!home.walls?.contours?.length||!home.rooms.length||home.rooms.some(r=>!r.polygon?.length))return null;
 const layers=contourWallLayers(home);
 if(!layers.length)return null;
 const walls=layers.at(-1).polygons;
 const floors=home.rooms.map(r=>[r.polygon.map(([x,z])=>[x+r.x,z+r.z])]);
 const occupied=clipping.union(walls,layers[0].polygons);
 const net=floors.map(f=>area(clipping.difference(f,occupied)));
 if(net.some(a=>!Number.isFinite(a)||a<=0))return null;
 const footprint=area(clipping.union(occupied,...floors));
 const clear=area(clipping.difference(clipping.union(...floors),occupied));
 home.rooms.forEach((r,i)=>{r.area_sqm=round(net[i]);});
 return {footprint:round(footprint),clear:round(clear)};
}
