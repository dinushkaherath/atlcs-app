import {bindPhotoPreviews,originalProfilePhoto} from './photo-viewer.js';
import {bindKeyboardPreference,showDialog,empty,esc,icon,heading,initialProfile,linkButton,notice,profileForView,reloadAccount,rememberProfileEdit,row,showAvatar,iconButton,put} from '../ui.js';
import {stack,section,block} from './components.js';
import {api,readNotificationsAt} from '../api.js';
import {jsonRequest,protectDialog,protectInput} from './forms.js';
import {profileAccount} from './account.js';
import {photoFrameDialog,photoFrameEditor} from './photo-frame.js';
import {applyHandedness,preferredHand} from './theme.js';
const previewLimit=512*1024;
const originalLimit=10*1024*1024;
async function prepareAvatarPreview(file) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Choose a JPEG, PNG, or WebP photo.');
  if (file.size>originalLimit) throw new Error('Profile photos must be 10 MB or smaller.');
  const bitmap=await createImageBitmap(file).catch(()=>{throw new Error('This photo could not be opened.');});
  try {
    if (file.size<=previewLimit&&Math.max(bitmap.width,bitmap.height)<=512) return file;
    const scale=Math.min(1,512/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const context=canvas.getContext('2d');
    context.fillStyle='#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const photo=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.85));
    if (!photo||photo.size>previewLimit) throw new Error('This photo could not be resized.');
    return photo;
  } finally {
    bitmap.close();
  }
}
export function renderProfile(view,{updateContinue,checkForUpdate}) {
  view.innerHTML='<div class="section-head profile-heading">'+heading('Profile')+
    '<div class="form-actions profile-header-actions"><button class="button outline" data-update-check type="button" aria-keyshortcuts="Control+u Meta+u">Check for updates</button>'+
    '<div data-profile-admin hidden></div></div><p data-update-status class="muted" role="status"></p></div>'+
    '<section class="panel profile-panel"><form class="profile-form"><div class="form-actions profile-picture-actions">'+
    '<button class="profile-photo" data-view-photo="profile" type="button" aria-label="View profile photo" aria-haspopup="dialog" disabled><span data-avatar aria-hidden="true">'+icon('profile')+'</span></button>'+
    '<button class="button outline" data-edit-avatar type="button" disabled>Add profile photo</button>'+
    '<label class="check-label" data-remove-photo hidden><input name="removePhoto" type="checkbox"> Remove photo</label></div><label class="field"><span>Display name</span><input name="name" maxlength="60" required placeholder="Your name" autocomplete="name"></label>'+
    '<label class="field" data-phone-field hidden><span>Phone number (optional)</span><input name="phone" type="tel" autocomplete="tel" maxlength="30" placeholder="+1 555 123 4567"><small>Allows members who know your number to find you. Not verified.</small></label>'+
    '<div class="form-actions"><button class="button primary" type="submit">Save profile</button>'+
    '</div></form>'+
    '<p class="section-note muted" data-profile-status role="status"></p></section>'+
    photoFrameDialog(true)+
    '<section class="panel account-panel" data-account><p class="muted">Loading account…</p></section><div data-giving-history hidden></div><div data-shop-orders hidden></div><div data-my-appointments></div>'+
    '<details class="panel profile-disclosure"><summary>Continue playing</summary>'+linkButton('Play history','#history','text-button','history')+'<div data-profile-continue></div></details>'+
    block(section('Community')+stack([row({title:'Messages',copy:'Open direct and group conversations',href:'#messages',glyph:'users'}),row({title:'Message admins',copy:'Private conversation with ACS administrators',href:'#admin-messages',glyph:'message'})].join('')))+
    block(section('Settings')+stack([
      '<div class="panel"><label class="field">Preferred hand<select data-preferred-hand aria-describedby="preferred-hand-help">'+
      '<option value="right">Right hand</option><option value="left">Left hand</option></select></label>'+
      '<p class="muted section-note" id="preferred-hand-help">Moves mobile controls closer to your thumb on this device.</p></div>',
      '<div class="panel"><label class="check-label"><input type="checkbox" data-keyboard-preference aria-describedby="keyboard-preference-help"> Enable keyboard shortcuts</label>'+
      '<p class="muted section-note" id="keyboard-preference-help">Press ? to see shortcuts for the current page. This setting is saved on this device.</p></div>',
      '<button class="list-row" data-open-app-guide type="button"><span class="row-icon">'+icon('book')+'</span><strong>App guide</strong><span class="end">'+icon('next')+'</span></button>',
      row({title:'Appearance and storage',href:'#settings',glyph:'settings'}),
      row({title:'Notification settings',copy:'Push, alerts, email and quiet hours',href:'#notifications/settings',glyph:'bell'}),
      row({title:'Morning Revival',href:'#notifications/morning-revival',glyph:'history'}),
      '<button class="list-row" data-open-feedback type="button"><span class="row-icon">'+icon('edit')+'</span><strong>Report a bug or suggest an improvement</strong><span class="end">'+icon('next')+'</span></button>'
    ].join('')))+
    '<dialog data-feedback aria-labelledby="feedback-title"><header class="dialog-head"><h2 id="feedback-title">Send feedback</h2>'+
    '<button class="icon-button" data-close-feedback type="button" aria-label="Close feedback">'+icon('x')+'</button></header>'+
    '<form class="dialog-content v2-form">'+feedbackFields()+'</form></dialog>';
  updateContinue(view);
  bindKeyboardPreference(view.querySelector('[data-keyboard-preference]'));
  const hand=view.querySelector('[data-preferred-hand]');
  hand.value=preferredHand();
  hand.onchange=()=>{
    if(!put('preferred-hand',hand.value)){
      hand.value=preferredHand();
      notice('Device storage could not save your preferred hand.');
      return;
    }
    applyHandedness();
  };
  view.querySelector('[data-update-check]').addEventListener('click',event=>checkForUpdate(event,view));
  bindFeedback(view);
  const form=view.querySelector('.profile-form');
  const status=view.querySelector('[data-profile-status]');
  const avatar=view.querySelector('[data-avatar]');
  const viewPhoto=view.querySelector('[data-view-photo]');
  bindPhotoPreviews(view);
  avatar.addEventListener('error',()=>{viewPhoto.disabled=true;},true);
  const save=form.querySelector('[type=submit]');
  const remove=form.querySelector('[data-remove-photo]');
  const editAvatar=view.querySelector('[data-edit-avatar]');
  const dialog=view.querySelector('.photo-frame-dialog');
  const openEditor=photoFrameEditor(dialog);
  const {name,phone,removePhoto}=form.elements;
  const photo=dialog.querySelector('[data-photo-picker]');
  let saved,version='',draft=null,editing=false,saving=false,photoEdit,canUploadPhoto=false;
  protectInput(form,{changed:()=>Boolean(saved&&(draft||removePhoto.checked||name.value!==saved.name||
    (saved.email&&phone.value!==(saved.phone??''))))});
  const changePhoto=dialog.querySelector('[data-change-photo]');
  let nameRevision=0,phoneRevision=0;
  function clearSavedStatus() {
    if(status.textContent==='Profile saved.')status.textContent='';
  }
  name.addEventListener('input',()=>{nameRevision++;clearSavedStatus();});
  phone.addEventListener('input',()=>{phoneRevision++;clearSavedStatus();});

  function updateControls() {
    save.disabled=!saved||editing||saving;
    name.disabled=phone.disabled=!saved;
    removePhoto.disabled=save.disabled;
    remove.hidden=!saved?.photo&&!draft?.file;
    editAvatar.disabled=save.disabled||(!canUploadPhoto&&(remove.hidden||removePhoto.checked));
    changePhoto.hidden=!canUploadPhoto;
    editAvatar.textContent=remove.hidden||removePhoto.checked?'Add profile photo':'Edit profile photo';
    editAvatar.hidden=!canUploadPhoto&&remove.hidden;
  }
  function updatePreview() {
    const frame=draft?.frame??saved.frame;
    const src=removePhoto.checked?'':draft?.src||saved.photo;
    showAvatar(avatar,{name:name.value,emoji:saved.emoji,photo:src,frame},draft?.src?'':version);
    viewPhoto.disabled=!src;
    updateControls();
  }
  function clearDraft() {
    if (draft?.src) URL.revokeObjectURL(draft.src);
    draft=null;
  }
  function show(data,{keepName=false,keepPhone=false}={}) {
    if (!form.isConnected) return;
    saved=data;
    if(!keepName)name.value=data.name;
    if(!keepPhone)phone.value=data.phone??'';
    form.querySelector('[data-phone-field]').hidden=!data.email;
    updatePreview();
    showAvatar(document.querySelector('.profile-link'),data,version);
  }
  updateControls();

  async function editPhoto(file) {
    if (save.disabled) return;
    editing=true;
    clearSavedStatus();
    updateControls();
    let newSrc;
    try {
      const preview=file?await prepareAvatarPreview(file):null;
      if (!form.isConnected) return;
      if (file) newSrc=URL.createObjectURL(file);
      const src=newSrc||draft?.src||originalProfilePhoto(saved.photo);
      const frame=await openEditor(src,file?undefined:(draft?.frame??saved.frame??undefined));
      if (!frame||!form.isConnected) return;
      if (file) {
        clearDraft();
        draft={file,preview,src:newSrc,frame};
        newSrc=null;
      } else {
        draft={...draft,frame};
      }
      removePhoto.checked=false;
      updatePreview();
      status.textContent='Save profile to apply your photo.';
    } catch(error) {
      if (form.isConnected) status.textContent=error.message;
    } finally {
      if (newSrc) URL.revokeObjectURL(newSrc);
      editing=false;
      updateControls();
      if (form.isConnected) editAvatar.focus({preventScroll:true});
    }
  }
  photo.addEventListener('change',async()=>{
    const file=photo.files[0];
    photo.value='';
    if (!file) return;
    if (dialog.open) {
      dialog.close();
      await photoEdit;
    }
    if (form.isConnected) photoEdit=editPhoto(file);
  });
  editAvatar.addEventListener('click',()=>{
    if (remove.hidden||removePhoto.checked) {if(canUploadPhoto) photo.click();}
    else photoEdit=editPhoto();
  });
  changePhoto.addEventListener('click',()=>{if(canUploadPhoto)photo.click();});
  removePhoto.addEventListener('change',()=>{clearSavedStatus();updatePreview();});
  view.addEventListener('panelhide',()=>{
    if (dialog.open) dialog.close();
    clearDraft();
  },{once:true});

  const account=view.querySelector('[data-account]');
  const adminLink=view.querySelector('[data-profile-admin]');
  function showAdmin(label) {
    if (!adminLink.isConnected) return;
    adminLink.innerHTML=linkButton(label,'#admin','outline','shield');
    if(label==='Admin Panel')adminLink.querySelector('a').title='Admin Panel (g then a)';
    adminLink.hidden=false;
  }
  profileForView().then(data=>{
    if (!data||!account.isConnected) return;
    canUploadPhoto=Boolean(data.communityApproved||data.admin);
    show(data);
    if (data.admin||Object.values(data.permissions??{}).some(Boolean)) showAdmin('Admin Panel');
    else if (data.email) api('admin/access').then(access=>{
      if (access.setup) showAdmin('Set up admin access');
    }).catch(()=>{});
    profileAccount(account,data,reloadAccount);
    if(data.email){
      view.querySelector('[data-my-appointments]').innerHTML=block(section('Appointments')+stack(row({title:'My appointments',href:'#appointments',glyph:'calendar'})));
      api('shop/availability').then(info=>{const node=view.querySelector('[data-shop-orders]');if(info.enabled&&info.signedIn&&node?.isConnected){node.hidden=false;node.innerHTML=block(section('Orders')+stack(row({title:'My orders',href:'#shop/orders',glyph:'folder',copy:'Merchandise receipts and pickup status'})));}}).catch(()=>{});
      api('giving').then(info=>{const node=view.querySelector('[data-giving-history]');if(info.enabled&&info.signedIn&&node?.isConnected){node.hidden=false;node.innerHTML=block(section('Payments')+stack(row({title:'Giving history',href:'#giving/history',glyph:'heart',copy:'Private giving records and monthly plans'})));}}).catch(()=>{});
    }
  }).catch(error=>{
    if (status.isConnected) status.textContent=error.message;
    if (account.isConnected) account.textContent=error.message;
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (save.disabled) return;
    saving=true;
    const submittedName=nameRevision,submittedPhone=phoneRevision;
    updateControls();
    status.textContent='';
    try {
      const fields={name:name.value,removePhoto:removePhoto.checked};
      if(saved.email)fields.phone=form.elements.phone.value.trim();
      if (draft&&!fields.removePhoto) fields.frame=draft.frame;
      let request=jsonRequest('POST',fields);
      if (draft?.file&&!fields.removePhoto) {
        const body=new FormData();
        for (const [key,value] of Object.entries(fields)) body.set(key,key==='frame'?JSON.stringify(value):value);
        body.set('photo',draft.preview,'profile-preview');
        if (draft.preview!==draft.file) body.set('original',draft.file,'profile-original');
        request={method:'POST',body};
      }
      const data=await api('profile',request);
      rememberProfileEdit(saved,data);
      if (!form.isConnected) return;
      clearDraft();
      removePhoto.checked=false;
      version=Date.now();
      const keepName=nameRevision!==submittedName,keepPhone=phoneRevision!==submittedPhone;
      show({...saved,...data},{keepName,keepPhone});
      if(!keepName&&!keepPhone)status.textContent='Profile saved.';
    } catch(error){if (status.isConnected) status.textContent=error.message;}
    finally {saving=false;updateControls();}
  });
}

function feedbackFields(){
  return '<label class="field">Feedback type<select name="category" required>'+
    '<option value="bug">Bug report</option><option value="suggestion">Improvement suggestion</option></select></label>'+
    '<label class="field">Your feedback<textarea name="message" rows="5" maxlength="1000" required></textarea></label>'+
    (initialProfile?.email?'<label class="check-label"><input type="checkbox" name="notifyOnResolution" checked> Notify me when this feedback is resolved</label>':
      '<p class="muted">Sign in to receive a notification when feedback is resolved.</p>')+
    '<div class="form-actions"><button class="button primary" type="submit">Send feedback</button></div>'+
    '<p class="muted" role="status" hidden></p>';
}

function bindFeedbackForm(form,onSaved){
  const send=form.querySelector('[type=submit]');
  const status=form.querySelector('[role=status]');
  const {category,message,notifyOnResolution}=form.elements;
  const changes=protectInput(form,{changed:()=>Boolean(message.value.trim())||notifyOnResolution?.checked===false});
  form.addEventListener('input',()=>{if(!send.disabled)status.hidden=true;});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(send.disabled)return;
    const data={category:category.value,message:message.value,notifyOnResolution:notifyOnResolution?.checked??false};
    category.disabled=message.readOnly=true;
    if(notifyOnResolution)notifyOnResolution.disabled=true;
    send.disabled=true;
    status.hidden=false;
    status.textContent='Saving feedback…';
    try{
      await api('feedback',jsonRequest('POST',data));
      if(!form.isConnected)return;
      form.reset();
      status.textContent='Feedback saved. Thank you.';
      onSaved?.();
    }catch(error){
      status.textContent=error.message;
    }finally{
      category.disabled=message.readOnly=false;
      if(notifyOnResolution)notifyOnResolution.disabled=false;
      send.disabled=false;
    }
  });
  return changes;
}

function bindFeedback(view){
  const dialog=view.querySelector('[data-feedback]');
  const form=dialog.querySelector('form');
  const status=form.querySelector('[role=status]');
  const changes=bindFeedbackForm(form,()=>{
    status.hidden=true;
    dialog.close();
    notice('Feedback saved. Thank you.');
  });
  view.querySelector('[data-open-feedback]').addEventListener('click',()=>showDialog(dialog));
  protectDialog(dialog,changes,{closeButton:dialog.querySelector('[data-close-feedback]'),onDiscard:()=>{
    form.reset();
    status.hidden=true;
  }});
  view.addEventListener('panelhide',()=>{if(dialog.open)dialog.close();},{once:true});
}

export function renderFeedbackSubmission(view){
  view.innerHTML='<div class="back">'+linkButton('Back to More','#more','outline','back')+'</div>'+
    heading('Send feedback','Report a bug or suggest an improvement.')+
    '<form class="panel v2-form" data-feedback-form>'+feedbackFields()+'</form>';
  bindFeedbackForm(view.querySelector('[data-feedback-form]'));
}

export async function renderFeedbackStatus(view,id) {
  const back=linkButton('Notifications','#notifications','outline','back');
  view.innerHTML='<div class="back">'+back+'</div>'+heading('Your feedback')+
    '<div data-feedback-status><p class="muted" role="status">Loading feedback…</p></div>';
  const slot=view.querySelector('[data-feedback-status]');
  try {
    const item=await api('feedback/'+encodeURIComponent(id));
    if (!slot.isConnected) return;
    const date=value=>esc(new Date(value).toLocaleString());
    readNotificationsAt('#feedback/'+id);
    const title=item.category==='bug'?'Bug report':'Improvement suggestion';
    slot.innerHTML='<article class="panel"><h2>'+title+'</h2><p class="muted">Submitted '+date(item.created_at)+'</p>'+
      '<p>'+(item.resolved_at===null?'Status is open.':'Resolved '+date(item.resolved_at))+'</p>'+
      '<p class="announcement-text">'+esc(item.message)+'</p>'+(item.resolution_reply?'<h3>ACS reply</h3><p class="announcement-text">'+esc(item.resolution_reply)+'</p>':'')+'</article>';
  } catch(error) {
    if (slot.isConnected) slot.innerHTML=empty(error.message,error.status===401?linkButton('Open Profile','#profile'):'');
  }
}
