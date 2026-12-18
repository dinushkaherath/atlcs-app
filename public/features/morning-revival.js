import {defaultQuietHours,morningRevivalKey,morningRevivalWindow} from '../quiet-hours.js';
import {showDialog,deviceAccountId,get,put} from '../ui.js';
import {api} from '../api.js';
import {loadTodayScripture,scriptureFigures} from './scripture-schedule.js';
import {hasGuidedRevivalCompletion,openSevenMinutes} from './seven-minutes.js';

const progressKey='morning-revival-progress';

export function startMorningRevival(initialSchedule,{onOpen,onClose}) {
  let schedule=initialSchedule,seen=null,screen=null,nextCheck;

  function check() {
    clearTimeout(nextCheck);
    if (document.hidden) return;
    if(morningRevivalWindow(schedule))nextCheck=setTimeout(check,60000-Date.now()%60000);
    const key=morningRevivalKey(schedule);
    const guided=schedule?.revival_content==='seven_minutes';
    const selection=guided?key+'/seven-minutes':key;
    if(screen){
      if(screen.hasAttribute('data-revival-lock')&&(!key||selection!==seen))screen.close();
      return;
    }
    if (!key||selection===seen) return;
    seen=selection;
    if(guided){
      if(hasGuidedRevivalCompletion(key))return;
      screen=openSevenMinutes({revivalKey:key,onOpen,onClose:finished});
      document.dispatchEvent(new Event('acs-morning-revival'));
      return;
    }
    open(key);
  }

  function finished(){
    screen=null;
    onClose();
    document.dispatchEvent(new Event('acs-morning-revival'));
  }

  function open(key) {
    const duration=(schedule?.revival_lock_min??defaultQuietHours.revival_lock_min)*60000;
    const checkpoint=get(progressKey,null);
    const saved=checkpoint?.key===key?checkpoint:null;
    const now=Date.now();
    const legacyElapsed=Number.isFinite(saved?.elapsed)?Math.max(0,saved.elapsed):0;
    const legacyTime=saved?.state?.running&&Number.isFinite(saved.state.now)?Math.max(0,now-saved.state.now):0;
    let startedAt=Number.isFinite(saved?.startedAt)?saved.startedAt:now-legacyElapsed-legacyTime;
    const elapsed=()=>Math.min(duration,Math.max(0,Date.now()-startedAt));
    const owner=crypto.randomUUID();
    const lifetime=new AbortController();
    const options={signal:lifetime.signal};
    let connected=false,busy=false,frame,poll;
    const dialog=document.createElement('dialog');
    screen=dialog;
    dialog.className='morning-revival';
    dialog.setAttribute('aria-label','Morning Revival');
    dialog.innerHTML=`<div class="morning-revival-passage" tabindex="0" role="region" aria-label="Scripture">
      <div data-revival-readings></div></div>
      <div class="morning-revival-clock" hidden>
        <span role="timer"></span>
        <progress value="0" aria-label="Morning Revival lock progress"></progress>
        <p data-timer-status role="status"></p>
      </div>
      <button type="button" class="button primary" data-open disabled>Open the app</button>`;
    const button=dialog.querySelector('[data-open]');
    const status=dialog.querySelector('[data-timer-status]');
    const readings=dialog.querySelector('[data-revival-readings]');
    const countdown=dialog.querySelector('[role=timer]');
    const clock=countdown.parentElement;
    const progress=dialog.querySelector('progress');
    progress.max=duration||1;

    function tick() {
      cancelAnimationFrame(frame);
      const remaining=duration-elapsed();
      clock.hidden=duration===0;
      button.disabled=remaining>0;
      progress.value=duration-remaining;
      const seconds=Math.ceil(remaining/1000);
      const label=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')+' remaining';
      if(countdown.textContent!==label)countdown.textContent=label;
      if(remaining>0&&!document.hidden)frame=requestAnimationFrame(tick);
    }

    function persist(){
      put(progressKey,{key,startedAt});
    }

    async function exchange(state){
      const headers={'X-ACS-Device-Account':deviceAccountId,'Content-Type':'application/json'};
      const request=state?{method:'PUT',headers,keepalive:true,body:JSON.stringify({
        action:state.owner===''?'resume':'start',owner,revision:state.revision,initial:elapsed(),windowKey:key
      })}:{headers};
      return api('revival-timer',{...request,signal:AbortSignal.timeout?.(5000)});
    }

    async function synchronize(){
      if(!deviceAccountId||!duration||busy||document.hidden)return;
      busy=true;
      try{
        let state=await exchange();
        if(!dialog.open)return;
        if(state.key===key&&!state.running&&state.elapsed<duration)state=await exchange(state);
        if(!dialog.open)return;
        if(state.key!==key){dialog.close();return;}
        startedAt=Math.min(startedAt,Date.now()-state.elapsed);
        connected=true;
        status.textContent='';
        persist();
      }catch{
        connected=false;
        status.textContent='Timer sync unavailable. Showing progress on this device.';
      }finally{busy=false;if(dialog.open)tick();}
    }

    function wake(){
      tick();
      void synchronize();
    }
    dialog.addEventListener('cancel',event=>event.preventDefault());
    button.onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{
      cancelAnimationFrame(frame);clearInterval(poll);lifetime.abort();dialog.remove();finished();
    },{once:true});
    document.body.append(dialog);
    showDialog(dialog);
    dialog.querySelector('.morning-revival-passage').focus({preventScroll:true});
    onOpen();
    document.dispatchEvent(new Event('acs-morning-revival'));
    document.addEventListener('visibilitychange',wake,options);
    window.addEventListener('pagehide',()=>cancelAnimationFrame(frame),options);
    window.addEventListener('pageshow',wake,options);
    window.addEventListener('online',wake,options);
    poll=setInterval(()=>{if(!connected)void synchronize();},5000);
    persist();
    wake();
    loadTodayScripture({signal:AbortSignal.timeout?.(4000)}).then(scripture=>{
      if (!dialog.open) return;
      readings.innerHTML=scriptureFigures(scripture);
    }).catch(()=>{
      if (dialog.open) readings.textContent='Today’s Scripture is unavailable.';
    });
  }

  window.addEventListener('acs-quiet-hours-saved',event=>{schedule=event.detail;check();});
  document.addEventListener('visibilitychange',check);
  window.addEventListener('pageshow',event=>{if(event.persisted)check();});
  check();
}
