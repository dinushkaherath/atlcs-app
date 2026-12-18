import {ebookBooklets,ebookVolumes} from '../ebooks.js';
import {showDialog,empty,heading,icon,esc,linkButton,row,shareLinkButton} from '../ui.js';
import {mountPdfReader,savedPdfPlace} from './pdf-reader.js';

const ebookHeader=(title,action)=>'<header class="section-head reading-page-head">'+heading(title)+action+'</header>';
const readerHeader=(title,back)=>'<header class="ebook-reader-heading">'+back+heading(title)+'</header>';
const ebookRows=books=>books.map(book=>{
  const place=book.pdf?savedPdfPlace('ebook/'+book.id):null;
  const end=place&&(place.page>1||place.y>0)?'Page '+place.page:book.publisher?'Publisher':'PDF';
  return row({title:book.title,copy:book.source,href:'#ebooks/'+book.id,glyph:'book',end});
}).join('');

function openEbook(view,book) {
  const reader=document.createElement('dialog');
  reader.className='pdf-dialog';
  reader.setAttribute('aria-label',book.title+' PDF reader');
  view.replaceChildren(reader);
  let stop;
  function open(){
    stop=mountPdfReader(reader,{
      source:book.pdf,
      original:book.pdf,key:'ebook/'+book.id,title:book.title,
      back:'<a class="button pdf-back" href="#ebooks" aria-label="Back to ebooks" autofocus>'+icon('back')+'Back</a>',
      actions:shareLinkButton('#ebooks/'+book.id,book.title,{label:'Share ebook link'})
    });
    showDialog(reader);
  }
  reader.addEventListener('cancel',event=>{
    event.preventDefault();
    reader.querySelector('.pdf-back').click();
  });
  const lifecycle=new AbortController();
  view.addEventListener('panelhide',()=>{
    lifecycle.abort();
    stop?.();
    reader.close();
  },{once:true});
  // Keep the first-launch setup dialog above the reader until it closes.
  const setup=document.querySelector('#browser-setup[open]');
  if(setup)setup.addEventListener('close',open,{once:true,signal:lifecycle.signal});
  else open();
}

function renderPublisherEbook(view,book,header) {
  view.innerHTML=header+`
    <section class="panel ebook-source stack">
      <p>Read or download this free ebook directly from ${esc(book.source)}, following their distribution policy.</p>
      <div class="form-actions">
        <a class="button primary" href="${esc(book.publisher)}" target="_blank" rel="noopener noreferrer">Open publisher page</a>
        ${shareLinkButton('#ebooks/'+book.id,book.title,{label:'Share ebook link'})}
      </div>
    </section>`;
}

export function renderEbooks(view,id) {
  if(id){
    const volume=ebookVolumes.find(book=>book.id===id);
    const book=volume??ebookBooklets.find(book=>book.id===id);
    const back=linkButton('Back to ebooks','#ebooks','outline','back');
    if(!book){view.innerHTML=ebookHeader('Free ebooks',back)+empty('This ebook could not be found.');return;}
    if(book.publisher)renderPublisherEbook(view,book,readerHeader(book.title,back));
    else openEbook(view,book);
    return;
  }
  view.innerHTML=ebookHeader('Free ebooks',linkButton('Back to Bible','#bible','outline'))+`
    <div class="stack ebook-sources">
      <section class="panel ebook-source"><h2>Volumes</h2><div class="stack">${ebookRows(ebookVolumes)}</div></section>
      <section class="panel ebook-source"><h2>Booklets</h2><div class="stack">${ebookRows(ebookBooklets)}</div></section>
      <section class="panel ebook-source">
        <h2>More</h2>
        <div class="form-actions">
          <a class="button primary" href="https://www.lsm.org/booklets/" target="_blank" rel="noopener noreferrer">Living Stream Ministry booklets</a>
          <a class="button outline" href="https://biblesforamerica.org/books" target="_blank" rel="noopener noreferrer">Bibles for America</a>
          <a class="button outline" href="https://www.rhemabooks.org/en/free-christian-books/free-christian-ebooks/" target="_blank" rel="noopener noreferrer">Rhema ebooks</a>
        </div>
      </section>
    </div>`;
}
