import {shareChatAsset} from './asset-library.js';
import {api} from '../api.js';
import {esc,heading,linkButton} from '../ui.js';
import {bindChatPdfViewer} from './pdf-reader.js';
import {bindPhotoViewer,renderAttachment,visibleMessageBody,wireMedia} from './direct-messages.js';

const dateFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const threadLink=(kind,id)=>'#'+(kind==='group'?'messages':'direct-message')+'/'+encodeURIComponent(id);
const attachmentType=mime=>mime.startsWith('image/')?'Photo':mime.startsWith('video/')?'Video':
  mime.startsWith('audio/')?'Audio':mime==='application/pdf'?'PDF':'Text file';

function attachmentCard(item,scoped) {
  const path=(item.kind==='group'?'groups/':'direct-messages/')+encodeURIComponent(item.id);
  const message={...item,id:item.messageId};
  const date=new Date(item.created);
  const caption=visibleMessageBody(message);
  const context=scoped?item.sender:item.title+' · '+item.sender;
  const label=attachmentType(item.attachment_mime);
  return `<article class="panel chat-attachment-card">
    <div data-attachment-preview>${renderAttachment(path,message,{preview:true})}</div>
    <div><h2>${esc(label)}</h2><p>${esc(context)}</p>
    <time class="muted" datetime="${date.toISOString()}">${esc(dateFormat.format(date))}</time>
    ${caption?'<p class="chat-attachment-caption">'+esc(caption)+'</p>':''}</div>
    ${item.sender==='You'&&/^(image|video)\//.test(item.attachment_mime)?'<button class="button outline" type="button" data-share-asset data-kind="'+item.kind+'" data-thread="'+esc(item.id)+'" data-message="'+item.messageId+'">Add to Asset library</button>':''}
    <a class="button text-button" href="${esc(threadLink(item.kind,item.id)+'/'+item.messageId)}"
      aria-label="${esc('View '+label.toLowerCase()+' in '+item.title)}">View in chat</a>
  </article>`;
}

export function renderChatAttachments(view,part='') {
  const [kind,id]=part.split('/');
  const scoped=Boolean(part);
  const back=scoped&&id?linkButton('Back to chat',threadLink(kind,id),'outline','back'):linkButton('Messages','#messages','outline','back');
  view.innerHTML=`<section class="chat-attachments-page">
    <div class="form-actions">${back}${scoped?linkButton('All attachments','#chat-attachments','outline','folder'):''}</div>
    <div data-attachment-heading>${heading(scoped?'Chat attachments':'All attachments')}</div>
    <label class="field chat-attachment-filter">Attachment type<select>
      <option value="all">All types</option><option value="photos">Photos</option><option value="videos">Videos</option>
      <option value="audio">Audio</option><option value="documents">Documents</option>
    </select></label>
    <p role="status" data-attachment-status>Loading attachments…</p>
    <div class="chat-attachment-grid"></div>
    <div class="form-actions"><button class="button outline" type="button" data-more-attachments hidden>Load more attachments</button></div>
  </section>`;
  const chooser=view.querySelector('select');
  const title=view.querySelector('[data-attachment-heading]');
  const grid=view.querySelector('.chat-attachment-grid');
  const status=view.querySelector('[data-attachment-status]');
  const more=view.querySelector('[data-more-attachments]');
  const pdfs=bindChatPdfViewer(grid,view,{backLabel:'Back to attachments'});
  const photos=bindPhotoViewer(grid,scoped?'Conversation photos':'Chat photos');
  let request,next;

  async function load(reset=false) {
    if (reset) {
      request?.abort();
      photos.close();
      pdfs.close();
      grid.replaceChildren();
      next=null;
      more.hidden=true;
    }
    const pending=request=new AbortController();
    more.disabled=true;
    status.textContent='Loading attachments…';
    const params=new URLSearchParams({type:chooser.value});
    if (scoped) {params.set('kind',kind);params.set('id',id??'');}
    if (next) params.set('before',next);
    try {
      const {chat,attachments,nextBefore}=await api('chat-attachments?'+params,{signal:pending.signal});
      if (!view.isConnected||pending.signal.aborted) return;
      if (chat) title.innerHTML=heading('Chat attachments',chat.title);
      grid.insertAdjacentHTML('beforeend',attachments.map(item=>attachmentCard(item,scoped)).join(''));
      wireMedia(grid);
      next=nextBefore;
      more.textContent='Load more attachments';
      more.hidden=!next;
      status.textContent=grid.children.length?'':chooser.value==='all'?'No attachments yet.':'No attachments of this type.';
    } catch(error) {
      if (!view.isConnected||pending.signal.aborted) return;
      if ([401,403,404].includes(error.status)) {
        photos.close();
        pdfs.close();
        grid.replaceChildren();
        title.innerHTML=heading(scoped?'Chat attachments':'All attachments');
      }
      status.textContent=error.message;
      more.textContent='Try again';
      more.hidden=false;
    } finally {
      if (request===pending) more.disabled=false;
    }
  }
  grid.addEventListener('error',event=>{
    if (!event.target.matches('.dm-image,.dm-video')) return;
    const preview=event.target.closest('[data-attachment-preview]');
    preview.querySelector('.dm-media-error').hidden=false;
    const photo=preview.querySelector('[data-photo]');
    if (photo) photo.hidden=true;
  },true);
  grid.addEventListener('play',event=>{
    if (event.target.matches('audio,video')) {
      for (const media of grid.querySelectorAll('audio,video')) if (media!==event.target) media.pause();
    }
  },true);
  grid.addEventListener('click',async event=>{
    const button=event.target.closest('[data-share-asset]');if(!button)return;
    button.disabled=true;
    try{await shareChatAsset(button.dataset.kind,button.dataset.thread,Number(button.dataset.message));}
    catch(error){status.textContent=error.message;}finally{button.disabled=false;}
  });
  chooser.onchange=()=>load(true);
  more.onclick=()=>load();
  view.addEventListener('panelhide',()=>{
    request?.abort();
    photos.close();
    for (const media of grid.querySelectorAll('audio,video')) media.pause();
  },{once:true});
  return load(true);
}
