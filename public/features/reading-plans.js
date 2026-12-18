import {parseGetRootedReading} from '../bible-references.js';
import {showDialog,esc,icon,iconButton} from '../ui.js';
import {chapterWordCounts} from '../assets/rcv/word-counts.js';
import {protectDialog,protectInput} from './forms.js';

const dayMs=86400000;
export const readingPlanWeekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function dateNumber(value){
  const date=Date.parse(value+'T00:00:00Z');
  if(!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(date)||new Date(date).toISOString().slice(0,10)!==value){
    throw new Error('Enter a valid date.');
  }
  return date;
}

function sectionChapters(sections,books){
  const chapters=[];
  const added=new Set();
  for(const {fromBook,fromChapter,toBook,toChapter} of sections){
    if(!books[fromBook]||!books[toBook]||fromBook>toBook||
      !Number.isInteger(fromChapter)||!Number.isInteger(toChapter)||
      fromChapter<1||fromChapter>books[fromBook][1]||toChapter<1||toChapter>books[toBook][1]||
      (fromBook===toBook&&fromChapter>toChapter)){
      throw new Error('Each section must end at or after its first chapter.');
    }
    for(let book=fromBook;book<=toBook;book++){
      const first=book===fromBook?fromChapter:1;
      const last=book===toBook?toChapter:books[book][1];
      for(let chapter=first;chapter<=last;chapter++){
        const key=book+':'+chapter;
        if(added.has(key))continue;
        added.add(key);
        chapters.push({book,chapter});
      }
    }
  }
  return chapters;
}

function chapterLabel(chapters,books){
  const ranges=[];
  for(const {book,chapter} of chapters){
    const previous=ranges.at(-1);
    if(previous?.book===book&&previous.last+1===chapter)previous.last=chapter;
    else ranges.push({book,first:chapter,last:chapter});
  }
  return ranges.map(({book,first,last})=>books[book][0]+' '+first+(last===first?'':'–'+last)).join('; ');
}

function balanceChapters(chapters,days,wordCounts){
  if(days===1)return [chapters];
  const size=chapters.length;
  if(days===size)return chapters.map(chapter=>[chapter]);
  const prefix=new Float64Array(size+1);
  chapters.forEach(({book,chapter},index)=>{
    prefix[index+1]=prefix[index]+wordCounts[book][chapter-1];
  });

  // The total and number of days are fixed, so minimizing the sum of
  // squared daily word counts also minimizes variance around the daily average.
  let previous=new Float64Array(size+1).fill(Infinity);
  previous[0]=0;
  const cuts=[];
  for(let day=1;day<=days;day++){
    const costs=new Float64Array(size+1).fill(Infinity);
    const split=new Int32Array(size+1);
    const lastEnd=size-days+day;
    function solve(firstEnd,lastEnd,firstCut,lastCut){
      if(firstEnd>lastEnd)return;
      const end=Math.floor((firstEnd+lastEnd)/2);
      let bestCut=firstCut;
      const limit=Math.min(lastCut,end-1);
      for(let start=firstCut;start<=limit;start++){
        const words=prefix[end]-prefix[start];
        const cost=previous[start]+words*words;
        if(cost<costs[end]){
          costs[end]=cost;
          bestCut=start;
        }
      }
      split[end]=bestCut;
      // Squared costs over cumulative word counts have monotone optimal cuts.
      // Each half therefore only needs to search its side of the middle cut.
      solve(firstEnd,end-1,firstCut,bestCut);
      solve(end+1,lastEnd,bestCut,lastCut);
    }
    solve(day===days?size:day,lastEnd,day-1,day===1?0:lastEnd-1);
    cuts.push(split);
    previous=costs;
  }
  const groups=Array(days);
  let end=size;
  for(let day=days-1;day>=0;day--){
    const start=cuts[day][end];
    groups[day]=chapters.slice(start,end);
    end=start;
  }
  return groups;
}

export function buildReadingPlan(input,books,wordCounts=chapterWordCounts){
  const start=dateNumber(input.start);
  const weekday=new Date(start).getUTCDay();
  const offsets=Array.from({length:7},(_,i)=>i).filter(offset=>input.weekdays.includes((weekday+offset)%7));
  if(!offsets.length)throw new Error('Select at least one reading day.');
  function dateAt(index){
    const day=Math.floor(index/offsets.length)*7+offsets[index%offsets.length];
    const date=new Date(start+day*dayMs).toISOString();
    if(date.startsWith('+'))throw new Error('The schedule extends past the supported date range.');
    return date.slice(0,10);
  }
  if(input.mode==='lines'){
    const lines=input.lines.split(/\r\n|\n|\r/).map((text,i)=>({text:text.trim(),number:i+1})).filter(line=>line.text);
    if(!lines.length)throw new Error('Enter at least one daily reading.');
    return lines.map(({text,number},index)=>{
      if(!parseGetRootedReading(text,books,{strict:true}).length)throw new Error('Line '+number+' needs a valid chapter or chapter range.');
      return [dateAt(index),text];
    });
  }

  const chapters=sectionChapters(input.sections,books);
  if(!chapters.length)throw new Error('Select at least one Bible section.');
  if(input.pace==='date'){
    const span=(dateNumber(input.end)-start)/dayMs+1;
    if(span<1)throw new Error('The end date must be on or after the start date.');
    const available=Math.floor(span/7)*offsets.length+offsets.filter(offset=>offset<span%7).length;
    if(!available)throw new Error('There are no selected reading days between those dates.');
    const readings=Math.min(available,chapters.length);
    return balanceChapters(chapters,readings,wordCounts).map((group,i)=>{
      const dayIndex=readings===1?0:Math.round(i*(available-1)/(readings-1));
      return [dateAt(dayIndex),chapterLabel(group,books)];
    });
  }
  const count=Number(input.chaptersPerDay);
  if(!Number.isInteger(count)||count<1)throw new Error('Enter a whole number of chapters per day.');
  return Array.from({length:Math.ceil(chapters.length/count)},(_,i)=>
    [dateAt(i),chapterLabel(chapters.slice(i*count,(i+1)*count),books)]);
}

export function openReadingPlanEditor(panel,books,today,opener,onSave){
  const dialog=document.createElement('dialog');
  dialog.className='verse-dialog bible-dialog reading-plan-editor';
  dialog.setAttribute('aria-labelledby','new-reading-plan-title');
  dialog.innerHTML=`
    <form class="stack" novalidate>
      <h2 id="new-reading-plan-title">New reading plan</h2>
      <div class="form-grid">
        <label class="field"><span>Plan name</span><input name="name" maxlength="80" required autofocus></label>
        <label class="field"><span>Start date</span><input type="date" name="start" value="${today}" required></label>
      </div>
      <fieldset class="plan-weekdays"><legend>Read on these days each week</legend>
        <div class="day-picker">
          ${readingPlanWeekdays.map((day,i)=>'<label title="'+day+'">'+
            '<input type="checkbox" name="weekday" value="'+i+'" aria-label="'+day+'" checked>'+
            '<span aria-hidden="true">'+day[0]+'</span></label>').join('')}
        </div>
      </fieldset>
      <label class="field"><span>Set readings</span><select name="mode">
        <option value="lines">Enter one daily reading per line</option><option value="sections">Select Bible sections</option>
      </select></label>
      <label class="field" data-plan-lines><span>Daily readings</span><textarea name="lines" rows="5" placeholder="John 1&#10;John 2–3&#10;John 4; Acts 1"></textarea>
        <small class="muted">Enter chapter references. Separate passages for the same day with a semicolon.</small></label>
      <div class="stack" data-plan-sections hidden>
        <div class="stack" data-section-list></div>
        <div><button class="button outline" type="button" data-add-section>${icon('plus')}Add section</button></div>
        <div class="form-grid">
          <label class="field"><span>Divide readings by</span><select name="pace"><option value="count">Chapters per day</option><option value="date">End date</option></select></label>
          <label class="field" data-plan-count><span>Chapters per day</span><input type="number" name="chaptersPerDay" min="1" step="1" value="1"></label>
          <label class="field" data-plan-end hidden><span>End date</span><input type="date" name="end"><small class="muted">Balances daily word counts while keeping chapters together.</small></label>
        </div>
      </div>
      <p role="alert" data-plan-error hidden></p>
      <div class="form-actions">${iconButton('x','Cancel',{attributes:'data-cancel-plan'})}<button class="button primary" type="submit">Save plan</button></div>
    </form>`;
  const form=dialog.querySelector('form');
  const sections=dialog.querySelector('[data-section-list]');
  const error=dialog.querySelector('[data-plan-error]');
  const {mode,pace,start,end}=form.elements;
  let dirty=false;
  const changes=protectInput(form,{changed:()=>dirty,preserveOnNavigation:true});
  const discard=()=>changes.discard('Discard the changes to this reading plan?');

  const bookOptions=books.map(([name],i)=>'<option value="'+i+'">'+esc(name)+'</option>').join('');
  function addSection(){
    const section=document.createElement('fieldset');
    section.className='plan-section';
    section.innerHTML=`<legend>Bible section</legend>
      <div class="plan-range"><label class="field"><span>Start book</span><select data-from-book>${bookOptions}</select></label>
      <label class="field"><span>Start chapter</span><select data-from-chapter></select></label>
      <label class="field"><span>End book</span><select data-to-book>${bookOptions}</select></label>
      <label class="field"><span>End chapter</span><select data-to-chapter></select></label></div>
      ${iconButton('trash','Remove section',{danger:true,attributes:'data-remove-section'})}`;
    const from=section.querySelector('[data-from-book]');
    const to=section.querySelector('[data-to-book]');
    function setChapters(side,picker,selectLast=false){
      const select=section.querySelector('[data-'+side+'-chapter]');
      const count=books[Number(picker.value)][1];
      select.innerHTML=Array.from({length:count},(_,i)=>'<option>'+(i+1)+'</option>').join('');
      if(selectLast)select.value=count;
    }
    from.onchange=()=>{
      setChapters('from',from);
      if(Number(to.value)<Number(from.value)){to.value=from.value;setChapters('to',to,true);}
    };
    to.onchange=()=>setChapters('to',to,true);
    setChapters('from',from);
    setChapters('to',to,true);
    section.querySelector('[data-remove-section]').onclick=()=>{
      markDirty();
      const next=section.nextElementSibling??section.previousElementSibling;
      section.remove();
      next?.querySelector('[data-from-book]').focus();
      if(!next)dialog.querySelector('[data-add-section]').focus();
    };
    sections.append(section);
    return section;
  }

  function syncOptions(){
    dialog.querySelector('[data-plan-lines]').hidden=mode.value!=='lines';
    dialog.querySelector('[data-plan-sections]').hidden=mode.value!=='sections';
    dialog.querySelector('[data-plan-count]').hidden=pace.value!=='count';
    dialog.querySelector('[data-plan-end]').hidden=pace.value!=='date';
    end.min=start.value;
  }
  function markDirty(){
    dirty=true;
  }
  function closeEditor(){
    dirty=false;
    dialog.close();
  }
  const lifetime=new AbortController();
  panel.addEventListener('panelbeforehide',event=>{
    if(dirty)event.detail.requireConfirmation(discard);
  },{signal:lifetime.signal});
  panel.addEventListener('panelhide',closeEditor,{signal:lifetime.signal});
  dialog.addEventListener('close',()=>{
    lifetime.abort();
    dialog.remove();
    if(!panel.hidden)opener.focus({preventScroll:true});
  },{once:true});
  protectDialog(dialog,{discard},{closeButton:dialog.querySelector('[data-cancel-plan]'),onDiscard:()=>{dirty=false;}});
  dialog.querySelector('[data-add-section]').onclick=()=>{
    markDirty();
    addSection().querySelector('[data-from-book]').focus();
  };
  form.addEventListener('input',markDirty);
  form.addEventListener('change',()=>{markDirty();syncOptions();});
  form.onsubmit=event=>{
    event.preventDefault();
    try{
      const data=new FormData(form);
      const name=data.get('name').trim();
      if(!name)throw new Error('Enter a plan name.');
      const selected=[...sections.children].map(section=>({
        fromBook:Number(section.querySelector('[data-from-book]').value),
        fromChapter:Number(section.querySelector('[data-from-chapter]').value),
        toBook:Number(section.querySelector('[data-to-book]').value),
        toChapter:Number(section.querySelector('[data-to-chapter]').value)
      }));
      const entries=buildReadingPlan({...Object.fromEntries(data),weekdays:data.getAll('weekday').map(Number),sections:selected},books);
      onSave({id:'custom:'+crypto.randomUUID(),name,entries});
      closeEditor();
    }catch(e){
      error.hidden=false;
      error.textContent=e.message;
    }
  };
  addSection();
  syncOptions();
  panel.append(dialog);
  showDialog(dialog);
}
