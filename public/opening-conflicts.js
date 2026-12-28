// A curved balcony corner has a bright band with a drawn arc and blank
// exterior along its whole sweep. A swinging door encloses interior floor.
export function cornerGlass(box,windows,gray){
 if(!gray?.data||box.originalClass!=='window'||box.classification!=='exterior-opening'||
    !(box.arc?.modelScore<.15)||box.score<.5)return null;
 const {x,y,w,h}=box,r=Math.min(w,h);
 if(r<12||Math.max(w,h)>1.6*r)return null;
 const at=([x,y])=>x>=0&&y>=0&&x<gray.width&&y<gray.height?gray.data[Math.floor(y)*gray.width+Math.floor(x)]:0;
 for(const sx of [-1,1])for(const sy of [-1,1]){
  const cx=sx<0?x+w:x,cy=sy<0?y+h:y;
  const adjacent=windows.find(o=>!o.wallSupport?.bay&&!o.wallSupport?.oblique&&
   (o.horizontal?Math.abs(o.cy-cy-sy*h)<r*.45&&Math.abs(o.cx+sx*o.w/2-cx)<r*.4:
    Math.abs(o.cx-cx-sx*w)<r*.45&&Math.abs(o.cy+sy*o.h/2-cy)<r*.4));
  if(!adjacent)continue;
  const half=Math.min(.2*r,(adjacent.horizontal?adjacent.h:adjacent.w)/2);
  const point=(f,d)=>[cx+sx*(w-half+d)*Math.cos(f*Math.PI/2),cy+sy*(h-half+d)*Math.sin(f*Math.PI/2)];
  let hits=0;
  for(let i=1;i<16;i++){
   const f=i/16;
   if(at(point(f,half*2))<228)continue;
   let bright=0,dark=0;
   for(let d=-half;d<=half;d++){
    const value=at(point(f,d));
    bright+=Number(value>225);dark+=Number(value<165);
   }
   if(bright>=half&&dark)hits++;
  }
  if(hits<12)continue;
  const curve=Array.from({length:8},(_,i)=>({oblique:[
   point(i/8,-half),point((i+1)/8,-half),point((i+1)/8,half),point(i/8,half)
  ]}));
  return {...box,cls:'window',source:'curve',wallSupport:{valid:true,curve}};
 }
 return null;
}

// Dimension marks can meet both the front glass and an inner slider.
// Only discard a stub when the two longer, parallel openings bound it.
function spansGlazingReturn(b,doors,windows){
 if(b.wallSupport?.oblique||b.classification!=='interior-door'||b.arc?.found)return false;
 const h=b.horizontal,len=h?b.w:b.h,t=h?b.h:b.w;
 if(len>=2*t)return false;
 const u=h?b.cy:b.cx,v=h?b.cx:b.cy;
 const abuts=(p,sign)=>{
  const along=h?p.cy:p.cx,span=h?p.h:p.w,cross=h?p.cx:p.cy;
  return p.horizontal!==h&&span>1.5*len&&Math.abs(cross-v-sign*len/2)<t*.6&&
   Math.abs(Math.abs(along-u)-span/2)<t;
 };
 return [-1,1].some(sign=>windows.some(w=>w.wallSupport?.railSamples&&abuts(w,sign))&&
  doors.some(d=>d.score>b.score&&abuts(d,-sign)));
}

// A dimension line just outside a solid wall can fit a geometric arc.
// Verify the entire parallel wall band on the indoor side before rejecting.
function besideSolidWall(b,gray){
 if(!gray?.data||b.originalClass!=='window'||b.classification!=='exterior-opening'||
    !(b.arc?.modelScore<.15)||b.arc.double||b.wallSupport?.oblique)return false;
 const h=b.horizontal,t=h?b.h:b.w,len=h?b.w:b.h;
 if(t<5||len<2*t)return false;
 const sign=b.location?.sideA?.dominant===0?-1:b.location?.sideB?.dominant===0?1:0;
 if(!sign)return false;
 let dark=0;
 for(let i=0;i<16;i++){
  const before=dark,u=(i-7.5)*len/16;
  for(const d of [.7,.9,1.1]){
   const v=sign*t*d,x=Math.floor(b.cx+(h?u:v)),y=Math.floor(b.cy+(h?v:u));
   if(x<0||y<0||x>=gray.width||y>=gray.height)return false;
   if(gray.data[y*gray.width+x]<=185)dark++;
  }
  if(dark===before)return false;
 }
 return dark>=.8*48;
}

export function resolveOpeningConflicts(doors,supported,gray,rejected){
 const kept=[];
 for(const b of doors){
  const sides=[b.location?.sideA,b.location?.sideB];
  if(b.originalClass==='window'&&b.arc?.available&&b.arc.support===0&&
     sides.every(s=>s?.dominant===4&&s.counts[0]===0)){
   rejected.push({...b,reason:'框兩側均在室外，無地板或實測門弧'});continue;
  }
  if(besideSolidWall(b,gray)){
   rejected.push({...b,reason:'框沿室外標線，室內側為連續實牆'});continue;
  }
  if(spansGlazingReturn(b,doors,supported.windows)){
   rejected.push({...b,reason:'短框跨接窗帶與平行開口，沒有獨立門洞'});continue;
  }
  const curve=cornerGlass(b,supported.windows,gray);
  if(curve){
   supported.windows.push(curve);
   supported.reclassifiedDoors.push(b);
   continue;
  }
  // A short perpendicular proposal at a stronger door's hinge often
  // describes the printed leaf, not a second passage.
  if(b.classification==='unknown'&&!b.wallSupport?.oblique&&doors.some(d=>
   d!==b&&d.score>b.score&&d.horizontal!==b.horizontal&&d.classification==='interior-door'&&
   Math.max(b.w,b.h)<.45*Math.max(d.w,d.h)&&
   Math.abs(d.cx-b.cx)<(b.w+d.w)/2&&Math.abs(d.cy-b.cy)<(b.h+d.h)/2)){
   rejected.push({...b,reason:'門扇末端重複框'});continue;
  }
  kept.push(b);
 }
 supported.windows=supported.windows.filter(w=>{
  if(w.originalClass!=='door'||w.wallSupport?.bay||w.wallSupport?.oblique)return true;
  const f=w.wallSupport?.footprint;
  const x=f&&!w.horizontal?(f.x0+f.x1)/2:w.cx;
  const y=f&&w.horizontal?(f.y0+f.y1)/2:w.cy;
  const entry=kept.find(d=>d.originalClass==='door'&&d.arc?.found&&d.score>w.score&&
   d.horizontal===w.horizontal&&Math.abs(d.cx-x)<Math.min(d.w,w.w)*.5&&
   Math.abs(d.cy-y)<Math.min(d.h,w.h)*.5);
  if(entry)supported.rejected.push({box:w,valid:false,reason:'與入戶門重疊'});
  return !entry;
 });
 return kept;
}
