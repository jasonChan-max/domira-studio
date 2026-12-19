import {fitStrip} from './oblique-window.js';

// For an inclined facade, validate three glass returns in its local axes.
// Search only detector proposals, using already measured strips for direction.
// A normal doorway has neither the two returns nor a parallel outer pane.
export function inclinedBays(mask,width,height,boxes,windows,doors,wall){
 const angles=windows.flatMap(w=>{
  const strip=w.wallSupport?.oblique;
  if(!strip)return [];
  const [a,b]=strip,angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
  return [angle-Math.round(angle*2/Math.PI)*Math.PI/2];
 }).sort((a,b)=>a-b);
 const result=[];
 if(angles.length<2||wall<3)return result;
 const angle=angles[Math.floor(angles.length/2)];
 if(angles.filter(a=>Math.abs(angle-a)<.1).length<2)return result;
 for(const b of boxes){
  if(b.cls!=='window'||b.score<.35||Math.min(b.w,b.h)<2.5*wall)continue;
  const cx=b.x+b.w/2,cy=b.y+b.h/2;
  const radius=Math.ceil(Math.hypot(b.w,b.h)*.64);
  for(let dir=0;dir<4;dir++){
   const a=angle+dir*Math.PI/2,u=Math.cos(a),v=Math.sin(a);
   const point=(s,t)=>[cx+u*s-v*t,cy+v*s+u*t];
   const at=(s,t)=>{
    const x=Math.floor(cx+u*s-v*t),y=Math.floor(cy+v*s+u*t);
    return x>=0&&y>=0&&x<width&&y<height?mask[y*width+x]:-1;
   };
   // Centre profiles must cross outside, glazing, a recessed seat, a
   // separate root strip, then interior floor, in exactly that order.
   const runs=[];
   for(let t=-radius;t<radius;t++){
    const cls=at(0,t);
    if(runs.at(-1)?.cls===cls)runs.at(-1).end++;
    else runs.push({cls,start:t,end:t+1});
   }
   const front=runs.find(r=>r.cls===3&&r.end-r.start>=wall*.3&&r.start<0);
   if(!front)continue;
   const root=runs.find(r=>r.cls===2&&r.start>front.end+wall&&r.end-r.start>=3);
   if(!root)continue;
   const ft=(front.start+front.end)/2,rt=(root.start+root.end)/2,depth=rt-ft;
   if(depth>wall*5||at(0,rt+wall)!==0)continue;
   const findSide=sign=>{
    let start=null;
    for(let d=1;d<=radius;d++){
     let hits=0;
     for(let j=2;j<=8;j++)hits+=Number(at(sign*d,ft+depth*j/10)===3);
     if(hits>=5){start??=d;continue;}
     if(start!==null){
      if(d-start>=3)return sign*(start+d)/2;
      start=null;
     }
    }
    return null;
   };
   const l=findSide(-1),r=findSide(1);
   if(l===null||r===null||r-l<wall*1.6)continue;
   let glass=0,base=0,floor=0,outside=0;
   for(let j=1;j<10;j++){
    const s=l+(r-l)*j/10;
    glass+=Number(at(s,ft)===3);
    base+=Number([-2,0,2].some(t=>at(s,rt+t)===2));
    floor+=Number(at(s,(ft+rt)/2)===0);
    outside+=Number([1,1.5,2].some(k=>at(s,front.start-wall*k)===4));
   }
   if(glass<8||base<5||floor<6||outside<5)continue;
   const contains=d=>{
    const x=d.cx-cx,y=d.cy-cy,s=x*u+y*v,t=-x*v+y*u;
    return s>=l&&s<=r&&Math.abs(t-rt)<wall;
   };
   if(doors.some(d=>contains(d)&&d.arc?.found))continue;
   const strip=(a,b,c,d)=>[point(a,b),point(c,b),point(c,d),point(a,d)];
   const pad=Math.max(2,Math.min(wall/2,(front.end-front.start)/2));
   const panels=[strip(l,ft-pad,r,ft+pad),
    [point(l+pad,ft),point(l+pad,rt),point(l-pad,rt),point(l-pad,ft)],
    [point(r+pad,ft),point(r+pad,rt),point(r-pad,rt),point(r-pad,ft)]];
   const seat=strip(l-pad,ft-pad,r+pad,rt+pad);
   const [x,y]=point((l+r)/2,ft);
   if(result.some(o=>Math.hypot(o.box.cx-x,o.box.cy-y)<wall))continue;
   const bay={seat,panels:panels.map(oblique=>({oblique})),floorClip:seat};
   result.push({box:{...b,cx:x,cy:y,wallSupport:{valid:true,bay}},contains});
   break;
  }
 }
 return result;
}

// A short pane may terminate at a bay return instead of a second masonry
// pier. Require a fitted glass strip, a pier and the measured bay corner.
export function paneBesideBay(mask,width,height,box,bays){
 const strip=fitStrip(mask,width,height,box,3);
 if(!strip)return null;
 const {cx,cy,u,v,length,thickness,oblique}=strip;
 const at=(s,t)=>{
  const x=Math.round(cx+s*u-t*v),y=Math.round(cy+s*v+t*u);
  return x>=0&&y>=0&&x<width&&y<height?mask[y*width+x]:-1;
 };
 for(const sign of [-1,1]){
  const s=sign*length/2;
  const corner=bays.some(b=>b.box.wallSupport.bay.panels.slice(1).flatMap(p=>p.oblique.slice(1,3)).some(([x,y])=>
   Math.hypot(cx+s*u-x,cy+s*v-y)<thickness));
  if(!corner)continue;
  let pier=0,outside=0,inside=0;
  for(let i=-3;i<=3;i++){
   pier+=Number(at(-s-sign*thickness*.4,i*thickness/12)===1);
   const sides=[-1,1].map(k=>at(i*length/10,k*thickness));
   outside+=Number(sides.includes(4));
   inside+=Number(sides.includes(0));
  }
  if(pier>=3&&inside>=5&&outside>=5)
   return {...box,cx,cy,cls:'window',wallSupport:{valid:true,oblique}};
 }
 return null;
}
