// A switchback candidate needs two parallel runs and a transverse
// landing spanning both. Keep room references so edits can invalidate it.
export function stairLayout(home,stair){
 const [a,b,c]=stair.rooms.map(id=>home.rooms.find(r=>r.id===id));
 if(!a||!b||!c||new Set([a,b,c]).size!==3)return null;
 const horizontal=a.width>a.depth;
 const local=r=>horizontal?{u:r.x,v:r.z,l:r.width,t:r.depth}:{u:r.z,v:r.x,l:r.depth,t:r.width};
 const [p,q,s]=[a,b,c].map(local);
 const width=(p.t+q.t)/2,length=(p.l+q.l)/2;
 if(width<.75||width>2||length<1.45*width||length>4*width||
  Math.abs(p.l-q.l)>.12*length||Math.abs(p.t-q.t)>.16*width||
  Math.abs(p.u-q.u)>.16*width||Math.abs(Math.abs(p.v-q.v)-width)>.15*width||
  Math.abs(s.v-(p.v+q.v)/2)>.15*width||Math.abs(s.t-2*width)>.24*width||
  Math.abs(s.l-width)>.3*width||Math.abs(Math.abs(s.u-p.u)-(s.l+length)/2)>.17*width)return null;
 const dir=Math.sign(s.u-p.u),middle=(p.v+q.v)/2;
 const join=(p.u+q.u)/2+dir*length/2;
 const rect=(u,v,l,t)=>horizontal?{x:u,z:v,w:l,d:t}:{x:v,z:u,w:t,d:l};
 const sign=Math.sign(p.v-q.v)*(stair.reverse?-1:1);
 const parts=[],n=Math.max(3,Math.round(home.height/.34)),rise=home.height/(2*n);
 const run=length-.18;
 for(let i=0;i<n;i++)for(const side of [1,-1]){
  const u=join-dir*run*(i+.5)/n,v=middle+side*sign*width/2;
  parts.push({...rect(u,v,run/n,width-.14),top:side===1?(n-i)*rise:(n+i+1)*rise,kind:'step'});
 }
 parts.push({...rect(join+dir*(s.l-.12)/2,middle,s.l-.12,2*width-.24),top:n*rise,kind:'landing'});
 return {parts,cuts:[rect(join,middle,.32,2*width-.26),rect(join-dir*run/2,middle,run,.32)]};
}

// Identify repeated printed names above the area line. Ignore floor colour
// and require a dense two-character line with matching ink in both runs.
function nameInk(p,gray){
 const [x,y,r,b]=p.bbox,w=r-x,h=b-y;
 const at=(i,j)=>gray.data[j*gray.width+i]<115;
 let top,low,left=Infinity,right=-Infinity;
 for(let j=Math.ceil(y+.17*h);j<y+.62*h;j++){
  const xs=[];
  for(let i=Math.ceil(x+.18*w);i<x+.82*w;i++)if(at(i,j))xs.push(i);
  if(xs.length<3){if(top!=null&&j-low>1)break;continue;}
  top??=j;low=j;left=Math.min(left,xs[0]);right=Math.max(right,xs.at(-1));
 }
 if(!(low-top>=9)||right-left<1.75*(low-top)||right-left>2.5*(low-top))return null;
 return Array.from({length:32*16},(_,i)=>at(Math.round(left+(right-left)*(i%32)/31),Math.round(top+(low-top)*Math.floor(i/32)/15)));
}

export function detectStairs(home,polygons,gray){
 const stairs=[],used=new Set();
 const candidates=home.rooms.filter(r=>polygons[r.polygonIndex]?.bbox);
 if(!gray?.data)return stairs;
 for(const [i,a] of candidates.entries())for(const b of candidates.slice(i+1))for(const c of candidates){
  const rooms=[a,b,c].map(r=>r.id),stair={rooms};
  if(rooms.some(id=>used.has(id))||!stairLayout(home,stair))continue;
  if(home.doors.some(d=>[a,b,c].some(r=>Math.abs(d.x-r.x)<r.width/2+.06&&Math.abs(d.z-r.z)<r.depth/2+.06)))continue;
  const [p,q]=[a,b].map(r=>nameInk(polygons[r.polygonIndex],gray));
  if(!p||!q)continue;
  const overlap=p.filter((v,i)=>q[i]&&v).length;
  const total=p.filter(Boolean).length+q.filter(Boolean).length;
  if(total<185||overlap*2<total*.78)continue;
  rooms.forEach(id=>used.add(id));stairs.push(stair);
 }
 return stairs;
}
