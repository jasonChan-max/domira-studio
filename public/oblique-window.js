// Fit an oriented strip to predicted glass pixels inside a detector proposal.
// A diagonal bounding box includes floor and sky, so never cut the box itself.
export function fitStrip(mask,width,height,box,category){
 const x0=Math.max(0,Math.floor(box.x)),x1=Math.min(width,Math.ceil(box.x+box.w));
 const y0=Math.max(0,Math.floor(box.y)),y1=Math.min(height,Math.ceil(box.y+box.h));
 let n=0,xs=0,ys=0,xx=0,xy=0,yy=0;
 for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(mask[y*width+x]===category){
  n++;xs+=x;ys+=y;xx+=x*x;xy+=x*y;yy+=y*y;
 }
 if(n<12)return null;
 const cx=xs/n,cy=ys/n;
 xx=xx/n-cx*cx;xy=xy/n-cx*cy;yy=yy/n-cy*cy;
 const angle=Math.atan2(2*xy,xx-yy)/2,u=Math.cos(angle),v=Math.sin(angle);
 if(Math.min(Math.abs(u),Math.abs(v))<.17)return null;
 const spread=Math.hypot(xx-yy,2*xy);
 // A uniform strip of length L has variance L²/12 along its principal axis.
 const length=Math.sqrt(6*(xx+yy+spread)),thickness=Math.sqrt(Math.max(0,6*(xx+yy-spread)));
 // A long diagonal door can cover very little of its bounding box.
 // In sparse proposals require the strip to span both projected axes.
 if(n<.12*box.w*box.h&&(category!==2||length*Math.abs(u)<.75*box.w||length*Math.abs(v)<.75*box.h))return null;
 if(thickness<1||length<2.3*thickness||n<.68*length*thickness)return null;
 const point=(s,t)=>[cx+.5+s*u-t*v,cy+.5+s*v+t*u];
 const l=length/2,h=thickness/2;
 return {cx,cy,u,v,length,thickness,oblique:[point(-l,-h),point(l,-h),point(l,h),point(-l,h)]};
}

export function obliqueDoor(mask,width,height,box){
 return fitStrip(mask,width,height,box,2)?.oblique;
}

export function obliqueWindow(mask,width,height,box){
 const strip=fitStrip(mask,width,height,box,3);
 if(!strip)return null;
 const {cx,cy,u,v,length,thickness,oblique}=strip;
 const at=(s,t)=>{
  const x=Math.round(cx+s*u-t*v),y=Math.round(cy+s*v+t*u);
  return x>=0&&y>=0&&x<width&&y<height?mask[y*width+x]:-1;
 };
 for(const sign of [-1,1]){
  let supported=false;
  for(let d=0;d<=thickness&&!supported;d++){
   let hits=0;
   for(let j=-2;j<=2;j++)hits+=Number(at(sign*(length/2+d),j*thickness/5)===1);
   supported=hits>=3;
  }
  if(!supported)return null;
 }
 let outward=0,inward=0;
 for(let j=-3;j<=3;j++){
  const s=j*length/10;
  if(at(s,0)!==3)continue;
  const a=at(s,thickness),b=at(s,-thickness);
  if(a===4&&b===0)outward++;
  if(a===0&&b===4)inward++;
 }
 if(Math.max(outward,inward)<5)return null;
 return {valid:true,onExteriorWall:true,oblique};
}
