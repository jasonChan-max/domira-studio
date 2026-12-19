import {pointInRing} from './wall-contours.js';

// Detect extension marks first. A number is measured against its own two
// ticks, never against the entire width of an L-shaped apartment.
export function dimensionSpans({width,height,data}){
 const spans=[];
 for(const horizontal of [true,false]){
  const length=horizontal?width:height,rows=horizontal?height:width;
  const at=(x,y)=>data[horizontal?y*width+x:x*width+y];
  for(let y=6;y<rows-6;y++){
   if(y>rows*.28&&y<rows*.72)continue;
   let hits=0;
   const thin=x=>at(x,y)<195&&at(x,y-3)>210&&at(x,y+3)>210;
   for(let x=0;x<length;x++)hits+=Number(thin(x));
   if(hits<length*.09)continue;
   const ticks=[];
   for(let x=1;x<length-1;x++){
    let a=0,b=0;
    while(a<15&&a<=y&&at(x,y-a)<205)a++;
    while(b<15&&y+b<rows&&at(x,y+b)<205)b++;
    if(Math.min(a,b)<3||a+b<12)continue;
    if(ticks.length&&x-ticks.at(-1).end<=2)ticks.at(-1).end=x;
    else ticks.push({start:x,end:x});
   }
   const marks=ticks.filter(t=>t.end-t.start<=4).map(t=>(t.start+t.end+1)/2);
   for(let i=1;i<marks.length;i++){
    const start=marks[i-1],end=marks[i],span=end-start;
    if(span<length*.065)continue;
    let coverage=0;
    for(let x=Math.ceil(start);x<end;x++)coverage+=Number(thin(x));
    if(coverage<.55*span)continue;
    if(spans.some(s=>s.horizontal===horizontal&&Math.abs(s.line-y)<3&&Math.abs(s.start-start)<3&&Math.abs(s.end-end)<3))continue;
    spans.push({horizontal,line:y,start,end,span});
   }
  }
 }
 return spans.sort((a,b)=>b.span-a.span).slice(0,36);
}

function consensus(values,tolerance,minCount){
 const groups=values.filter(a=>a.scale>.002&&a.scale<.2).map(a=>
  values.filter(b=>Math.abs(b.scale/a.scale-1)<=tolerance)
 ).sort((a,b)=>b.length-a.length);
 const group=groups[0];
 if(!group||group.length<minCount)return null;
 if(groups.some(g=>g.length===group.length&&!g.some(r=>group.includes(r))))return null;
 return group;
}

export function calibratePlan(result,{words=[],spans=[]}={}){
 const {frame,polygons}=result;
 if(!frame)return null;
 const measured=[];
 for(const s of spans){
  const mid=(s.start+s.end)/2;
  const label=words.find(w=>/^\d{3,5}$/.test(w.text)&&
   Math.abs((s.horizontal?w.x:w.y)-mid)<Math.min(14,s.span*.1)&&
   Math.abs((s.horizontal?w.y:w.x)-s.line)<12);
  const mm=s.mm||Number(label?.text);
  if(!(mm>=400&&mm<=40000))continue;
  if(measured.some(r=>r.horizontal===s.horizontal&&Math.abs(r.start-s.start)<3&&Math.abs(r.end-s.end)<3))continue;
  measured.push({...s,mm,scale:mm/1000/s.span});
 }
 const ticks=consensus(measured,.025,2);
 const plausible=mpp=>Math.max(frame.w,frame.h)*mpp<=40&&Math.min(frame.w,frame.h)*mpp>=2;
 if(ticks){
  const weight=ticks.reduce((n,r)=>n+r.span*r.span,0);
  const metersPerPixel=ticks.reduce((n,r)=>n+r.scale*r.span*r.span,0)/weight;
  const full=(horizontal,start,length)=>{
   const candidates=ticks.filter(r=>r.horizontal===horizontal&&Math.abs(r.start-start)<=Math.max(3,length*.008)&&
    Math.abs(r.end-start-length)<=Math.max(3,length*.008));
   return new Set(candidates.map(r=>r.mm)).size===1?candidates[0].mm/1000:null;
  };
  if(plausible(metersPerPixel))return {source:'ticks',metersPerPixel,
   width:full(true,frame.x,frame.w),depth:full(false,frame.y,frame.h),
   evidence:ticks,detail:ticks.length+' 段尺寸線相互吻合（mm）'};
 }
 // For plans without ticks, use independent room labels and floor pixels.
 // Do not use the largest room label as a whole-home area.
 const rooms=[];
 for(const [index,p] of polygons.entries()){
  const labels=words.filter(w=>/^\d{1,3}\.\d{1,2}$/.test(w.text)&&pointInRing([w.x,w.y],p.polygon));
  if(labels.length!==1||!(p.pixels>0))continue;
  const sqm=Number(labels[0].text);
  if(sqm>=2&&sqm<=250)rooms.push({index,sqm,scale:Math.sqrt(sqm/p.pixels)});
 }
 const matched=consensus(rooms,.045,3);
 if(matched&&matched.length>rooms.length/2){
  const metersPerPixel=matched.map(r=>r.scale).sort((a,b)=>a-b)[Math.floor(matched.length/2)];
  if(plausible(metersPerPixel))return {source:'rooms',metersPerPixel,evidence:matched,
   detail:'按 '+matched.length+' 間房內的標註面積和地板像素估算'};
 }
 return null;
}
