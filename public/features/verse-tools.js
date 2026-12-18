import {keyboardShortcutsEnabled,showDialog,get,put,esc,icon,notice,iconButton,openShareLink} from '../ui.js';
import {bibleBookPath,bibleTranslationAbbreviation,bibleTranslations} from '../bible-translations.js';
import {fetchJSON} from './data.js';
import {protectDialog,protectInput} from './forms.js';
import {loadPronunciations} from '../pronunciations.js';

export function verseReference(book,chapter,verses) {
  const sorted=[...new Set(verses)].sort((a,b)=>a-b);
  const ranges=[];
  for(const verse of sorted){
    const latest=ranges.at(-1);
    if(latest&&latest[1]+1===verse)latest[1]=verse;
    else ranges.push([verse,verse]);
  }
  return book+' '+chapter+':'+ranges.map(([start,end])=>start===end?String(start):start+'–'+end).join(', ');
}

export function verseDialog(title,content,restore=document.activeElement) {
  const dialog=document.createElement('dialog');
  dialog.className='verse-dialog bible-dialog';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<div class="bible-dialog-header"><h2>'+esc(title)+'</h2><form method="dialog">'+iconButton('x','Close',{type:'submit'})+'</form></div>'+content;
  document.body.append(dialog);
  dialog.onclose=()=>{
    dialog.remove();
    if(restore?.isConnected)restore.focus({preventScroll:true});
  };
  showDialog(dialog);
  return dialog;
}

function toggleDialogShortcut(dialog,key){
  dialog.addEventListener('keydown',event=>{
    if(!keyboardShortcutsEnabled()||!dialog.open||event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.key!==key)return;
    event.preventDefault();
    if(!event.repeat)dialog.close();
  });
}

const records=()=>get('verse-tools',{});
const comparisonKey='bible-comparison-translations';
function comparisonChoices(){
  const saved=get(comparisonKey,[]);
  return new Set(Array.isArray(saved)?saved:[]);
}
function openVerseComparison(button,translation,b,c,numbers,nodeText,reference){
  const remembered=comparisonChoices();
  const choices=Object.entries(bibleTranslations).filter(([code])=>code!==translation).map(([code,name])=>{
    const abbreviation=bibleTranslationAbbreviation(code);
    return '<button type="button" class="button outline" value="'+code+'" title="'+esc(name)+'" aria-label="'+
      esc(abbreviation+' — '+name)+'" aria-pressed="'+remembered.has(code)+'">'+abbreviation+'</button>';
  }).join('');
  const dialog=verseDialog('Compare verses','<fieldset class="bible-compare-options"><legend>Compare with</legend>'+
    '<div>'+choices+'</div></fieldset><div class="bible-compare-results"></div>',button);
  toggleDialogShortcut(dialog,'c');
  const options=dialog.querySelector('.bible-compare-options');
  const results=dialog.querySelector('.bible-compare-results');
  const loaded=new Map();
  const selected=()=>[...options.querySelectorAll('button[aria-pressed="true"]')].map(choice=>choice.value);

  function render(){
    const codes=[translation,...selected()];
    results.innerHTML=numbers.map(number=>{
      const rows=codes.map(code=>{
        const current=code===translation;
        const chapter=loaded.get(code);
        const text=current?nodeText(number):chapter===undefined?'Loading…':chapter===null?
          'Translation unavailable.':'Verse unavailable in this translation.';
        const label=bibleTranslationAbbreviation(code)+(current?' · Current':'');
        return '<dt title="'+esc(bibleTranslations[code])+'">'+label+'</dt><dd>'+esc(chapter?.[number-1]??text)+'</dd>';
      }).join('');
      return '<section><h3>'+esc(reference([number]))+'</h3><dl>'+rows+'</dl></section>';
    }).join('');
  }
  function loadComparison(){
    render();
    for(const code of selected()){
      if(loaded.has(code))continue;
      loaded.set(code,undefined);
      void fetchJSON(bibleBookPath(code,b)).then(
        data=>loaded.set(code,data[c-1]??null),
        ()=>loaded.set(code,null)
      ).then(()=>{if(dialog.open)render();});
    }
  }
  options.onclick=({target})=>{
    const choice=target.closest('button');
    if(!choice)return;
    const pressed=choice.getAttribute('aria-pressed')!=='true';
    choice.setAttribute('aria-pressed',pressed);
    const saved=comparisonChoices();
    if(pressed)saved.add(choice.value);
    else saved.delete(choice.value);
    put(comparisonKey,[...saved]);
    loadComparison();
  };
  loadComparison();
}

export function wireSavedVerses(savedButton,books,navigate){
  savedButton.disabled=false;
  savedButton.onclick=()=>{
    const filters=[['all','All'],['saved','Marked'],['highlight','Highlights'],['note','Notes']];
    const dialog=verseDialog('Marked verses','<div class="saved-verse-filters" role="group" aria-label="Filter verses">'+
      filters.map(([key,label])=>'<button type="button" class="button outline" data-saved-filter="'+key+
        '" aria-pressed="'+(key==='all')+'">'+label+'</button>').join('')+
      '</div><div class="bible-search-results" aria-live="polite"></div>',savedButton);
    const results=dialog.querySelector('.bible-search-results');
    const entries=[];
    for(const [id,value] of Object.entries(records())){
      if(!value||typeof value!=='object')continue;
      const parts=id.replace(/^passage:/,'').split(':');
      const translation=parts.length===4?parts.shift():'rcv';
      if(!Object.hasOwn(bibleTranslations,translation))continue;
      const [targetBook,chapter,verse]=parts.map(Number);
      if(!books[targetBook]||!Number.isInteger(chapter)||chapter<1||chapter>books[targetBook][1])continue;
      const legacyVerse=!id.startsWith('passage:');
      const saved=Boolean(value.saved??legacyVerse),highlight=Boolean(value.highlight??legacyVerse),note=Boolean(value.note);
      if(saved||highlight||note)entries.push({value,translation,targetBook,chapter,verse,saved,highlight,note});
    }
    function render(filter){
      const matches=filter==='all'?entries:entries.filter(entry=>entry[filter]);
      results.replaceChildren();
      if(!matches.length){
        const message=document.createElement('p');
        message.className='muted';
        message.textContent=({all:'Select a verse to mark it, highlight it, or add a note.',
          saved:'No marked verses yet.',highlight:'No highlighted verses yet.',note:'No verse notes yet.'})[filter];
        results.append(message);
      }
      for(const {value,translation,targetBook,chapter,verse,saved,highlight,note} of matches){
        const button=document.createElement('button');
        button.type='button';
        button.className='bible-result saved-verse-result';
        const ref=document.createElement('strong');
        ref.textContent=value.ref+(translation==='rcv'?'':' ('+translation.toUpperCase()+')');
        const text=document.createElement('span');
        text.textContent=value.note||value.text||'';
        button.append(ref,text);
        if(note&&value.text){
          const excerpt=document.createElement('span');
          excerpt.className='saved-verse-excerpt';
          excerpt.textContent=value.text;
          button.append(excerpt);
        }
        const marks=document.createElement('small');
        marks.className='muted';
        marks.textContent=[saved?'Marked':'',highlight?'Highlighted':'',note?'Note':''].filter(Boolean).join(' · ');
        button.append(marks);
        button.onclick=()=>{
          dialog.close();
          navigate(targetBook,chapter,value.verses?.[0]??verse,undefined,value.verses,translation);
        };
        results.append(button);
      }
    }
    const buttons=dialog.querySelectorAll('[data-saved-filter]');
    for(const button of buttons)button.onclick=()=>{
      for(const option of buttons)option.setAttribute('aria-pressed',String(button===option));
      render(button.dataset.savedFilter);
    };
    render('all');
  };
}

function openPronunciations(button,numbers,nodeText,reference){
  const dialog=verseDialog('Pronunciation','<p class="muted" data-pronunciation-status role="status">Loading pronunciations…</p><div data-pronunciation-results></div>',button);
  toggleDialogShortcut(dialog,'p');
  const status=dialog.querySelector('[data-pronunciation-status]');
  const results=dialog.querySelector('[data-pronunciation-results]');
  loadPronunciations().then(lookup=>{
    if(!dialog.open)return;
    results.innerHTML=numbers.map(number=>{
      const title=reference([number]);
      const rows=lookup(nodeText(number),title)
        .filter(({variants})=>variants.length>0)
        .map(({word,variants})=>'<tr><th scope="row">'+esc(word)+'</th><td>'+
          variants.map(esc).join('<br>')+'</td></tr>').join('');
      return rows?'<table class="bible-pronunciations"><caption>'+esc(title)+'</caption><thead><tr><th scope="col">Word</th>'+
        '<th scope="col">Pronunciation</th></tr></thead><tbody>'+rows+'</tbody></table>':'<p>No pronunciation entries in '+esc(title)+'.</p>';
    }).join('');
    status.textContent='';
    status.hidden=true;
  }).catch(()=>{if(dialog.open)status.textContent='The pronunciation dictionary could not load. Close this popup and try again.';});
}

export function wireVerseTools(panel,books,b,c,nodes,{onSelect,translation='rcv'}={}) {
  const key=(translation==='rcv'?'':translation+':')+b+':'+c, book=books[b][0];
  const toolbar=panel.querySelector('[data-verse-actions]');
  const selected=new Set();
  let anchor=null,rangeBase=null,choosingEnd=false;
  const nodeText=index=>nodes[index-1].querySelector('span').textContent;
  const selectedNumbers=()=>[...selected].sort((a,z)=>a-z);
  const reference=numbers=>verseReference(book,c,numbers);
  const passageText=numbers=>numbers.map(n=>n+' '+nodeText(n)).join('\n');
  const store=value=>{
    if(put('verse-tools',value))return true;
    notice('Device storage could not save your changes.');
    return false;
  };
  toolbar.setAttribute('role','group');
  toolbar.setAttribute('aria-label','Selected verse actions');
  toolbar.innerHTML='<div class="bible-selection-heading"><div class="bible-selection-summary" aria-live="polite">'+
    '<strong data-selection-reference></strong><p data-selection-hint hidden>Choose the last verse.</p></div>'+
    '<button class="button text-button" type="button" data-verse-action="range">Select range</button>'+
    iconButton('message','Pronunciation',{attributes:'data-verse-action="pronunciation" aria-haspopup="dialog"'})+
    '</div><div class="bible-selection-actions">'+
    [['copy','Copy','copy'],['share','Share','share'],['save','Mark','bookmark'],['compare','Compare','compare'],
      ['highlight','Highlight','highlight'],['note','Note','edit'],['clear','Clear','x']].map(([action,label,glyph])=>
      '<button class="button text-button" type="button" data-verse-action="'+action+'" aria-label="'+label+
      '" title="'+label+'">'+icon(glyph)+'</button>').join('')+'</div>';
  const rangeButton=toolbar.querySelector('[data-verse-action="range"]');
  const rangeHint=toolbar.querySelector('[data-selection-hint]');
  function updateToggle(action,active,label){
    const button=toolbar.querySelector('[data-verse-action='+action+']');
    button.classList.toggle('is-applied',active);
    button.setAttribute('aria-label',label);
    button.title=label;
  }

  function render() {
    const data=records();
    nodes.forEach((node,i)=>{
      const record=data[key+':'+(i+1)],pressed=selected.has(i+1);
      node.classList.toggle('verse-highlight',Boolean(record&&(record.highlight??true)));
      node.classList.toggle('verse-selected',pressed);
      node.setAttribute('aria-pressed',String(pressed));
    });
    toolbar.hidden=!selected.size;
    if(!selected.size)return;
    onSelect?.();
    rangeButton.textContent=choosingEnd?'Cancel range':'Select range';
    rangeHint.hidden=!choosingEnd;
    const numbers=selectedNumbers();
    const label=toolbar.querySelector('[data-selection-reference]');
    label.textContent=label.title=reference(numbers);
    const saved=numbers.every(n=>{
      const record=data[key+':'+n];
      return record&&(record.saved??true);
    });
    const highlighted=numbers.every(n=>{
      const record=data[key+':'+n];
      return record&&(record.highlight??true);
    });
    updateToggle('save',saved,saved?'Unmark':'Mark');
    updateToggle('highlight',highlighted,highlighted?'Remove highlight':'Highlight');
  }

  function toggleVerse(index) {
    rangeBase=null;
    if(selected.delete(index)){
      if(anchor===index)anchor=[...selected].at(-1)??null;
    }else{
      selected.add(index);
      anchor=index;
    }
    nodes[index-1].classList.remove('bible-target');
    render();
  }

  function extendSelection(index,start=index){
    anchor??=start;
    // Retain individual selections as the endpoint moves in either direction.
    rangeBase??=new Set(selected);
    selected.clear();
    for(const number of rangeBase)selected.add(number);
    for(let number=Math.min(anchor,index);number<=Math.max(anchor,index);number++){
      if(!nodes[number-1])continue;
      selected.add(number);
      nodes[number-1].classList.remove('bible-target');
    }
    if(choosingEnd){
      anchor=index;
      rangeBase=null;
      choosingEnd=false;
    }
    render();
  }

  function clearSelection(){
    if(!selected.size)return;
    for(const number of selected)nodes[number-1]?.classList.remove('bible-target');
    selected.clear();
    anchor=rangeBase=null;
    choosingEnd=false;
    render();
  }

  function cancelSelection(){
    if(!selected.size)return false;
    const restore=toolbar.contains(document.activeElement)?nodes[(anchor??selectedNumbers()[0])-1]:null;
    if(choosingEnd){
      choosingEnd=false;
      render();
    }else clearSelection();
    restore?.focus({preventScroll:true});
    return true;
  }

  function keyboardRange(direction,focused){
    const index=nodes.indexOf(focused)+1||anchor||nodes.findIndex(Boolean)+1;
    if(!index)return false;
    let next=index;
    if(direction==='first')next=nodes.findIndex(Boolean)+1;
    else if(direction==='last')next=nodes.findLastIndex(Boolean)+1;
    else{
      const step=direction==='down'||direction==='right'?1:-1;
      let candidate=index+step;
      while(candidate>0&&candidate<=nodes.length&&!nodes[candidate-1])candidate+=step;
      if(nodes[candidate-1])next=candidate;
    }
    if(!nodes[next-1])return false;
    extendSelection(next,index);
    nodes[next-1].focus({preventScroll:true});
    nodes[next-1].scrollIntoView({block:'nearest'});
    return true;
  }

  async function runAction(button,restore=button,numbers=selectedNumbers()){
    if(!button||!numbers.length)return;
    const action=button.dataset.verseAction, ref=reference(numbers);
    if(action==='range'){
      choosingEnd=!choosingEnd;
      rangeBase=null;
      render();
      if(choosingEnd)nodes[anchor-1].focus({preventScroll:true});
      return;
    }
    if(action==='clear'){
      clearSelection();
      nodes[numbers[0]-1].focus({preventScroll:true});
      return;
    }
    if(action==='compare'){
      openVerseComparison(restore,translation,b,c,numbers,nodeText,reference);
      return;
    }
    if(action==='pronunciation'){
      openPronunciations(restore,numbers,nodeText,reference);
      return;
    }
    const citation=ref+(translation==='rcv'?'':' ('+translation.toUpperCase()+')');
    const text=citation+'\n'+(numbers.length===1?nodeText(numbers[0]):passageText(numbers));
    if(action==='share'){
      openShareLink('#bible/'+[translation,b,c,numbers.join(',')].join('/'),citation,button,text);
      return;
    }
    if(action==='copy'){
      try{
        await navigator.clipboard.writeText(text);
        notice('Verses copied.');
      }catch{
        const dialog=verseDialog('Copy verses','<label class="field">Passage<textarea readonly rows="6">'+esc(text)+'</textarea></label>',restore);
        dialog.querySelector('textarea').select();
      }
      return;
    }
    if(action==='note'){
      const id=numbers.length===1?key+':'+numbers[0]:'passage:'+key+':'+numbers.join(',');
      const previous=records()[id];
      const dialog=verseDialog('Private note','<form class="v2-form"><p>'+esc(ref)+'</p><label class="field">Note<textarea name="note" maxlength="2000" rows="4">'+esc(previous?.note||'')+'</textarea></label><button class="button primary">Save note</button></form>',restore);
      const form=dialog.querySelector('.v2-form');
      protectDialog(dialog,protectInput(form));
      form.onsubmit=submit=>{
        submit.preventDefault();
        const data=records(), existing=data[id], note=form.elements.note.value.trim();
        const saved=Boolean(existing&&(existing.saved??numbers.length===1));
        const highlight=Boolean(existing&&(existing.highlight??numbers.length===1));
        if(note||saved||highlight)data[id]={ref,text:nodeText(numbers[0]),note,saved,highlight,...(numbers.length>1?{verses:numbers}:{})};
        else delete data[id];
        if(store(data)){dialog.close();notice(note?'Note saved.':'Note removed.');}
      };
      return;
    }
    const data=records();
    const field=action==='save'?'saved':'highlight';
    const next=!numbers.every(n=>{const record=data[key+':'+n];return record&&(record[field]??true);});
    for(const index of numbers){
      const id=key+':'+index,previous=data[id];
      const entry={ref:reference([index]),text:nodeText(index),note:previous?.note||'',saved:Boolean(previous&&(previous.saved??true)),highlight:Boolean(previous&&(previous.highlight??true))};
      entry[field]=next;
      if(entry.note||entry.saved||entry.highlight)data[id]=entry;
      else delete data[id];
    }
    if(store(data)){render();notice(action==='save'?(next?'Verses marked.':'Verses unmarked.'):(next?'Verses highlighted.':'Highlights removed.'));}
  }
  toolbar.onclick=event=>runAction(event.target.closest('[data-verse-action]'));

  nodes.forEach((node,i)=>{
    const index=i+1;
    node.tabIndex=0;
    node.setAttribute('role','button');
    function activate(event){
      if(choosingEnd||event.shiftKey&&anchor!==null)extendSelection(index);
      else toggleVerse(index);
    }
    node.onmousedown=event=>{if(!node.closest('.bible-fullscreen')&&event.button===0&&event.shiftKey&&anchor!==null)event.preventDefault();};
    node.onclick=event=>{
      if(event.shiftKey&&anchor!==null||!window.getSelection()?.toString())activate(event);
    };
    node.onkeydown=event=>{
      if(event.defaultPrevented||event.key!=='Enter'||node.closest('.bible-fullscreen'))return;
      event.preventDefault();
      activate(event);
    };
  });
  render();
  return {
    clear:clearSelection,
    cancelSelection,
    keyboardRange,
    numbers(focused){
      const index=nodes.indexOf(focused)+1;
      return index&&!selected.has(index)?[index]:selectedNumbers();
    },
    focusedNumber:node=>nodes.indexOf(node)+1,
    focusNumber(number){
      const node=nodes[number-1]??nodes.slice(number).find(Boolean)??nodes.findLast(Boolean);
      node?.focus({preventScroll:true});
      node?.scrollIntoView({block:'nearest'});
    },
    keyboardAction(action,focused){
      const index=nodes.indexOf(focused)+1;
      const button=toolbar.querySelector('[data-verse-action="'+action+'"]');
      if(!button)return false;
      // These direct commands can use a focused verse without changing the
      // user's explicit selection or revealing the selected-verse toolbar.
      if(index&&!selected.has(index)&&['pronunciation','highlight','note'].includes(action)){
        void runAction(button,focused,[index]);
        return true;
      }
      if(index&&!selected.has(index)){clearSelection();toggleVerse(index);}
      if(!selected.size)return false;
      void runAction(button,index?focused:nodes[(anchor??selectedNumbers()[0])-1]);
      return true;
    },
    owns:node=>nodes.includes(node),
    hasSelection:()=>selected.size>0,
    select(numbers){
      for(const number of numbers){
        if(!nodes[number-1])continue;
        selected.add(number);
        anchor=number;
      }
      rangeBase=null;
      choosingEnd=false;
      render();
    }
  };
}
