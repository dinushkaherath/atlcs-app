import {confirmAction,esc,icon,iconButton,showDialog} from '../ui.js';

// Uploads run here rather than in the page that started them, so they keep going after the person moves to another
// page. Leaving the page asks whether to keep them going in the background or cancel them. A tray at the bottom of the
// app shows uploads whose page is not open, and closing or reloading the app asks first while any are running.
const jobs=new Set(),followers=new Map();
let tray=null,seq=0;

export const uploadsRunning=()=>[...jobs].some(job=>job.running);

// Starts an upload. `work({signal,progress})` does it and returns the message to show when it ends; `progress(text,percent)`
// reports where it is. `scope` names the page it belongs to ("library", "albums" and so on); `follow(scope,element)` on that
// page shows its progress there instead of in the tray. `done(message,error)` runs when it ends, wherever the person is.
// `route` (an address, or a function giving one) is where a press on its tray row goes; by default the page it started on.
export function startUpload(label,work,{scope,done,route=location.hash}={}){
  const controller=new AbortController();
  const job={id:++seq,label,scope,text:label,percent:null,running:true,failed:false,controller,follower:followers.get(scope)??null,message:'',route};
  jobs.add(job);
  const progress=(text,percent=null)=>{job.text=text;job.percent=percent;paint(job);};
  job.promise=(async()=>{
    try{job.message=await work({signal:controller.signal,progress})||'Upload complete.';}
    catch(error){
      job.failed=!controller.signal.aborted;
      job.message=controller.signal.aborted?label+' cancelled.':error.message||'Upload failed.';
    }
    job.running=false;
    try{done?.(job.message,job.failed);}catch{}
    paint(job);
    // A finished upload stays in the tray for a moment, or until dismissed when it failed.
    if(!job.failed)setTimeout(()=>{jobs.delete(job);draw();},followed(job)?0:6000);
    return job.message;
  })();
  draw();
  return job;
}

// Shows a page's uploads in `element` (its status line) while it is on screen, and asks before the page is left.
// `stays(route)` tells routes that are still the same page (such as another Library folder), which do not ask.
export function follow(scope,element,stays=()=>false){
  followers.set(scope,element);
  for(const job of jobs)if(job.scope===scope){job.follower=element;paint(job);}
  const panel=[...document.querySelectorAll('#view > *')].find(each=>each.contains(element));
  // One question per panel, however often the page is drawn in it.
  if(panel&&!(panel.uploadScopes??=new Set()).has(scope)){
    panel.uploadScopes.add(scope);
    panel.addEventListener('panelbeforehide',event=>{
      if(!stays(event.detail.destination??'')&&[...jobs].some(job=>job.scope===scope&&job.running))
        event.detail.requireConfirmation(()=>askToLeave(scope));
    });
  }
  draw();
}
// Uploads started from now on in this page report to its status line too.
export function attach(job,element){job.follower=element;paint(job);draw();}

export function cancelUploads(scope){for(const job of jobs)if(job.running&&(!scope||job.scope===scope))job.controller.abort(new Error('Upload cancelled.'));}

// Continue keeps them going; Cancel uploads stops them. Either way the page is left. Closing the question stays.
async function askToLeave(scope){
  const running=[...jobs].filter(job=>job.scope===scope&&job.running);
  if(!running.length)return true;
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog';
  dialog.dataset.uploadLeave='';
  dialog.setAttribute('aria-labelledby','upload-leave-text');
  const what=running.length===1?running[0].text:running.length+' uploads are';
  dialog.innerHTML=`<form method="dialog" class="stack"><p id="upload-leave-text"><strong>${esc(running.length===1?'An upload is still running.':running.length+' uploads are still running.')}</strong><br>${esc(running.length===1?what:'')}</p>
    <p class="muted">${running.length===1?'It':'They'} can keep going in the background while you use the app. Closing or reloading the app stops ${running.length===1?'it':'them'}.</p>
    <div class="form-actions">${iconButton('x','Stay on this page',{attributes:'data-stay'})}
    <button type="button" class="button outline danger" data-cancel-uploads>Cancel ${running.length===1?'upload':'uploads'}</button>
    <button type="submit" class="button primary" autofocus>Continue in background</button></div></form>`;
  document.body.append(dialog);
  return new Promise(resolve=>{
    const finish=answer=>{if(!dialog.isConnected)return;if(dialog.open)dialog.close();dialog.remove();resolve(answer);};
    dialog.querySelector('form').addEventListener('submit',event=>{event.preventDefault();finish(true);});
    dialog.querySelector('[data-cancel-uploads]').onclick=()=>{cancelUploads(scope);finish(true);};
    dialog.querySelector('[data-stay]').onclick=()=>finish(false);
    dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
    showDialog(dialog);
  });
}

// A page's status line counts only while it is on screen; a left page can stay in the document for a moment, hidden.
const followed=job=>Boolean(job.follower?.isConnected&&job.follower.getClientRects().length);
function paint(job){
  const line=job.running?job.text+(job.percent!=null?' · '+job.percent+'%':''):job.message;
  // A quiet page area (an album's own upload queue) only says the page is showing; it draws the progress itself.
  if(job.follower?.isConnected&&!('uploadQuiet' in job.follower.dataset))job.follower.textContent=line;
  const row=tray?.querySelector('[data-upload="'+job.id+'"]');
  // A row in the tray exactly when the page is not showing the upload; otherwise redraw the tray.
  if(Boolean(row)===followed(job)){draw();return;}
  if(!row)return;
  // The bar shows how far it is, so the tray keeps the room for the name.
  row.querySelector('[data-text]').textContent=job.running?job.text:job.message;
  const bar=row.querySelector('progress');
  bar.hidden=!job.running;
  if(job.percent!=null)bar.value=job.percent;else bar.removeAttribute('value');
  row.classList.toggle('failed',job.failed);
  row.querySelector('[data-cancel]').hidden=!job.running;
  row.querySelector('[data-dismiss]').hidden=job.running;
}
// The tray lists uploads whose own page is not showing them.
function draw(){
  const shown=[...jobs].filter(job=>!followed(job));
  if(!tray){
    const shell=document.querySelector('#notice')?.parentElement;
    if(!shell||!shown.length)return;
    tray=document.createElement('section');
    tray.className='notice upload-tray';
    tray.setAttribute('aria-label','Uploads');
    tray.innerHTML='<ul role="list"></ul>';
    tray.onclick=async event=>{
      const row=event.target.closest('[data-upload]'),job=[...jobs].find(each=>String(each.id)===row?.dataset.upload);
      if(!job)return;
      if(event.target.closest('[data-open]')){
        const route=String((typeof job.route==='function'?job.route():job.route)||'').replace(/^#?/,'#');
        if(route!=='#'&&route!==location.hash)location.hash=route;
        return;
      }
      // An upload can take minutes, so the X asks before stopping it; the upload may have ended while the question was open.
      if(event.target.closest('[data-cancel]')&&job.running&&await confirmAction('Cancel this upload? '+job.label+' stops, and files not yet uploaded are not saved.',{label:'Cancel upload',danger:true})&&job.running)job.controller.abort(new Error('Upload cancelled.'));
      if(event.target.closest('[data-dismiss]')){jobs.delete(job);draw();}
    };
    shell.append(tray);
  }
  const list=tray.querySelector('ul');
  list.replaceChildren(...shown.map(job=>{
    const row=document.createElement('li');
    row.dataset.upload=job.id;
    // Pressing the row opens the page the upload belongs to.
    row.innerHTML=`<button type="button" class="upload-tray-open" data-open title="Go to ${esc(job.label)}"><span class="upload-tray-icon" aria-hidden="true">${icon('upload')}</span><span class="upload-tray-text"><span data-text role="status"></span><progress max="100" aria-label="Upload progress"></progress></span></button>
      ${iconButton('x','Cancel '+job.label,{attributes:'data-cancel'})}${iconButton('x','Dismiss',{attributes:'data-dismiss hidden'})}`;
    return row;
  }));
  tray.hidden=!shown.length;
  for(const job of shown)paint(job);
  document.documentElement.style.setProperty('--upload-tray-height',tray.hidden?'0px':tray.offsetHeight+8+'px');
}

// Node tests import this module without a window.
if(typeof window!=='undefined'){
  // Routes change without a page load; the tray is checked again once the new page is showing.
  for(const type of ['hashchange','popstate'])window.addEventListener(type,()=>{if(jobs.size)for(const wait of [0,350,1000])setTimeout(draw,wait);});
  // The page can be closed or reloaded only after a warning while uploads run; they cannot continue without it.
  window.addEventListener('beforeunload',event=>{
    if(!uploadsRunning())return;
    event.preventDefault();
    event.returnValue='';
  });
  // Leaving or changing the account cancels them, as their files belong to the account that sent them.
  window.addEventListener('acs-account-scope-changed',()=>cancelUploads());
}
