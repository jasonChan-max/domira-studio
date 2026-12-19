// Read all evidence from the original mask. A new bridge must never seed another one.
export function repairWallGaps(mask,width,height,imageGray,boxes=[]){
 const gray=imageGray?.data,repairs=[];
 if(gray?.length!==width*height||imageGray.width!==width||imageGray.height!==height)return {mask,repairs};
 const out=new Uint8Array(mask);
 const limit=Math.max(4,Math.round(Math.max(width,height)*.06));
 for(const horizontal of [true,false]){
  const length=horizontal?width:height,rows=horizontal?height:width;
  const step=horizontal?1:width,cross=horizontal?width:1;
  for(let row=2;row<rows-2;row++){
   const base=row*cross;
   for(let i=2;i<length-2;i++){
    if(mask[base+i*step]!==0||mask[base+(i-1)*step]!==1)continue;
    const start=i;
    while(i<length&&mask[base+i*step]===0)i++;
    const gap=i-start;
    if(gap>2*limit||i>=length-1)continue;
    const left=base+(start-1)*step,right=base+i*step;
    if(mask[right]!==1||mask[right+step]!==1||mask[left-step]!==1)continue;
    // A short notch may leave only a one-pixel connection. Measure
    // the actual stripe in RGB, including both edges, before filling.
    if(gap<=Math.min(24,limit)&&start>=5&&i+5<length){
     const tone=gray[left],matches=q=>Math.abs(gray[q]-tone)<=9;
     let lo=0,hi=0;
     while(lo<row-1&&lo<12&&matches(left-(lo+1)*cross))lo++;
     while(hi<rows-row-2&&hi<12&&matches(left+(hi+1)*cross))hi++;
     const stripe=lo+hi+1,x=horizontal?start:row,y=horizontal?row:start;
     let aligned=tone<185&&stripe>=2&&stripe<=12&&gap<=3*stripe;
     for(let t=start-4;aligned&&t<i+4;t++){
      const q=base+t*step;
      if((t<start||t>=i)&&mask[q]!==1)aligned=false;
      if(!matches(q)||!matches(q-lo*cross)||!matches(q+hi*cross)||
       gray[q-(lo+1)*cross]<tone+12||gray[q+(hi+1)*cross]<tone+12)aligned=false;
     }
     if(aligned&&!boxes.some(b=>x+(horizontal?gap:1)>b.x&&x<b.x+b.w&&y+(horizontal?1:gap)>b.y&&y<b.y+b.h)){
      for(let t=start;t<i;t++)out[base+step*t]=1;
      repairs.push({x,y,horizontal,gap,thickness:stripe,source:'stripe'});
      continue;
     }
    }
    if(gap<2)continue;
    // Require a local wall run, allowing one end to be a perpendicular T junction.
    for(const sign of [-1,1]){
     const anchor=sign<0?left:right;
     let run=1;
     while(run<Math.min(8,sign<0?start:length-i)&&mask[anchor+run*sign*step]===1)run++;
     if(run<4)continue;
     const p=anchor+sign*step*Math.floor(run/2);
     let lo=row,hi=row;
     while(lo>0&&row-lo<limit&&mask[p+(lo-row-1)*cross]===1)lo--;
     while(hi<rows-1&&hi-row<limit&&mask[p+(hi-row+1)*cross]===1)hi++;
     const thickness=hi-lo+1;
     // On gaps spanning a substantial part of the plan require stronger
     // local support. A long diagonal facade can otherwise mimic a break.
     if(thickness<3||thickness>limit||gap>(gap>limit?3:6)*thickness||lo<2||hi>=rows-2)continue;
     // An oblique wall can bound a triangular patch of floor on both axes.
     // Require at least one straight lead-in several local widths long.
     const lead=Math.max(gap,3*thickness);
     const anchored=direction=>{
      if((direction<0?start:length-i)<lead)return false;
      const end=direction<0?left:right;
      for(let j=0;j<lead;j++)if(mask[end+j*direction*step]!==1)return false;
      return true;
     };
     if(!anchored(-1)&&!anchored(1))continue;
     const tone=(gray[p-step]+gray[p]+gray[p+step])/3;
     // A wall stripe should continue in the RGB input, with lighter floor on both sides.
     let matching=0,contrast=0,through=0;
     for(let t=start;t<i;t++){
      const q=base+step*t;
      // Only close through-gaps. A shallow notch or stair step on a diagonal
      // wall has wall pixels on the normal and must retain its silhouette.
      if(mask[q-cross]===0&&mask[q+cross]===0&&mask[q-2*cross]===0&&mask[q+2*cross]===0)through++;
      for(let offset=-1;offset<=1;offset++)if(Math.abs(gray[q+offset*cross]-tone)<24)matching++;
      const pad=Math.max(2,Math.round(thickness*.5));
      if(gray[q+(Math.max(0,lo-pad)-row)*cross]>tone+12)contrast++;
      if(gray[q+(Math.min(rows-1,hi+pad)-row)*cross]>tone+12)contrast++;
     }
     if(through<gap*.4||matching<gap*3*.72||contrast<gap*.85)continue;
     const x=horizontal?start:row,y=horizontal?row:start;
     if(boxes.some(b=>Math.min(b.w,b.h)<=thickness*2.5&&x+(horizontal?gap:1)>b.x&&x<b.x+b.w&&y+(horizontal?1:gap)>b.y&&y<b.y+b.h))continue;
     for(let t=start;t<i;t++)out[base+step*t]=1;
     repairs.push({x,y,horizontal,gap,thickness});
     break;
    }
   }
  }
 }
 return {mask:out,repairs};
}

// A detector can label a whole floor patch as an opening. Closing such a box
// changes the topology of the room. Retain thin sliders and rotated door bands.
export function filterFloorBoxes(candidates,mask,width,height){
 const doors=[],rejected=[];
 for(const b of candidates){
  if(Math.min(b.w,b.h)>.08*Math.min(width,height)){
   let total=0,floor=0,door=0;
   for(let y=Math.max(0,Math.floor(b.y));y<Math.min(height,b.y+b.h);y++)
    for(let x=Math.max(0,Math.floor(b.x));x<Math.min(width,b.x+b.w);x++){
     const c=mask[y*width+x];total++;floor+=Number(c===0);door+=Number(c===2);
    }
   if(total&&floor/total>.8&&door/total<.08){
    rejected.push({...b,reason:'大框覆盖整片地板，缺少门洞支持',floorRatio:floor/total});continue;
   }
  }
  doors.push(b);
 }
 return {doors,rejected};
}
