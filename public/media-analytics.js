// Anonymous browser-level audience measurement; no account IDs or personal history.
const prefix='acs-media-stat:';
let sending=false;
function device(){
  let id=localStorage.getItem(prefix+'device');
  if(!id){id=crypto.randomUUID();localStorage.setItem(prefix+'device',id);}
  return id;
}
export function saveMediaStat(stat){
  try{
    const value={...stat,device:device()};
    localStorage.setItem(prefix+stat.id,JSON.stringify(value));
    void flushMediaStats();
  }catch{} // Analytics must never interrupt playback or downloads.
}
export async function flushMediaStats(){
  if(sending||!navigator.onLine)return;
  sending=true;
  try{
    const keys=Object.keys(localStorage).filter(key=>key.startsWith(prefix)&&key!==prefix+'device');
    for(const key of keys){
      const value=localStorage.getItem(key);
      if(!value)continue;
      const response=await fetch('/api/media-analytics',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:value,keepalive:true});
      if(response.ok||[400,404].includes(response.status)){
        if(localStorage.getItem(key)===value)localStorage.removeItem(key);
      }else break;
    }
  }catch{}finally{sending=false;}
}
if(typeof window!=='undefined'){
  window.addEventListener('online',flushMediaStats);
  window.addEventListener('pageshow',flushMediaStats);
  // Send what is queued when the app goes to the background; the timer does not run while it is hidden.
  document.addEventListener('visibilitychange',()=>{if(document.hidden)flushMediaStats();});
  setInterval(()=>{if(!document.hidden)flushMediaStats();},30000);
}
export const playThreshold=duration=>Math.min(10,Number.isFinite(duration)&&duration>0?duration/2:10);
export function playbackMeasurement(item,source,report=saveMediaStat){
  const newStat=()=>({id:crypto.randomUUID(),recording:item,source,started:Date.now(),seconds:0,played:false,completed:false});
  let stat=newStat(),last=null,coverage=[],lastReported=0,finished=false,started=false;
  function publish(){
    if(stat.played){report({...stat});lastReported=stat.seconds;}
  }
  return {
    sample(position,duration,rate,now=performance.now()){
      if(finished){stat=newStat();coverage=[];lastReported=0;finished=false;started=false;}
      if(!started){stat.started=Date.now();started=true;}
      if(last){
        const elapsed=(now-last.now)/1000,advance=position-last.position;
        // No seeking, stalled playback or long suspended intervals.
        if(elapsed>0&&elapsed<=3&&advance>0&&advance<=elapsed*Math.max(rate,0.25)+0.5){
          stat.seconds+=Math.min(elapsed,advance/Math.max(rate,0.25));
          coverage.push([last.position,position]);
          coverage.sort((a,b)=>a[0]-b[0]);
          coverage=coverage.reduce((out,range)=>{
            const tail=out.at(-1);
            if(tail&&range[0]<=tail[1]+0.1)tail[1]=Math.max(tail[1],range[1]);
            else out.push(range);
            return out;
          },[]);
          const covered=coverage.reduce((sum,[a,b])=>sum+Math.max(0,Math.min(duration||Infinity,b)-Math.max(0,a)),0);
          const qualified=stat.seconds+0.001>=playThreshold(duration)||Number.isFinite(duration)&&duration>0&&covered>=duration/2;
          const completed=Number.isFinite(duration)&&duration>0&&covered>=duration*0.9;
          const changed=qualified&&!stat.played||completed&&!stat.completed;
          stat.played||=qualified;stat.completed||=completed;
          if(changed||stat.seconds-lastReported>=15)publish();
        }
      }
      last={position,now};
    },
    pause(){last=null;publish();},
    end(){this.pause();finished=true;}
  };
}
export function recordDownload(item,mode){
  saveMediaStat({id:crypto.randomUUID(),recording:item,source:mode,started:Date.now(),download:true,seconds:0,played:false,completed:false});
}
