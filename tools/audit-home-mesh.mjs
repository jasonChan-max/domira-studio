// node tools/audit-home-mesh.mjs path/to/home.json [...]
// Input can be a home, a saved project, or a local browser benchmark record.
import {readFileSync} from 'node:fs';
import * as THREE from '../public/vendor/three.module.js';
import {buildHomeGeometry} from '../public/home-scene.js';
import {contourWallLayers} from '../public/wall-mesh.js';
import {windowPanels} from '../public/bay-window.js';
import {pointInRing} from '../public/wall-contours.js';
import {roomStructure} from '../public/room-structure.js';

function axis(p){
 if(!p.oblique)return {x:p.x,z:p.z,u:p.horizontal?1:0,v:p.horizontal?0:1,
  length:p.horizontal?p.w:p.d,depth:p.horizontal?p.d:p.w};
 const [a,b,c,d]=p.oblique;
 const dx=(b[0]+c[0]-a[0]-d[0])/2,dz=(b[1]+c[1]-a[1]-d[1])/2;
 const length=Math.hypot(dx,dz);
 return {x:(a[0]+c[0])/2,z:(a[1]+c[1])/2,u:dx/length,v:dz/length,length,
  depth:Math.hypot(a[0]-d[0],a[1]-d[1])};
}

function audit(home){
 const group=buildHomeGeometry(home);
 group.updateMatrixWorld(true);
 const walls=group.children.filter(m=>m.userData.wall),layers=contourWallLayers(home);
 const issues=[];
 let samples=0;
 for(const room of home.rooms){
  if(!room.polygon||!home.walls?.contours?.length)continue;
  const part=buildHomeGeometry(roomStructure(home,room),false);
  if(!part.children.some(m=>m.userData.wall))issues.push({room:room.id,issue:'missing walls'});
 }
 for(const [kind,list] of [['door',home.doors],['window',home.windows]]){
  for(const [index,item] of (list||[]).entries())for(const p of windowPanels(item)){
   const {x,z,u,v,length,depth}=axis(p);
   if(![x,z,u,v,length,depth].every(Number.isFinite)||length<=0||depth<=0)throw Error('Invalid opening');
   for(const fraction of [-.25,0,.25]){
    const a=x+u*length*fraction,b=z+v*length*fraction,r=depth/2+.01;
    // A ray starting inside a solid may never cross its surface. Also
    // check the point against the horizontal slice of the same mesh.
    const hit=y=>layers.some(l=>l.bottom<=y&&y<=l.top&&l.polygons.some(([outer,...holes])=>
     pointInRing([a,b],outer)&&!holes.some(h=>pointInRing([a,b],h))))||
     new THREE.Raycaster(new THREE.Vector3(a+v*r,y,b-u*r),new THREE.Vector3(-v,0,u),0,2*r).intersectObjects(walls).length>0;
    const top=Math.min(2.1,home.height-.15);
    const issue=hit(1.5)?'blocked':!hit((home.height+top)/2)?'missing lintel':
     kind==='window'&&!hit(.44)?'missing sill':null;
    if(issue)issues.push({kind,index,fraction,issue});
    samples++;
   }
  }
 }
 return {rooms:home.rooms.length,samples,issues};
}

const paths=process.argv.slice(2);
if(!paths.length)throw Error('Supply one or more home JSON paths');
for(const file of paths){
 const data=JSON.parse(readFileSync(file,'utf8'));
 const result=audit(data.home??data);
 console.log(JSON.stringify({file,...result}));
 if(result.issues.length||!result.samples)process.exitCode=1;
}
