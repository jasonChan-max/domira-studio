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

export function resolveOpeningConflicts(doors,supported,gray,rejected){
 const kept=[];
 for(const b of doors){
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
