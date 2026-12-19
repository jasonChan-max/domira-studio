// A wall can turn outwards at both piers. The ordinary window check probes
// the wall centreline, which misses glass across a shallow floor projection.
export function projectedWindows(mask,width,height,blocks,thickness,gray,windows=[]){
 const result=[];
 if(!gray?.data||!(thickness>=3))return result;
 for(const horizontal of [true,false]){
  const runs=blocks.map(b=>horizontal?
   {a:b.x0,b:b.x1+1,c:(b.y0+b.y1+1)/2,t:b.y1-b.y0+1}:
   {a:b.y0,b:b.y1+1,c:(b.x0+b.x1+1)/2,t:b.x1-b.x0+1})
   .filter(r=>r.b-r.a>=3*thickness&&r.t>=.4*thickness&&r.t<=2*thickness);
  const rect=(a,b,c,d)=>horizontal?{x0:a,x1:b,y0:c,y1:d}:{x0:c,x1:d,y0:a,y1:b};
  for(const left of runs)for(const right of runs){
   const lo=left.b,hi=right.a,length=hi-lo;
   if(length<5*thickness||Math.abs(left.c-right.c)>thickness*.5)continue;
   const base=(left.c+right.c)/2;
   for(const sign of [-1,1]){
    const index=(along,d)=>{
     const t=base+d*sign,x=Math.floor(horizontal?along:t),y=Math.floor(horizontal?t:along);
     return x>=0&&x<width&&y>=0&&y<height?y*width+x:-1;
    };
    const count=(d,ok)=>{
     let hits=0;
     for(let i=1;i<16;i++){
      const j=index(lo+i*length/16,d);
      if(ok(mask[j],gray.data[j]))hits++;
     }
     return hits;
    };
    const floor=c=>c===0;
    if(count(-thickness,floor)<13||count(0,floor)<13||count(thickness,floor)<13)continue;
    let front=0,best=0;
    for(let d=Math.ceil(thickness*1.5);d<=Math.min(length*.48,thickness*5);d++){
     const glass=count(d,c=>c===3);
     if(glass<8)continue;
     const score=glass+count(d,(c,v)=>v>=180&&v<215);
     if(score>best&&count(d,(c,v)=>v>182)>=10&&count(d+2*thickness,c=>c===4)>=9){best=score;front=d;}
    }
    if(best<8||count(front/2,floor)<13)continue;
    const returns=(at,dir)=>{
     let hits=0;
     for(let i=1;i<8;i++){
      for(let k=0;k<thickness;k++){
       const c=mask[index(at+dir*k,front*i/8)];
       if(c===3||c===1){hits++;break;}
      }
     }
     return hits>=5;
    };
    const known=windows.some(p=>!p.wallSupport.bay&&p.horizontal===horizontal&&
     Math.abs((horizontal?p.cx:p.cy)-(lo+hi)/2)<thickness&&
     Math.abs((horizontal?p.cy:p.cx)-(base+sign*front))<thickness);
    const support=Number(returns(lo,-1))+Number(returns(hi,1));
    if(support<(known?1:2))continue;
    const line=base+sign*front,t=Math.min(left.t,right.t);
    const f=rect(lo,hi,line-t/2,line+t/2),a=Math.min(base,line)-t/2,b=Math.max(base,line)+t/2;
    const sides=[rect(lo-t,lo,a,b),rect(hi,hi+t,a,b)];
    const cx=(f.x0+f.x1)/2,cy=(f.y0+f.y1)/2;
    if(result.some(p=>Math.hypot(p.cx-cx,p.cy-cy)<thickness))continue;
    result.push({cx,cy,x:f.x0,y:f.y0,w:f.x1-f.x0,h:f.y1-f.y0,horizontal,cls:'window',
     source:'projection',wallSupport:{valid:true,footprint:f,sides}});
   }
  }
 }
 return result;
}
