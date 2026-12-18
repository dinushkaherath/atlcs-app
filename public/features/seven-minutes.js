import {saveContent,contentRows,contentValue,syncContent} from '../account-content.js';
import {showDialog,confirmAction,deviceAccountId,get,icon,iconButton,put,time} from '../ui.js';
import {protectInput} from './forms.js';
import {loadTodayScripture,scriptureFigures} from './scripture-schedule.js';
import {guidedRevivalCompletionId} from '../quiet-hours.js';

export const sevenMinutesActivities=[
  {title:'Calling',seconds:30,instruction:'Call on the name of the Lord to set your mind on the spirit.'},
  {title:'Pray',seconds:60,instruction:'Open your heart to the Lord. Ask Him to soften and empty your heart, and tell Him you love Him.'},
  {title:'Pray-read',seconds:150,instruction:'Pray-read the passage and turn it into your own prayer.',scripture:true},
  {title:'Confess',seconds:60,instruction:'Confess what is on your conscience and ask the Lord to forgive and cleanse you.'},
  {title:'Consecration',seconds:30,instruction:'Offer yourself to the Lord afresh and give Him room in every part of your life.'},
  {title:'Thanksgiving',seconds:30,instruction:'Praise the Lord and thank Him for the people and circumstances in your life.'},
  {title:'Petition',seconds:60,instruction:'Bring your needs and growth to the Lord. Pray for people who need salvation.'}
];

const kind='seven-minutes';
const guestKey='seven-minutes-completions';
const progressKey='seven-minutes-progress';
const revivalProgressKey='seven-minutes-revival-progress';
const alertKey='seven-minutes-alerts';
const completionFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const completed=session=>deviceAccountId?contentValue(kind,session):get(guestKey,{})[session];
export const hasGuidedRevivalCompletion=key=>Boolean(completed(guidedRevivalCompletionId(key)));

export function bindSevenMinutes(root,onOpen){
  const opener=root.querySelector('[data-start-seven-minutes]');
  const latest=root.querySelector('[data-last-seven-minutes]');
  const lifetime=new AbortController();
  function showLastCompletion(){
    const values=deviceAccountId?Object.values(contentRows(kind)).map(row=>row.value):Object.values(get(guestKey,{}));
    const value=values.reduce((last,value)=>Number.isSafeInteger(value)?Math.max(last,value):last,0);
    latest.hidden=!value;
    if(value){
      latest.dateTime=new Date(value).toISOString();
      latest.textContent='Last completed '+completionFormat.format(value);
    }
  }
  window.addEventListener('acs-account-content',event=>{
    if(event.detail===kind)showLastCompletion();
  },{signal:lifetime.signal});
  root.addEventListener('panelhide',()=>lifetime.abort(),{once:true});
  opener.onclick=()=>openSevenMinutes({opener,root,onOpen});
  showLastCompletion();
  void syncContent(kind);
}

export function openSevenMinutes({opener,root,onOpen,onClose,revivalKey}){
  const locked=Boolean(revivalKey);
  if(!locked&&document.querySelector('.seven-minutes[open]'))return;
  const dialog=document.createElement('dialog');
  const labelId=locked?'guided-revival-title':'seven-minutes-title';
  dialog.className='morning-revival seven-minutes';
  dialog.toggleAttribute('data-revival-lock',locked);
  dialog.setAttribute('aria-labelledby',labelId);
  dialog.innerHTML=`
    <header class="seven-minutes-header">
      <h2 id="${labelId}">Seven Minutes with the Lord</h2>
      <button class="button outline" type="button" data-exit${locked?' hidden':''}>Exit</button>
    </header>
    <section class="seven-minutes-card" tabindex="0" aria-labelledby="${labelId}-activity">
      <div>
        <h3 id="${labelId}-activity" tabindex="-1" data-activity></h3>
        <p data-instruction></p>
        <div class="seven-minutes-reading" hidden></div>
        <p data-pray-status role="status" hidden></p>
      </div>
    </section>
    <div class="morning-revival-clock">
      <span role="timer"></span>
      <div class="seven-minutes-progress" role="progressbar" aria-label="Activity progress" aria-valuenow="0">
        <span></span>
      </div>
    </div>
    <footer class="seven-minutes-actions">
      <p data-alert-activation role="status" hidden>Tap anywhere to enable the timer chime.</p>
      <p data-completion-status role="status"></p>
      <div class="seven-minutes-controls">
        ${iconButton('mute','Card alert sound',{attributes:'data-toggle-sound'})}
        <button class="button primary" type="button" data-next disabled>Next</button>
      </div>
    </footer>`;

  const card=dialog.querySelector('.seven-minutes-card');
  const title=dialog.querySelector('[data-activity]');
  const instruction=dialog.querySelector('[data-instruction]');
  const reading=dialog.querySelector('.seven-minutes-reading');
  const readingStatus=dialog.querySelector('[data-pray-status]');
  const clock=dialog.querySelector('[role=timer]');
  const progress=dialog.querySelector('[role=progressbar]');
  const fill=progress.firstElementChild;
  const exit=dialog.querySelector('[data-exit]');
  const next=dialog.querySelector('[data-next]');
  const soundToggle=dialog.querySelector('[data-toggle-sound]');
  const alertActivation=dialog.querySelector('[data-alert-activation]');
  const status=dialog.querySelector('[data-completion-status]');
  const lifetime=new AbortController();
  const options={signal:lifetime.signal};
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
  const storageKey=locked?revivalProgressKey:progressKey;
  const checkpoint=get(storageKey,null);
  const resume=checkpoint&&(locked?checkpoint.key===revivalKey:typeof checkpoint.sessionId==='string')&&
    Number.isInteger(checkpoint.activity)&&checkpoint.activity>=0&&checkpoint.activity<sevenMinutesActivities.length&&
    (Number.isFinite(checkpoint.deadline)||Number.isFinite(checkpoint.remaining));
  const sessionId=locked?guidedRevivalCompletionId(revivalKey):resume?checkpoint.sessionId:crypto.randomUUID();
  let activity=resume?checkpoint.activity:0,duration,deadline,timer,animation,completedAt,saved=false,discarded=false,confirming=false,scripture;
  const {sound,muted,mode}=get(alertKey,{})??{};
  let soundOn=sound??(muted===false&&(mode==='sound'||mode==='both'));
  const AudioContext=window.AudioContext??window.webkitAudioContext;
  soundToggle.disabled=!AudioContext;
  let audio,cardEnded;
  const timeLeft=()=>Math.min(duration,Math.max(0,deadline-Date.now()));
  const finalActivity=()=>activity===sevenMinutesActivities.length-1;
  const soundEnabled=()=>soundOn&&!soundToggle.disabled;

  function renderSoundToggle(){
    soundToggle.setAttribute('aria-pressed',soundEnabled());
    soundToggle.title=soundToggle.disabled?'Sound unavailable':soundOn?'Mute sound':'Unmute sound';
    soundToggle.innerHTML=icon(soundEnabled()?'volume':'mute');
  }

  function prepareAlerts(){
    const enabled=soundEnabled();
    alertActivation.hidden=!enabled||navigator.userActivation?.hasBeenActive!==false;
    if(!enabled||!alertActivation.hidden)return;
    try{
      audio??=new AudioContext();
      if(audio.state!=='running')void audio.resume().catch(()=>{});
    }catch{}
  }

  function releaseSound(){
    if(audio)void audio.close().catch(()=>{});
    audio=undefined;
  }

  function alertCardEnd(){
    if(!soundEnabled()||audio?.state!=='running'||!dialog.open||document.hidden||
      (!locked&&document.querySelector('.morning-revival[data-revival-lock][open]')))return;
    const start=audio.currentTime;
    const tone=audio.createOscillator();
    const level=audio.createGain();
    tone.frequency.value=660;
    level.gain.setValueAtTime(0,start);
    level.gain.linearRampToValueAtTime(0.12,start+0.04);
    level.gain.exponentialRampToValueAtTime(0.001,start+0.5);
    tone.connect(level).connect(audio.destination);
    tone.onended=()=>{tone.disconnect();level.disconnect();};
    tone.start(start);
    tone.stop(start+0.52);
  }

  function clearProgress(){
    const current=get(storageKey,null);
    if(current?.sessionId===sessionId)put(storageKey,null);
  }

  function saveCompletion(){
    if(saved)return true;
    completedAt??=Math.min(Date.now(),deadline);
    exit.hidden=true;
    saved=Boolean(completed(sessionId))||(deviceAccountId?saveContent(kind,sessionId,completedAt,{expected:null}):
      put(guestKey,{...get(guestKey,{}),[sessionId]:completedAt}));
    if(saved&&!deviceAccountId)window.dispatchEvent(new CustomEvent('acs-account-content',{detail:kind}));
    status.textContent=saved?'':'Could not save this session. Select Complete to retry.';
    return saved;
  }

  function updateClock(){
    clearTimeout(timer);
    if(confirming)return;
    const remaining=timeLeft();
    const label=time(Math.ceil(remaining/1000))+' remaining';
    if(clock.textContent!==label)clock.textContent=label;
    const fraction=1-remaining/duration;
    progress.setAttribute('aria-valuenow',Math.floor(100*fraction));
    fill.style.transform='scaleX('+fraction+')';
    if(remaining===0){
      if(!cardEnded){
        cardEnded=true;
        alertCardEnd();
      }
      next.disabled=false;
      if(finalActivity()&&completedAt===undefined)saveCompletion();
      return;
    }
    if(!document.hidden)timer=setTimeout(updateClock,Math.max(1,remaining%1000||1000));
  }

  function stopClock(){
    clearTimeout(timer);
    animation?.cancel();
  }

  function refreshClock(){
    stopClock();
    updateClock();
    const remaining=timeLeft();
    if(remaining&&!document.hidden&&!confirming&&!reducedMotion.matches){
      animation=fill.animate({transform:[fill.style.transform,'scaleX(1)']},{duration:remaining,fill:'forwards'});
    }
  }

  function resumeClock(){
    // Expired cards still unlock on return, without replaying a missed alert.
    if(timeLeft()===0)cardEnded=true;
    refreshClock();
  }

  function renderReading(){
    const show=sevenMinutesActivities[activity].scripture;
    reading.hidden=!show||!scripture;
    reading.innerHTML=reading.hidden?'':scriptureFigures(scripture);
    readingStatus.hidden=!show||Boolean(scripture);
    readingStatus.textContent=readingStatus.hidden?'':scripture===undefined?'Loading today’s Scripture…':
      'Today’s Scripture is unavailable. You can pray-read from your Bible.';
  }

  function showActivity(previous){
    const step=sevenMinutesActivities[activity];
    title.textContent=step.title;
    instruction.textContent=step.instruction;
    renderReading();
    duration=step.seconds*1000;
    const remaining=previous?.remaining??duration;
    deadline=previous?.deadline??Date.now()+Math.min(duration,Math.max(0,remaining));
    cardEnded=Boolean(previous&&deadline<=Date.now());
    put(storageKey,{key:revivalKey,sessionId,activity,deadline});
    next.textContent=finalActivity()?'Complete':'Next';
    next.disabled=locked;
    card.scrollTop=0;
    title.focus({preventScroll:true});
    refreshClock();
  }

  async function confirmExit(){
    if(confirming)return false;
    updateClock();
    if(completedAt!==undefined&&saved)return true;
    confirming=true;
    stopClock();
    try{
      const confirmed=await confirmAction('Exit this session? Your progress will be discarded.',{label:'Exit session',danger:true});
      if(confirmed)discarded=true;
      return confirmed;
    }
    finally{
      confirming=false;
      if(dialog.open&&!discarded)refreshClock();
    }
  }

  async function exitSession(){
    if(await confirmExit()&&dialog.open)dialog.close();
  }

  protectInput(dialog,{changed:()=>dialog.open&&!saved,preserveOnNavigation:true});
  root?.addEventListener('panelbeforehide',event=>{
    if(confirming)event.preventDefault();
    else if(!saved)event.detail.requireConfirmation(confirmExit);
  },options);
  root?.addEventListener('panelhide',()=>dialog.close(),options);
  soundToggle.onclick=()=>{
    soundOn=!soundOn;
    if(!soundOn)releaseSound();
    put(alertKey,{sound:soundOn});
    renderSoundToggle();
  };
  dialog.addEventListener('click',prepareAlerts,options);
  dialog.addEventListener('keydown',prepareAlerts,options);
  renderSoundToggle();
  prepareAlerts();
  exit.onclick=exitSession;
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    if(!locked&&completedAt===undefined)void exitSession();
  });
  next.onclick=()=>{
    if(next.disabled)return;
    if(finalActivity()){
      if(saveCompletion())dialog.close();
      return;
    }
    activity++;
    showActivity();
  };
  dialog.addEventListener('close',()=>{
    stopClock();
    releaseSound();
    if(saved||discarded)clearProgress();
    lifetime.abort();
    dialog.remove();
    if(opener?.isConnected)opener.focus({preventScroll:true});
    onClose?.();
  },{once:true});

  document.body.append(dialog);
  showDialog(dialog);
  onOpen?.();
  showActivity(resume?checkpoint:undefined);
  document.addEventListener('visibilitychange',resumeClock,options);
  window.addEventListener('pagehide',stopClock,options);
  window.addEventListener('pageshow',resumeClock,options);
  window.addEventListener('focus',refreshClock,options);
  reducedMotion.addEventListener('change',refreshClock,options);
  if(locked&&deviceAccountId){
    window.addEventListener('acs-account-content',event=>{
      if(event.detail===kind&&completedAt===undefined&&completed(sessionId))dialog.close();
    },options);
    void syncContent(kind,{fresh:true});
  }
  const timeout=AbortSignal.timeout?.(5000);
  const signal=timeout&&AbortSignal.any?AbortSignal.any([lifetime.signal,timeout]):timeout??lifetime.signal;
  loadTodayScripture({signal}).then(value=>{scripture=value;},()=>{scripture=null;}).finally(()=>{
    if(!dialog.open||!sevenMinutesActivities[activity].scripture)return;
    renderReading();
  });
  return dialog;
}
