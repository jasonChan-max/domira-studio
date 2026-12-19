import {stairLayout} from './plan-stairs.js';
import clipping from './vendor/polygon-clipping.js';

// Work in the same world coordinates as the overview until the final group
// translation. A room's polygon is relative to its centroid, not its bbox.
export function roomStructure(home,room){
 // Keep the whole flight and landing together in the room editor.
 const stair=home.stairs?.find(s=>!s.disabled&&s.rooms.includes(room.id)&&stairLayout(home,s));
 if(stair){
  const rooms=home.rooms.filter(r=>stair.rooms.includes(r.id));
  const parts=rooms.map(r=>roomStructure({...home,stairs:[]},r));
  const source=parts.flatMap(p=>p.walls.contours.map(c=>[c.outer,...c.holes]));
  const contours=source.length?clipping.union(...source).map(([outer,...holes])=>({outer,holes})):[];
  const collect=key=>[...new Set(parts.flatMap(p=>p[key]))];
  return {...home,rooms,stairs:[stair],walls:{...home.walls,contours},doors:collect('doors'),windows:collect('windows')};
 }
 const ring=room.polygon.map(([x,z])=>[x+room.x,z+room.z]);
 const widths=(home.walls.blocks||[]).map(b=>b.thickness).filter(t=>t>0).sort((a,b)=>a-b);
 const pad=Math.min(.4,Math.max(.12,widths[Math.floor(widths.length/2)]||.18));
 const edges=ring.map(([x,z],i)=>{
  const [a,b]=ring[(i+1)%ring.length],dx=a-x,dz=b-z,len=Math.hypot(dx,dz);
  if(!len)return null;
  const u=dx/len,v=dz/len;
  const point=(s,t)=>[x+s*u-t*v,z+s*v+t*u];
  return [[point(-pad,-pad),point(len+pad,-pad),point(len+pad,pad),point(-pad,pad)]];
 }).filter(Boolean);
 const area=clipping.union([ring],...edges);
 const near=([x,z])=>ring.some(([a,b],i)=>{
  const [c,d]=ring[(i+1)%ring.length],u=c-a,v=d-b;
  const t=Math.max(0,Math.min(1,((x-a)*u+(z-b)*v)/(u*u+v*v||1)));
  return Math.hypot(x-a-t*u,z-b-t*v)<=pad+.06;
 });
 const belongs=o=>{
  if(o.bay?.seat)return o.bay.seat.some(near);
  const f=o.bay?.seatFootprint;
  if(f)return [[f.x0,f.y0],[f.x0,f.y1],[f.x1,f.y0],[f.x1,f.y1]].some(near);
  return near([o.x,o.z]);
 };
 const source=home.walls.contours.map(c=>[c.outer,...(c.holes||[])]);
 const contours=clipping.intersection(source,area).map(([outer,...holes])=>({outer,holes}));
 return {...home,rooms:[room],walls:{...home.walls,contours},
  doors:(home.doors||[]).filter(belongs),windows:(home.windows||[]).filter(belongs)};
}
