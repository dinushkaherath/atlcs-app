import {api} from '../api.js';
import {empty,esc,heading,linkButton,shareLinkButton,showDialog,confirmAction} from '../ui.js';
import {jsonRequest,protectDialog,protectInput} from './forms.js';
import {budgetAmount,budgetBulkFields,budgetCalculations,budgetQuantity,maxBudgetBulkLines,maxBudgetTeamSize} from '../finance-budget-calc.js';

const root='#finance/budget';
const endpoint='finance/budget';
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const date=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium'});
const amounts=cents=>money.format(cents/100);
const dollars=cents=>cents==null?'':(cents/100).toFixed(2);
const cents=value=>value==null||value===''?null:Math.round(Number(value)*100);
const countValue=value=>value==null||value===''?null:Number(value);
const fullTeamLine=row=>row.calculation==='team'||(row.calculation==='mixed'&&row.quantity==null);
function participantEstimate(line,teamSize){
  const teamCount=budgetQuantity(line,teamSize);
  const team=line.unit_cents!=null&&teamCount!=null?`${amounts(line.unit_cents)} × ${teamCount}`:'';
  const students=line.student_unit_cents!=null&&line.student_count!=null
    ?`${amounts(line.student_unit_cents)} × ${line.student_count} ${line.student_count===1?'student':'students'}`:'';
  if(line.calculation==='students')return students;
  if(line.calculation==='mixed')return `${team} ${fullTeamLine(line)?'team members (full team)':'team members'} + ${students}`;
  const label=line.calculation==='team'?' · Full team':line.calculation==='custom'?' · Custom count':'';
  return team?team+label:'';
}
const sum=rows=>rows.reduce((total,row)=>total+row.amount_cents,0);
const unique=list=>[...new Set(list)];
const option=(value,label,selected)=>`<option value="${esc(value)}"${String(value)===String(selected)?' selected':''}>${esc(label)}</option>`;
const options=(values,selected)=>values.map(value=>option(value,value,selected)).join('');
const external=(url,label)=>`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
const projectPath='#team/coord/project/';
const eventPath='#events/';
const accountNames={
  7109:'Food',7111:'Technology and software',7112:'Locally run events',7114:'Vehicles and transportation',
  7116:'Other expenses',7120:'Extra-local event registration'
};

function summary(rows){
  const expenses=rows.filter(row=>row.kind==='expense');
  const offsets=rows.filter(row=>row.kind==='offset');
  const campus=expenses.filter(row=>row.area==='Campus work');
  const campusOffsets=offsets.filter(row=>row.area==='Campus work');
  const quarters=[1,2,3,4,null].map(quarter=>[quarter?'Q'+quarter:'Unassigned',sum(campus.filter(row=>row.quarter===quarter))]);
  const byCode=unique(campus.map(row=>row.account_code)).sort().map(code=>
    [[code,accountNames[code]].filter(Boolean).join(' · ')||'Unassigned',sum(campus.filter(row=>row.account_code===code))]);
  const byArea=unique(expenses.map(row=>row.area)).map(area=>[area,sum(expenses.filter(row=>row.area===area))]);
  const breakdown=(title,values)=>`<details><summary>${title}</summary><dl class="finance-budget-breakdown">
    ${values.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${amounts(value)}</dd></div>`).join('')}</dl></details>`;
  return `<section class="panel stack" aria-label="Annual budget totals">
    <dl class="finance-budget-totals">${[
      ['Campus expenses',sum(campus)],['Campus revenue offsets',sum(campusOffsets)],['Net campus funding',sum(campus)-sum(campusOffsets)],['All expenses',sum(expenses)]
    ].map(([label,value])=>`<div><dt>${label}</dt><dd>${amounts(value)}</dd></div>`).join('')}</dl>
    ${breakdown('Expenses by work area',byArea)}
    ${breakdown('Campus expenses by quarter',quarters)}
    ${breakdown('Campus expenses by account',byCode)}
  </section>`;
}

export async function renderFinanceBudget(view,part){
  const controller=new AbortController(),{signal}=controller;
  view.addEventListener('panelhide',()=>controller.abort(),{once:true});
  const active=()=>view.isConnected&&!view.hidden&&!signal.aborted;
  const [,segment,key]=part.split('/');
  const target=segment==='project'||segment==='event'?key:null;
  const lineId=target?null:segment;
  const query=path=>api(path,{signal});
  const write=(path,method,body)=>api(path,{...jsonRequest(method,body),signal});
  view.innerHTML=heading('Annual budget')+'<p role="status">Loading budget…</p>';
  let data,editor;
  const find=id=>data.rows.find(row=>row.id===id);
  const updateTeamSize=settings=>{
    data.settings=settings;
    data.rows=data.rows.map(row=>({...row,amount_cents:budgetAmount(row,settings.team_size)}));
  };
  const update=({budget_settings:settings,...row})=>{
    if(settings&&settings.revision>=data.settings.revision)updateTeamSize(settings);
    row.amount_cents=budgetAmount(row,data.settings.team_size);
    const index=data.rows.findIndex(old=>old.id===row.id);
    if(index===-1)data.rows.push(row);
    else data.rows[index]=row;
  };
  const notify=message=>{if(active())view.querySelector('[data-budget-status]').textContent=message;};
  try{data=await query(endpoint);}catch(error){
    if(active())view.innerHTML=heading('Annual budget')+empty(error.message,linkButton('Admin Panel','#admin','outline'));
    return;
  }
  if(!active())return;
  const projects=new Map((data.projects??[]).map(project=>[project.id,project]));
  const events=new Map(data.events.map(event=>[event.id,event]));
  const recordLinks=(ids,records,path)=>ids.map(id=>{
    const row=records.get(id);
    return row?`<a href="${path+esc(id)}">${esc(row.title)}</a>`:'<span class="muted">Unavailable link</span>';
  }).join(' · ');
  const targetRecord=(segment==='project'?projects:events).get(target);
  if(target&&!targetRecord){
    view.innerHTML=heading('Annual budget')+empty('The linked planning record is unavailable.',linkButton('All budget lines',root,'outline'));
    return;
  }
  const importedSheet=data.rows.find(row=>row.source_url)?.source_url?.replace(/&range=[^&]+$/, '');
  const params={area:'',quarter:'',search:'',archive:false};
  const selected=new Set(),collapsed=new Set();
  let selecting=false;
  const visibleLines=()=>params.archive?[]:[...view.querySelectorAll('[data-budget-category][open] [data-budget-edit]')]
    .map(button=>button.dataset.budgetEdit);
  function refreshSelection(){
    const tools=view.querySelector('[data-budget-selection]');
    tools.hidden=!selecting||params.archive;
    view.querySelector('[data-budget-select]').hidden=params.archive;
    view.querySelector('[data-budget-select]').setAttribute('aria-pressed',String(selecting));
    tools.querySelector('[data-selected-count]').textContent=`${selected.size} selected`;
    tools.querySelector('[data-budget-bulk]').disabled=!selected.size;
    const selectVisible=tools.querySelector('[data-budget-select-visible]');
    const visible=visibleLines();
    const all=visible.length>0&&visible.every(id=>selected.has(id));
    selectVisible.textContent=all?'Deselect visible':'Select visible';
    selectVisible.disabled=!visible.length||(!all&&selected.size===maxBudgetBulkLines);
    for(const input of view.querySelectorAll('[data-budget-include]')){
      input.checked=selected.has(input.dataset.budgetInclude);
      input.disabled=!input.checked&&selected.size===maxBudgetBulkLines;
    }
  }
  function lineMarkup(row){
    const label=[row.area,row.account_code,row.period,row.quarter?'Q'+row.quarter:''].filter(Boolean).join(' · ');
    const links=[recordLinks(row.project_ids,projects,projectPath),recordLinks(row.event_ids,events,eventPath)].filter(Boolean).join(' · ');
    const estimate=participantEstimate(row,data.settings.team_size);
    const action=row.archived_at?'Restore':'Edit';
    return `<article class="finance-budget-line">
      <div><h3>${selecting&&!row.archived_at?`<input type="checkbox" data-budget-include="${esc(row.id)}"
        aria-label="Select ${esc([row.title,row.period].filter(Boolean).join(' · '))}"> `:''}<a href="${root}/${esc(row.id)}">${esc(row.title)}</a></h3>
        <p class="muted">${esc(label)}${row.kind==='offset'?' · Revenue offset':''}</p>
        ${estimate?`<p class="muted">${estimate}</p>`:''}
        ${links?`<p>${links}</p>`:''}
        ${row.notes?`<p class="finance-budget-notes">${esc(row.notes)}</p>`:''}
        ${row.source_url?external(row.source_url,'Source row'):''}
      </div>
      <div class="finance-budget-line-actions"><strong>${amounts(row.amount_cents)}</strong>
        <button type="button" class="button outline" data-budget-edit="${esc(row.id)}" aria-label="${esc(action+' '+row.title)}">${action}</button>
        ${shareLinkButton(root+'/'+row.id,'Budget line: '+row.title)}
      </div>
    </article>`;
  }
  function renderRows(){
    const list=view.querySelector('[data-budget-list]');
    const rows=data.rows.filter(row=>Boolean(row.archived_at)===params.archive&&
      (!target||row[segment+'_ids'].includes(target))&&(!params.area||params.area===row.area)&&
      (!params.quarter||params.quarter===String(row.quarter??'none'))&&
      [row.title,row.category,row.period,row.account_code,row.notes].join(' ').toLowerCase().includes(params.search.toLowerCase()));
    const categories=new Map();
    for(const row of rows){
      if(!categories.has(row.category))categories.set(row.category,[]);
      categories.get(row.category).push(row);
    }
    const totals=[['Expenses',sum(rows.filter(row=>row.kind==='expense'))],['Revenue offsets',sum(rows.filter(row=>row.kind==='offset'))]];
    view.querySelector('[data-budget-count]').textContent=`${rows.length} lines · ${totals.map(([label,value])=>label+' '+amounts(value)).join(' · ')}`;
    list.innerHTML=Array.from(categories,([category,lines])=>{
      const expenses=lines.filter(row=>row.kind==='expense');
      const offsets=lines.filter(row=>row.kind==='offset');
      const total=expenses.length&&offsets.length
        ? `Expenses ${amounts(sum(expenses))} · Revenue offsets ${amounts(sum(offsets))}`
        : amounts(sum(lines));
      return `<details class="panel finance-budget-category" data-budget-category="${esc(category)}"${collapsed.has(category)?'':' open'}>
        <summary><span class="finance-budget-category-heading">
          <span class="finance-budget-category-title">${esc(category)}</span><span class="finance-budget-category-total">${total}</span>
        </span></summary>
        <div class="finance-budget-category-lines">${lines.map(lineMarkup).join('')}</div>
      </details>`;
    }).join('')||empty('No budget lines match.');
    refreshSelection();
  }
  function render(){
    if(!active())return;
    const activeRows=data.rows.filter(row=>!row.archived_at);
    const areas=unique(data.rows.map(row=>row.area)).sort();
    if(!areas.includes(params.area))params.area='';
    view.innerHTML=heading(targetRecord?.title??'Annual budget')+`<div class="stack finance-budget">
      <div class="form-actions">
        ${target?linkButton('All budget lines',root,'outline'):linkButton('Payment tools','#finance','outline')}
        <button type="button" class="button primary" data-budget-add>Add budget line</button>
        <button type="button" class="button outline" data-budget-import>Import budget</button>
        <button type="button" class="button outline" data-budget-team>Team size · ${data.settings.team_size} · ${data.settings.use_roster?'Roster':'Manual'}</button>
      </div>
      <p class="muted">Planned expenses and revenue offsets in USD. ${importedSheet?external(importedSheet,'Open the source budget'):''}</p>
      ${activeRows.length&&!target?summary(activeRows):''}
      <div class="panel stack">
        <div class="form-grid">
          <label class="field">Search budget<input type="search" data-budget-search value="${esc(params.search)}"></label>
          <label class="field">Work area<select data-budget-area>${option('','All work areas',params.area)}${options(areas,params.area)}</select></label>
          <label class="field">Quarter<select data-budget-quarter>${option('','All quarters',params.quarter)}
            ${[1,2,3,4].map(q=>option(q,'Q'+q,params.quarter)).join('')}${option('none','Unassigned',params.quarter)}</select></label>
          <label class="field">Show<select data-budget-archive>${option(false,'Active lines',params.archive)}${option(true,'Archived lines',params.archive)}</select></label>
        </div>
        <p class="muted" data-budget-count></p>
        <div class="form-actions">
          <button type="button" class="button outline" data-budget-select>Select lines</button>
          <div class="form-actions" data-budget-selection hidden>
            <span role="status" data-selected-count></span>
            <button type="button" class="button outline" data-budget-select-visible>Select visible</button>
            <button type="button" class="button primary" data-budget-bulk>Bulk edit</button>
          </div>
        </div>
        <p role="status" data-budget-status></p>
      </div>
      <div class="stack" data-budget-list></div>
    </div>`;
    view.querySelector('[data-budget-add]').onclick=()=>editLine({
      ...(segment==='project'&&target?{project_ids:[target]}:{}),...(segment==='event'&&target?{event_ids:[target]}:{})
    });
    view.querySelector('[data-budget-import]').onclick=importBudget;
    view.querySelector('[data-budget-team]').onclick=editTeamSize;
    const selectButton=view.querySelector('[data-budget-select]');
    selectButton.textContent=selecting?'Cancel selection':'Select lines';
    selectButton.onclick=()=>{
      selecting=!selecting;
      selectButton.textContent=selecting?'Cancel selection':'Select lines';
      if(!selecting)selected.clear();
      renderRows();
    };
    view.querySelector('[data-budget-select-visible]').onclick=()=>{
      const visible=visibleLines();
      if(visible.every(id=>selected.has(id)))visible.forEach(id=>selected.delete(id));
      else for(const id of visible){
        if(selected.size===maxBudgetBulkLines)break;
        selected.add(id);
      }
      refreshSelection();
    };
    view.querySelector('[data-budget-bulk]').onclick=editSelected;
    const list=view.querySelector('[data-budget-list]');
    list.addEventListener('toggle',event=>{
      const category=event.target;
      if(!category.matches('[data-budget-category]')||!list.contains(category))return;
      const name=category.dataset.budgetCategory;
      if(collapsed.has(name)===!category.open)return;
      if(category.open)collapsed.delete(name);
      else collapsed.add(name);
      refreshSelection();
    },true);
    list.onchange=event=>{
      const id=event.target.dataset.budgetInclude;
      if(!id)return;
      if(event.target.checked)selected.add(id);
      else selected.delete(id);
      refreshSelection();
    };
    list.onclick=event=>{
      const button=event.target.closest('[data-budget-edit]');
      if(!button)return;
      const row=find(button.dataset.budgetEdit);
      if(row?.archived_at)void setArchive(row,false);
      else if(row)editLine(row);
    };
    for(const field of ['search','area','quarter','archive']){
      const node=view.querySelector('[data-budget-'+field+']');
      node.addEventListener(field==='search'?'input':'change',()=>{
        params[field]=field==='archive'?node.value==='true':node.value;
        renderRows();
      });
    }
    renderRows();
  }

  function dialog(title,markup){
    const element=document.createElement('dialog');
    element.className='app-dialog finance-budget-dialog';
    element.innerHTML=`<div class="stack"><h2>${esc(title)}</h2>${markup}</div>`;
    element.setAttribute('aria-label',title);
    view.append(element);
    editor=element;
    element.addEventListener('close',()=>{if(editor===element)editor=null;element.remove();},{once:true});
    return element;
  }

  async function setArchive(row,archived,modal,status){
    if(!await confirmAction(archived?`Archive “${row.title}”?`:`Restore “${row.title}”?`,{
      label:archived?'Archive line':'Restore line',danger:archived
    })||!active())return;
    try{
      update(await write(endpoint+'/'+row.id,'PUT',{revision:row.revision,archived}));
      if(!active())return;
      modal?.close();
      if(archived)selected.delete(row.id);
      render();
      notify(archived?'Budget line archived.':'Budget line restored.');
    }catch(error){
      if(error.current)update(error.current);
      if(status)status.textContent=error.message;
      else{render();notify(error.message);}
    }
  }

  function editSelected(){
    const rows=data.rows.filter(row=>selected.has(row.id)&&!row.archived_at);
    if(!rows.length)return;
    const inputFor=(key,label,kind,limit)=>{
      const attrs=`name="${key}" aria-label="${esc(label)}" disabled`;
      if(kind==='kind')return `<select ${attrs}>${option('expense','Expense')}${option('offset','Revenue offset')}</select>`;
      if(kind==='quarter')return `<select ${attrs}>${option('','Unassigned')}${[1,2,3,4].map(q=>option(q,'Q'+q)).join('')}</select>`;
      if(kind==='calculation')return `<select ${attrs}>${budgetCalculations.map(([mode,label])=>option(mode,label)).join('')}</select>`;
      if(kind==='notes')return `<textarea ${attrs} rows="2" maxlength="2000"></textarea>`;
      if(kind==='text')return `<input ${attrs} maxlength="${limit}"${['area','category'].includes(key)?' required':''}>`;
      return `<input ${attrs} type="number" min="0" max="${kind==='money'?10000000:1000000}"
        step="${kind==='money'?'0.01':'1'}"${['amount_cents','student_count','student_unit_cents'].includes(key)?' required':''}>`;
    };
    const modal=dialog('Bulk edit budget lines',`<form class="stack">
      <p>Choose the fields to update on ${rows.length} selected ${rows.length===1?'line':'lines'}.</p>
      <details><summary>Review selected lines</summary><ul>${rows.map(row=>`<li>${esc([row.title,row.period].filter(Boolean).join(' · '))}</li>`).join('')}</ul></details>
      <div class="form-grid">${budgetBulkFields.map(([key,label,kind,limit])=>`<div class="finance-budget-bulk-field">
        <label><input type="checkbox" data-bulk-field="${key}"> ${label}</label>
        <div class="field" hidden>${inputFor(key,label,kind,limit)}</div>
      </div>`).join('')}</div>
      <p role="status" data-bulk-status></p>
      <div class="form-actions finance-budget-save-actions">
        <button class="button primary" type="submit" disabled>Apply changes</button>
        <button class="button outline" type="button" data-close>Cancel</button>
      </div>
    </form>`);
    const form=modal.querySelector('form'),submit=form.querySelector('[type=submit]'),status=form.querySelector('[data-bulk-status]');
    let saving=false,stale=false;
    const flags=[...form.querySelectorAll('[data-bulk-field]')];
    const guard=protectInput(form);
    protectDialog(modal,guard,{closeButton:form.querySelector('[data-close]'),isSubmitting:()=>saving});
    for(const flag of flags)flag.onchange=()=>{
      const field=form.elements[flag.dataset.bulkField];
      field.closest('.field').hidden=field.disabled=!flag.checked;
      submit.disabled=saving||stale||!flags.some(box=>box.checked);
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      saving=submit.disabled=true;
      status.textContent='Saving changes…';
      const changes=Object.fromEntries(budgetBulkFields.filter(([key])=>!form.elements[key].disabled).map(([key,,kind])=>{
        const value=form.elements[key].value;
        return [key,kind==='money'?cents(value):kind==='quarter'||kind==='count'?countValue(value):value];
      }));
      try{
        const result=await write(endpoint+'/bulk','PUT',{lines:rows.map(({id,revision})=>({id,revision})),changes});
        if(!active())return;
        updateTeamSize(result.settings);
        for(const row of result.rows)update(row);
        selected.clear();selecting=false;
        guard.saved();modal.close();render();
        notify(`Updated ${result.rows.length} budget ${result.rows.length===1?'line':'lines'}.`);
      }catch(error){
        status.textContent=error.message;
        if(error.status===409){
          status.textContent+=' Close and reopen the bulk editor after reviewing the current lines.';
          stale=true;
          modal.addEventListener('close',async()=>{
            try{
              const fresh=await query(endpoint);
              if(!active())return;
              data.rows=fresh.rows;data.settings=fresh.settings;
              for(const id of selected)if(!find(id)||find(id).archived_at)selected.delete(id);
              render();notify(error.message);
            }catch(refreshError){notify(refreshError.message);}
          },{once:true});
        }
      }finally{saving=false;submit.disabled=stale||!flags.some(box=>box.checked);}
    };
    showDialog(modal);
  }

  function editTeamSize(){
    const original=data.settings;
    let revision=original.revision;
    const lines=data.rows.filter(row=>!row.archived_at&&fullTeamLine(row)).length;
    const modal=dialog('Budget team size',`<form class="stack">
      <label class="field">Team size source<select name="source">
        ${option('roster','Sync with staff roster',original.use_roster?'roster':'manual')}
        ${option('manual','Enter manually',original.use_roster?'roster':'manual')}
      </select></label>
      <p data-roster-size>Staff roster · ${original.roster_size}</p>
      <label class="field">Team size<input type="number" name="size" min="1" max="${maxBudgetTeamSize}" step="1" value="${Math.min(maxBudgetTeamSize,Math.max(1,original.team_size))}" required></label>
      <p class="muted">Used by lines that include the full team. ${lines} active ${lines===1?'line uses':'lines use'} this size.</p>
      <p role="status" data-team-status></p>
      <div class="form-actions"><button class="button primary" type="submit">Save team size</button>
        <button type="button" class="button outline" data-close>Cancel</button></div>
    </form>`);
    const form=modal.querySelector('form'),save=form.querySelector('[type=submit]'),status=form.querySelector('[data-team-status]');
    const {source,size}=form.elements;
    const roster=form.querySelector('[data-roster-size]');
    const updateSource=()=>{
      size.closest('label').hidden=size.disabled=source.value==='roster';
    };
    source.addEventListener('change',updateSource);
    updateSource();
    const guard=protectInput(form);
    protectDialog(modal,guard,{closeButton:form.querySelector('[data-close]')});
    modal.addEventListener('close',()=>{
      if(revision!==original.revision&&active())render();
    },{once:true});
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(save.disabled)return;
      save.disabled=true;
      try{
        const use_roster=source.value==='roster';
        updateTeamSize(await write(endpoint+'/settings','PUT',{
          use_roster,team_size:use_roster?null:Number(size.value),revision
        }));
        if(!active())return;
        revision=original.revision;
        guard.saved();modal.close();render();
        notify('Team size saved. Lines using the full team recalculated.');
      }catch(error){
        if(error.current){
          updateTeamSize(error.current);
          revision=error.current.revision;
          roster.textContent='Staff roster · '+error.current.roster_size;
        }
        status.textContent=error.current?`${error.message} Current team size is ${error.current.team_size}.`:error.message;
      }finally{save.disabled=false;}
    });
    showDialog(modal);
  }

  function editLine(row={}){
    if(editor?.open)return;
    const costField=(key,label,value,step,required=false)=>`<label class="field">${label}
      <input type="number" min="0" max="${step==='1'?1000000:10000000}" step="${step}" name="${key}" value="${esc(value)}"${required?' required':''}></label>`;
    const linkField=(key,label,choices)=>`<fieldset class="stack finance-budget-links" data-links="${key}"><legend>${label}</legend>
      <label class="field">Add ${key==='project_ids'?'planning project':'published event'}<select>
        <option value="">Choose…</option>${Array.from(choices.values(),record=>option(record.id,
          [record.title,record.context,record.start_date,record.starts?date.format(record.starts):''].filter(Boolean).join(' · '))).join('')}
      </select></label><div data-selected-links></div></fieldset>`;
    const modal=dialog(row.id?'Edit budget line':'Add budget line',`<form class="stack">
      <label class="field">Title<input name="title" maxlength="180" value="${esc(row.title??'')}" required></label>
      <div class="form-grid">
        <label class="field">Type<select name="kind">${option('expense','Expense',row.kind)}${option('offset','Revenue offset',row.kind)}</select></label>
        <label class="field">Work area<input name="area" maxlength="80" list="budget-areas" value="${esc(row.area??'Campus work')}" required></label>
        <label class="field">Category<input name="category" maxlength="120" list="budget-categories" value="${esc(row.category??'')}" required></label>
        <label class="field">Account code<input name="account_code" maxlength="16" pattern="[A-Za-z0-9\\-]+" value="${esc(row.account_code??'')}"></label>
        <label class="field">Season<input name="period" maxlength="60" value="${esc(row.period??'')}"></label>
        <label class="field">Quarter<select name="quarter">${option('','Unassigned')}${[1,2,3,4].map(q=>option(q,'Q'+q,row.quarter)).join('')}</select></label>
        <label class="field">Calculation<select name="calculation">
          ${budgetCalculations.map(([mode,label])=>option(mode,label,row.calculation??'fixed')).join('')}
        </select></label>
        ${costField('unit_cents','Unit cost (USD)',dollars(row.unit_cents),'0.01')}
        ${costField('quantity','Quantity',row.calculation==='mixed'?'':row.quantity??'','1')}
        ${costField('mixed_team_count','Team participants (blank for full team)',row.calculation==='mixed'?row.quantity??'':'','1')}
        ${costField('student_count','Student participants',row.student_count??'','1')}
        ${costField('student_unit_cents','Cost per student (USD)',dollars(row.student_unit_cents),'0.01')}
        ${costField('amount_cents','Planned amount (USD)',dollars(row.amount_cents),'0.01',true)}
      </div>
      <p class="muted" data-calculation-description aria-live="polite"></p>
      <button type="button" class="button outline" data-use-estimate>Use unit cost × quantity</button>
      <datalist id="budget-areas">${options(unique(data.rows.map(r=>r.area)).sort())}</datalist>
      <datalist id="budget-categories">${options(unique(data.rows.map(r=>r.category)).sort())}</datalist>
      <label class="field">Notes<textarea name="notes" rows="3" maxlength="2000">${esc(row.notes??'')}</textarea></label>
      ${data.projects?linkField('project_ids','Planning projects',projects):''}
      ${linkField('event_ids','Published events',events)}
      ${row.source_url?external(row.source_url,'Open source row'):''}
      <p role="status" data-editor-status></p>
      <div class="finance-budget-editor-actions">
        ${row.id?'<button type="button" class="button danger" data-archive-line>Archive line</button>':''}
        <div class="form-actions finance-budget-save-actions">
          <button type="submit" class="button primary">Save line</button>
          <button type="button" class="button outline" data-close>Cancel</button>
        </div>
      </div>
    </form>`);
    const form=modal.querySelector('form'),save=form.querySelector('[type=submit]'),status=form.querySelector('[data-editor-status]');
    const linked={event_ids:[...(row.event_ids??[])]};
    if(data.projects)linked.project_ids=[...(row.project_ids??[])];
    for(const [key,ids] of Object.entries(linked)){
      const field=form.querySelector('[data-links='+key+']'),select=field.querySelector('select'),list=field.querySelector('[data-selected-links]');
      const choices=key==='project_ids'?projects:events;
      const refresh=()=>{
        list.innerHTML=ids.map(id=>`<button type="button" class="button outline" data-remove-link="${esc(id)}">Remove ${esc(choices.get(id)?.title??'unavailable link')}</button>`).join(' ');
        for(const item of select.options)item.disabled=ids.includes(item.value);
        select.disabled=ids.length>=12;
      };
      select.onchange=()=>{
        if(select.value&&!ids.includes(select.value))ids.push(select.value);
        select.value='';refresh();
      };
      list.onclick=event=>{
        const value=event.target.closest('[data-remove-link]')?.dataset.removeLink;
        if(value){ids.splice(ids.indexOf(value),1);refresh();select.focus();}
      };
      refresh();
    }
    const {
      calculation,unit_cents:unit,quantity,mixed_team_count:mixedCount,student_count:studentCount,
      student_unit_cents:studentCost,amount_cents:amount
    }=form.elements;
    const preview=form.querySelector('[data-calculation-description]');
    const estimate=form.querySelector('[data-use-estimate]');
    const showField=(field,visible,required=false)=>{
      field.closest('label').hidden=field.disabled=!visible;
      field.required=required;
    };
    const readEstimate=()=>({
      calculation:calculation.value,unit_cents:cents(unit.value),
      quantity:countValue(calculation.value==='mixed'?mixedCount.value:quantity.value),
      student_count:countValue(studentCount.value),student_unit_cents:cents(studentCost.value)
    });
    const updatePreview=()=>{
      const mode=calculation.value, fixed=mode==='fixed', mixed=mode==='mixed', studentOnly=mode==='students';
      showField(amount,fixed,fixed);
      showField(quantity,fixed||mode==='custom',mode==='custom');
      showField(unit,!studentOnly,!fixed&&!studentOnly);
      showField(mixedCount,mixed);
      showField(studentCount,studentOnly||mixed,studentOnly||mixed);
      showField(studentCost,studentOnly||mixed,studentOnly||mixed);
      quantity.closest('label').firstChild.textContent=mode==='custom'?'Participant count':'Quantity';
      unit.closest('label').firstChild.textContent=mixed?'Cost per team member (USD)':'Unit cost (USD)';
      estimate.hidden=!fixed;
      preview.hidden=fixed;
      if(fixed)return;
      const teamSize=data.settings.team_size,line=readEstimate(),total=budgetAmount(line,teamSize);
      const valid=[unit,quantity,mixedCount,studentCount,studentCost].every(field=>field.disabled||field.validity.valid);
      const count=budgetQuantity(line,teamSize);
      const formula=mixed||studentOnly?participantEstimate(line,teamSize):
        `${amounts(line.unit_cents)} × ${count} ${count===1?'person':'people'}`;
      preview.textContent=total!==null&&valid?`${formula} = ${amounts(total)}`:
        mode==='team'?`Using the full team of ${teamSize}. Enter a unit cost.`:
        mixed?`Enter team and student costs and the student count. Leave team participants blank to use all ${teamSize}.`:
        'Enter a unit cost and participant count.';
    };
    calculation.addEventListener('change',()=>{
      if(calculation.value==='students'&&row.calculation==='fixed'){
        if(studentCount.value==='')studentCount.value=quantity.value;
        if(studentCost.value==='')studentCost.value=unit.value;
      }
      updatePreview();
    });
    for(const field of [unit,quantity,mixedCount,studentCount,studentCost])field.addEventListener('input',updatePreview);
    updatePreview();
    const guard=protectInput(form,{extra:()=>linked});
    protectDialog(modal,guard,{closeButton:form.querySelector('[data-close]')});
    estimate.onclick=()=>{
      if(!unit.value||!quantity.value){status.textContent='Enter a unit cost and quantity.';return;}
      if(unit.reportValidity()&&quantity.reportValidity()){
        amount.value=dollars(cents(unit.value)*Number(quantity.value));amount.reportValidity();
      }
    };
    if(row.id)form.querySelector('[data-archive-line]').onclick=async()=>{
      if(!save.disabled&&await guard.discard()){
        save.disabled=true;
        try{await setArchive(row,true,modal,status);}finally{save.disabled=false;}
      }
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      if(save.disabled)return;
      save.disabled=true;
      status.textContent='Saving…';
      const draft=Object.fromEntries(new FormData(form));
      try{
        const saved=await write(endpoint+(row.id?'/'+row.id:''),row.id?'PUT':'POST',{
          ...draft,...readEstimate(),...linked,quarter:draft.quarter?Number(draft.quarter):null,
          amount_cents:cents(draft.amount_cents),revision:row.revision
        });
        if(!active())return;
        update(saved);guard.saved();modal.close();render();notify('Budget line saved.');
      }catch(error){
        if(error.current){
          update(error.current);
          renderRows();
          status.textContent=error.message+' The list has been refreshed. Your draft is still open.';
        }else status.textContent=error.message;
      }finally{save.disabled=false;}
    };
    showDialog(modal);
  }

  function importBudget(){
    const modal=dialog('Import budget',`<form class="stack">
      <label class="field">Budget import file<input type="file" accept=".json,application/json" required></label>
      <p class="muted">Choose the prepared budget JSON. Existing source rows keep their edits.</p>
      <div data-import-review></div><p role="status" data-import-status></p>
      <div class="form-actions"><button type="submit" class="button primary" disabled>Import lines</button>
        <button type="button" class="button outline" data-close>Cancel</button></div>
    </form>`);
    const form=modal.querySelector('form'),file=form.querySelector('input'),review=form.querySelector('[data-import-review]');
    const status=form.querySelector('[data-import-status]'),submit=form.querySelector('[type=submit]');
    const guard=protectInput(form);
    let prepared,importing=false;
    protectDialog(modal,guard,{closeButton:form.querySelector('[data-close]'),isSubmitting:()=>importing});
    file.onchange=async()=>{
      prepared=null;submit.disabled=true;review.replaceChildren();status.textContent='';
      const input=file.files[0];
      if(!input)return;
      try{
        if(input.size>512000)throw new Error('Choose an import under 512 KB.');
        const content=JSON.parse(await input.text());
        if(!modal.open||file.files[0]!==input)return;
        if(!Array.isArray(content.rows)||!content.rows.length||content.rows.length>250||
          content.rows.some(row=>!row||!['expense','offset'].includes(row.kind)||typeof row.title!=='string'||
          !Number.isSafeInteger(row.amount_cents)||row.amount_cents<0))throw new Error('Choose a budget import with 1 to 250 valid lines.');
        const source=new Set(data.rows.map(row=>row.source_url).filter(Boolean));
        const newRows=content.rows.filter(row=>!source.has(row.source_url));
        review.innerHTML=`<p>${newRows.length} new lines · ${amounts(sum(newRows.filter(row=>row.kind==='expense')))} in expenses ·
          ${amounts(sum(newRows.filter(row=>row.kind==='offset')))} in revenue offsets</p>
          <details><summary>Review lines</summary><ul>${newRows.map(row=>`<li>${esc(row.title)} · ${amounts(row.amount_cents)}</li>`).join('')}</ul></details>`;
        prepared=content.rows;
        submit.disabled=newRows.length===0;
        if(!newRows.length)status.textContent='These source rows are already in the budget.';
      }catch(error){if(modal.open&&file.files[0]===input)status.textContent=error.message;}
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!prepared||submit.disabled)return;
      importing=true;submit.disabled=true;file.disabled=true;
      let result;
      try{
        result=await write(endpoint+'/import','POST',{rows:prepared});
        guard.saved();
        const fresh=await query(endpoint);
        data.rows=fresh.rows;
        data.settings=fresh.settings;
        if(!active())return;
        modal.close();render();
        notify(`Imported ${result.added} lines. ${result.skipped} existing.`+
          (result.unresolvedLinks?` ${result.unresolvedLinks} proposed links were unavailable here.`:''));
      }catch(error){
        status.textContent=result?`Imported ${result.added} lines. Reopen the budget to refresh the list.`:error.message;
        submit.disabled=Boolean(result);
      }finally{importing=false;file.disabled=false;}
    };
    showDialog(modal);
  }

  if(lineId&&find(lineId)?.archived_at)params.archive=true;
  render();
  if(lineId){
    const row=find(lineId);
    if(!row){notify('Budget line not found.');return;}
    const button=view.querySelector('[data-budget-edit="'+CSS.escape(lineId)+'"]');
    button?.closest('article').scrollIntoView({block:'center'});
    button?.focus({preventScroll:true});
  }
}
