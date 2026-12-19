// Use the uploaded scan as a second, independent observation. A dimension
// chain may look like a window in the mask but lies behind an unbroken wall.
export function solidThroughOpening(box,mask,gray,width,height){
 // Use pre-filter classes here. A pane can already have been removed by
 // the segmentation cleanup, so its absence in the final mask is ambiguous.
 if(mask?.length!==width*height||!gray?.data||box.wallSupport?.bay||box.wallSupport?.oblique)return false;
 const f=box.wallSupport?.footprint??{x0:box.x,y0:box.y,x1:box.x+box.w,y1:box.y+box.h};
 const horizontal=box.w>=box.h;
 const at=(s,t)=>{
  const x=Math.floor(f.x0+(f.x1-f.x0)*(horizontal?s:t));
  const y=Math.floor(f.y0+(f.y1-f.y0)*(horizontal?t:s));
  if(x<0||x>=width||y<0||y>=height)return false;
  return mask[y*width+x]===1&&gray.data[y*width+x]<179;
 };
 // Require a continuous core across the span, allowing small JPEG artefacts.
 let filled=0;
 for(let i=1;i<=19;i++){
  const hits=[.3,.4,.5,.6,.7].filter(t=>at(i/20,t)).length;
  if(hits>=3)filled++;
 }
 return filled>=17;
}

// A long pair of white panes separated by a narrow printed mullion. A
// dimension line in blank paper has no indoor floor against its inner edge.
export function glazedStrip(box,mask,gray,width,height){
 if(!gray?.data||box.wallSupport?.oblique)return null;
 const h=box.w>=box.h,length=h?box.w:box.h,t=h?box.h:box.w;
 if(t<5||length<2.5*t)return null;
 const a=h?box.x:box.y,c=(h?box.y:box.x)+t/2;
 const idx=(u,v)=>{
  const x=Math.floor(h?u:v),y=Math.floor(h?v:u);
  return x<0||x>=width||y<0||y>=height?-1:y*width+x;
 };
 let best=0,line=0,step=0;
 for(const offset of [Math.max(2,Math.round(t*.23)),2,3])
 for(let y=Math.floor(c-t*.65);y<=Math.ceil(c+t*.45);y++){
  let hits=0;
  for(let i=1;i<20;i++){
   const u=a+i*length/20,mid=gray.data[idx(u,y)],l=gray.data[idx(u,y-offset)],r=gray.data[idx(u,y+offset)];
   if(l>228&&r>228&&mid>110&&mid<220&&Math.min(l,r)-mid>24)hits++;
  }
  if(hits>best){best=hits;line=y+.5;step=offset;}
 }
 if(best<13)return null;
 let indoor=0;
 for(let i=1;i<10;i++){
  const u=a+i*length/10;
  if([-1,1].some(sign=>[1,1.5].some(k=>mask[idx(u,line+sign*t*k)]===0)))indoor++;
 }
 if(indoor<6)return null;
 // Extend a partial detector proposal only through matching panes and stop
 // at the first solid pier. Do not extend into a second opening.
 const pane=u=>gray.data[idx(u,line-step)]>220&&gray.data[idx(u,line+step)]>220&&gray.data[idx(u,line)]<225;
 let lo=a,hi=a+length;
 for(let u=Math.floor(a)-1;u>a-length&&pane(u);u--)lo=u;
 for(let u=Math.ceil(a+length);u<a+2*length&&pane(u);u++)hi=u+1;
 const f=h?{x0:lo,y0:line-t/2,x1:hi,y1:line+t/2}:{x0:line-t/2,y0:lo,x1:line+t/2,y1:hi};
 return {...box,x:f.x0,y:f.y0,w:f.x1-f.x0,h:f.y1-f.y0,horizontal:h,
  cx:(f.x0+f.x1)/2,cy:(f.y0+f.y1)/2,cls:'window',source:'scan',
  wallSupport:{valid:true,footprint:f,mullionSamples:best}};
}

// Scan both orientations for a double white strip with a grey mullion,
// bounded by two printed rails. Check the floor and paper on opposite sides.
export function facadeGlass(mask,gray,width,height,frame){
 const panes=[];
 if(!gray?.data||gray.data.length!==width*height||!frame)return panes;
 const g=gray.data;
 for(const horizontal of [true,false]){
  const stride=horizontal?width:1,along=horizontal?1:width;
  const length=horizontal?width:height,rows=horizontal?height:width;
  for(let v=12;v<rows-12;v++){
   let start=-1,last=-1;
   const finish=()=>{
    const span=last-start+1;
    if(span<24)return;
    for(const sign of [-1,1]){
     let votes=0,depth=0;
     for(let s=1;s<=15;s++){
      const i=v*stride+Math.floor(start+s*span/16)*along;
      const n=sign*stride;
      if(g[i+9*n]<235||g[i+11*n]<235||g[i-10*n]>235||mask[i-11*n]!==0)continue;
      const rail=d=>g[i+d*stride]<209&&g[i+(d-Math.sign(d))*stride]>225;
      const a=[2,3,4,5,6,7].find(d=>rail(-d)),b=[2,3,4,5,6,7].find(rail);
      if(a&&b){votes++;depth+=a+b+2;}
     }
     if(votes<10)continue;
     const t=depth/votes;
     if(span<2.5*t)continue;
     const x=horizontal?start:v+.5-t/2,y=horizontal?v+.5-t/2:start;
     const w=horizontal?span:t,h=horizontal?t:span,cx=x+w/2,cy=y+h/2;
     if(cx<frame.x-t||cx>frame.x+frame.w+t||cy<frame.y-t||cy>frame.y+frame.h+t)continue;
     if(panes.some(p=>Math.abs(cx-p.cx)<w/2&&Math.abs(cy-p.cy)<h/2))continue;
     panes.push({x,y,w,h,cx,cy,horizontal,cls:'window',source:'scan',
      wallSupport:{valid:true,footprint:{x0:x,y0:y,x1:x+w,y1:y+h},votes}});
    }
   };
   for(let u=0;u<length;u++){
    const i=v*stride+u*along;
    if(g[i]<85||g[i]>205||Math.max(g[i-stride],g[i-2*stride])<229||
       Math.max(g[i+stride],g[i+2*stride])<229)continue;
    // Small breaks at a mullion are allowed unless a solid wall separates the panes.
    let split=u-last>12;
    if(!split&&u-last>3)for(let j=last+1;j<u;j++){
     const k=v*stride+j*along;
     if(g[k]<140&&g[k-2*stride]<180&&g[k+2*stride]<180){split=true;break;}
    }
    if(start<0||split){if(start>=0)finish();start=u;}
    last=u;
   }
   if(start>=0)finish();
  }
 }
 return panes;
}
