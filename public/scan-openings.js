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

// A shallow glazed recess can look like a slider at its inner edge.
// Require two measured returns, at least one glazed.
export function tracedBay(window,doors,gray){
 const {data,width,height}=gray||{};
 if(!data||window.wallSupport?.bay||window.wallSupport?.curve||window.wallSupport?.oblique)return null;
 const h=window.horizontal,len=h?window.w:window.h,t=h?window.h:window.w;
 if(len<5*t||t<4)return null;
 const mid=h?window.cx:window.cy,front=h?window.cy:window.cx;
 const at=(a,b)=>{
  const x=Math.floor(h?a:b),y=Math.floor(h?b:a);
  return x>=0&&y>=0&&x<width&&y<height?data[y*width+x]:undefined;
 };
 const rect=(a,b,c,d)=>h?{x0:a,x1:b,y0:Math.min(c,d),y1:Math.max(c,d)}:
  {x0:Math.min(c,d),x1:Math.max(c,d),y0:a,y1:b};
 for(const door of doors){
  if(door.horizontal!==h||door.arc?.found||door.wallSupport?.oblique)continue;
  const root=h?door.cy:door.cx,span=h?door.w:door.h;
  const depth=Math.abs(front-root),sign=Math.sign(front-root);
  if(depth<1.6*t||depth>Math.min(5*t,.38*len)||Math.abs(span-len)>.24*len||
     Math.abs((h?door.cx:door.cy)-mid)>.12*len)continue;
  function trace(end){
   let best=null;
   for(let a=Math.floor(mid+end*len/2-t);a<=mid+end*len/2+t;a++){
    let votes=0;
    for(let k=0;k<9;k++){
     const b=front-sign*depth*(.25+k*.047);
     const white=s=>[1,2,3,4].some(d=>at(a+s*d,b)>227);
     if(at(a,b)>80&&at(a,b)<210&&white(-1)&&white(1)&&at(a+end*(t+2),b)>227)votes++;
    }
    if(!best||votes>best.votes)best={a:a+.5,votes};
   }
   return best;
  }
  const l=trace(-1),r=trace(1);
  if(Math.max(l.votes,r.votes)<5)continue;
  // A corner bay can terminate against a solid pier on one side.
  for(const [p,end] of [[l,-1],[r,1]]){
   if(p.votes>=5)continue;
   const edge=mid+end*len/2;
   let matches=0;
   for(let i=1;i<=8;i++){
    const b=front-sign*depth*i/10;
    if(at(edge+end*t*.4,b)<190&&at(edge+end*t*.85,b)<190&&at(edge+end*t*2,b)>227)matches++;
   }
   if(matches>=6){p.solid=true;p.a=edge;}
  }
  if([l,r].some(p=>p.votes<5&&!p.solid)||Math.abs(r.a-l.a-len)>t*1.6)continue;
  const half=t/2,footprint=rect(l.a,r.a,front-half,front+half);
  const seat=rect(l.a-half,r.a+half,root,front+sign*half);
  const panels=[{horizontal:h,footprint},...[l,r].filter(p=>!p.solid).map(({a})=>({horizontal:!h,footprint:rect(a-half,a+half,root,front)}))];
  const bay={side:h?(sign>0?'bottom':'top'):(sign>0?'right':'left'),rootLine:root,frontLine:front,
   projection:depth,thickness:t,panels,seatFootprint:seat,floorClip:seat,returnVotes:[l.votes,r.votes]};
  return {door,bay,footprint};
 }
 return null;
}

// Some shallow seats have masonry on both sides. Require a bounded,
// unbroken white inner band plus two solid jambs with paper behind them.
export function masonryBay(w,gray,doors){
 if(!gray?.data||w.wallSupport?.bay||!w.wallSupport?.mullionSamples)return null;
 const h=w.horizontal,t=h?w.h:w.w,len=h?w.w:w.h,mid=h?w.cx:w.cy,edge=h?w.cy:w.cx;
 if(len<6*t)return null;
 const at=(u,v)=>{
  const x=Math.floor(h?u:v),y=Math.floor(h?v:u);
  return x>=0&&y>=0&&x<gray.width&&y<gray.height?gray.data[y*gray.width+x]:undefined;
 };
 const rect=(a,b,c,d)=>h?{x0:a,x1:b,y0:Math.min(c,d),y1:Math.max(c,d)}:
  {x0:Math.min(c,d),x1:Math.max(c,d),y0:a,y1:b};
 for(const sign of [-1,1]){
  const across=(v,match)=>{
   let votes=0;
   for(let j=-6;j<=6;j++)if(match(at(mid+j*len/15,v)))votes++;
   return votes>=11;
  };
  if(!across(edge+sign*t,a=>a>236))continue;
  for(let d=Math.ceil(2*t);d<=Math.min(5*t,len*.42);d++){
   const root=edge-sign*d;
   if(!across(root,a=>a>230)||!across(root-sign*2,a=>a>230)||
      !across(root+sign*2,a=>a>230)||!across(root-sign*t,a=>a<210)||
      !across(edge-sign*d*.5,a=>a<208))continue;
   const jamb=end=>{
    for(let i=-Math.round(.5*t);i<t;i++){
     const u=mid+end*(len/2+i);
     let solid=0;
     for(let j=2;j<=6;j++){
      const v=edge-sign*d*j/10,a=at(u+end*.25*t,v),b=at(u+end*.65*t,v);
      if(a<183&&Math.abs(a-b)<6&&at(u+end*1.6*t,v)>235)solid++;
     }
     if(solid>=4)return u;
    }
   };
   const l=jamb(-1),r=jamb(1);
   if(!Number.isFinite(l+r))continue;
   const conflicts=doors.filter(b=>Math.abs((h?b.cx:b.cy)-mid)<len/2&&Math.abs((h?b.cy:b.cx)-root)<t);
   if(conflicts.some(b=>b.arc?.found||b.horizontal!==h||Math.abs((h?b.w:b.h)-len)>.22*len))continue;
   const front=edge-sign*t/2,footprint=rect(l,r,front-t/2,front+t/2);
   const seat=rect(l,r,root,front+sign*t/2);
   const sides=[rect(l-t,l,root,edge),rect(r,r+t,root,edge)];
   const bay={side:h?(sign>0?'bottom':'top'):(sign>0?'right':'left'),rootLine:root,frontLine:front,
    projection:Math.abs(root-front),thickness:t,panels:[{horizontal:h,footprint}],seatFootprint:seat,floorClip:seat,sides};
   return {bay,footprint,conflicts};
  }
 }
 return null;
}

// A sloping balcony pane and a light bay front can both lack usable
// jambs. Trace three printed rails with two white gaps between them.
// The outer two rails determine the glass depth, not the detector box.
export function tracePrintedPane(box,gray){
 if(!gray?.data)return null;
 const h=box.w>=box.h,start=h?box.x:box.y,len=h?box.w:box.h;
 const center=h?box.cy:box.cx,depth=h?box.h:box.w;
 if(len<3*depth||depth<5)return null;
 const at=(u,v)=>{
  const x=h?u:v,y=h?v:u;
  return x>=0&&y>=0&&x<gray.width&&y<gray.height?gray.data[y*gray.width+x]:undefined;
 };
 const points=[];
 for(let i=1;i<20;i++){
  const u=Math.floor(start+len*i/20);
  search:for(let v=Math.floor(center-depth*.6);v<=center+depth*.6;v++){
   const ink=at(u,v);
   if(!(ink>70&&ink<230))continue;
   for(let k=4;k<=Math.min(10,depth*.75);k++){
    const a=at(u,v-k),b=at(u,v+k),gap=Math.floor(k/2);
    if(!(a<230&&b<230&&at(u,v-gap)>239&&at(u,v+gap)>239))continue;
    points.push({u:u+.5,v:v+.5,k});break search;
   }
  }
 }
 if(points.length<14)return null;
 // Median pairwise slope resists outliers from labels on the balcony.
 const median=a=>a.sort((a,b)=>a-b)[a.length>>1];
 const slope=median(points.flatMap((p,i)=>points.slice(i+1).map(q=>(q.v-p.v)/(q.u-p.u))));
 const intercept=median(points.map(p=>p.v-p.u*slope)),half=median(points.map(p=>p.k));
 const line=u=>intercept+u*slope,y=line(start+len/2);
 if(points.filter(p=>Math.abs(p.v-line(p.u))<2&&Math.abs(p.k-half)<2).length<14)return null;
 const end=start+len;
 if(Math.abs(slope)*len>half){
  const point=(u,t)=>h?[u,line(u)+t]:[line(u)+t,u];
  return {valid:true,oblique:[point(start,-half),point(end,-half),point(end,half),point(start,half)],railSamples:points.length};
 }
 return {valid:true,footprint:h?{x0:start,x1:end,y0:y-half,y1:y+half}:{y0:start,y1:end,x0:y-half,x1:y+half},railSamples:points.length};
}
