import {esc,confirmAction,linkButton} from '../ui.js';
import {groups,days,hours,std,waking,staffDay,weekday,addDays,dueLabel} from '../staff-calc.js';
import {button,categoryLabel,color,formDialog,localDate,option,stat,table,timeInput,timeRange,timeValue,tr,weekLabel} from './staff-ui.js';

export const templateTotals=(template,me)=>{
  const total=std(template,me.categories),awake=waking(me.settings.sleep),format=value=>hours(value,me.settings.hour_format);
  const cats=new Map(me.categories.map(c=>[c.id,c]));
  const grouped=new Map();
  for(const block of template.blocks){
    const key=block.repeat_id;
    if(!grouped.has(key))grouped.set(key,{...block,days:[]});
    grouped.get(key).days.push(block.weekday);
  }
  return `<div class="staff-stats">${groups.map(([id,name])=>stat(format(total.grp[id])+'h',name)).join('')}
    ${stat(format(awake-total.all)+'h','Unscheduled waking hours')}</div>
    <section class="staff-section"><h2>Weekly activities</h2>${table(['Activity','Days','Time','Hours per week'],
      groups.map(([id,name])=>{
        const blocks=[...grouped.values()].filter(b=>cats.get(b.category_id)?.group_name===id);
        return !blocks.length?'':tr([name,'','',format(total.grp[id])],'class="staff-group-row"')+blocks.map(b=>tr([
          `<button class="staff-text-link staff-weekly-activity" style="--activity:${color(cats.get(b.category_id)?.color??b.color)}" data-act="edit-block" data-id="${b.id}">${esc(b.title||categoryLabel(cats.get(b.category_id)))}</button>`,
          b.days.map(day=>days[day].slice(0,3)).join(', '),timeRange(b),format((b.end_minute-b.start_minute)*b.days.length/60)
        ])).join('');
      }).join('')+tr(['Total (serving)','','',format(total.serving)])+tr(['All activities','','',format(total.all)]))}</section>
    <section class="staff-section"><h2>Analysis of hours per week</h2>${table(['Time','Hours'],[
      ['Total hours per week',168],[`Sleep (${format(me.settings.sleep)} per night)`,168-awake],['Hours awake',awake],
      ['Scheduled activities',total.all],['Unscheduled waking hours',awake-total.all]
    ].map(([name,value])=>tr([name,format(value)])).join(''))}</section>`;
};

function categoryTable(me,team){
  const filtered=me.categories.filter(c=>!c.archived_at&&(team?!c.owner_id:c.owner_id===me.user||!c.owner_id));
  const standard=std(me.templates.find(t=>t.id===me.standard),me.categories),format=value=>hours(value,me.settings.hour_format);
  return table(['Category','Code','Standard','Minimum',''],groups.map(([key,name])=>{
    const list=filtered.filter(c=>c.group_name===key);
    if(!list.length)return '';
    return tr([name,'',format(standard.grp[key]),'',''],'class="staff-group-row"')+list.map(c=>{
      const editable=team?!c.owner_id:c.owner_id===me.user;
      const siblings=list.filter(other=>other.owner_id===c.owner_id),i=siblings.indexOf(c);
      return tr([`<span class="staff-dot" style="--activity:${color(c.color)}"></span> ${esc(c.name)}`,esc(c.code),
        format(standard.tot[c.id]??0),format(c.min_hours||null),editable?`<div class="staff-row staff-nowrap">
        ${button('↑','order-category',`data-id="${c.id}" data-direction="-1" aria-label="Move ${esc(c.name)} up" ${i===0?'disabled':''}`)}
        ${button('↓','order-category',`data-id="${c.id}" data-direction="1" aria-label="Move ${esc(c.name)} down" ${i===siblings.length-1?'disabled':''}`)}
        ${button('Edit','edit-category',`data-id="${c.id}"`)}</div>`:'Team']);
    }).join('');
  }).join('')||'<tr><td colspan="5">No active categories.</td></tr>');
}
export function termsView(me){
  return `<section class="staff-section"><div class="staff-row staff-between"><h2>Terms</h2>${me.admin?button('New term','new-term','','primary'):''}</div>
    ${table(['Term','Starts','Weeks','First due',''],me.terms.map(term=>tr([esc(term.name)+(term.active?' · Active':''),localDate(term.start_date),
      term.weeks,dueLabel(term,1),button('Edit','edit-term',`data-id="${esc(term.id)}"`)])).join('')||'<tr><td colspan="5">No terms have been created.</td></tr>')}</section>`;
}
export function settingsView(me,visibility){
  return `<section class="staff-section"><div class="staff-row staff-between"><h2>Activity categories</h2>${button('Add category','new-category','','primary')}</div>
    ${categoryTable(me,false)}</section><section class="staff-section"><h2>Timesheet settings</h2>
    <p>Sleep ${hours(me.settings.sleep)} hours a night · ${me.settings.hour_format==='hm'?'Hours and minutes':'Decimal hours'}</p>
    <div class="staff-row">${button('Edit settings','edit-settings')}${linkButton('Preferred hand','#settings')}</div></section>
    <section class="staff-section"><h2>Timesheet access</h2>
    <p><strong>Who can see mine</strong> · ${visibility?.viewers?.map(person=>esc(person.name)).join(', ')||'You'}</p>
    <p><strong>Timesheets I can see</strong></p><div class="staff-row">${visibility?.visible?.map(person=>
      button(person.name,'open-sheet',`data-user="${person.id}"`)).join('')||'<span class="muted">No other timesheets are available.</span>'}</div></section>`;
}

const levels=[['coaches','Coaches only'],['team','Whole team'],['selected','Selected people']];
export const needsStandardSetup=me=>!me.term||!me.categories.some(category=>!category.owner_id&&!category.archived_at);
export const standardSetupButton=()=>button('Load standard setup','standard-setup','','primary');
export function standardSetupDialog(host,term,save){
  const {name,start_date,weeks}=term??{name:'Fall 2026',start_date:'2026-08-02',weeks:20};
  return formDialog(host,'Load standard setup',`
    <p class="muted">Add the standard serving categories, weekly minimums and recurring schedule.</p>
    ${term?'<p class="muted">The current active term will be used.</p>':''}
    <label class="field">Term name<input name="name" required maxlength="100" value="${esc(name)}" ${term?'readonly':''}></label>
    <div class="staff-fields"><label class="field">Week 1 starts (Sunday)<input type="date" name="start" value="${start_date}" required ${term?'readonly':''}></label>
    <label class="field">Number of weeks<input type="number" min="1" max="30" name="weeks" value="${weeks}" required ${term?'readonly':''}></label></div>`,
    values=>save({name:values.get('name'),start_date:values.get('start'),weeks:Number(values.get('weeks'))}),{label:'Load standard setup'});
}
export function managementView(me,visibility,term){
  return `${me.admin&&needsStandardSetup(me)?`<div class="staff-banner">Start with the standard term, categories and weekly schedule. ${standardSetupButton()}</div>`:''}
  <section class="staff-section"><h2>Team templates</h2><div class="staff-row">${linkButton('Edit team template','#team/sheet/team-template')}${me.coach&&term?button('Weekly presets · '+term.name,'term-presets',`data-id="${esc(term.id)}"`):''}</div></section>
  <section class="staff-section"><h2>Timesheet visibility</h2>
    ${me.coach&&visibility?.people?.length?`<div class="staff-row">${button('Everyone can see everyone','bulk-visibility','data-value="team"')}
      ${button('Only player-coaches can see everyone','bulk-visibility','data-value="coaches"')}</div>`:''}
    ${table(['Team member','Visibility',''],(visibility?.people??[]).map(person=>tr([esc(person.name),
      levels.find(([key])=>key===person.level)?.[1]??'',button('Edit','edit-visibility',`data-id="${person.id}"`)])).join(''))}</section>
  ${termsView(me)}
  ${me.admin?`<section class="staff-section"><div class="staff-row staff-between"><h2>Team categories</h2>${button('Add team category','new-team-category','','primary')}</div>
    ${categoryTable(me,true)}</section>`:''}`;
}
async function changeCategory(host,me,source,mode,request,refresh,parent){
  const split=mode==='split',gs=split&&source.code==='GS',base={source:source.id,mode};
  const destinations=me.categories.filter(c=>c.owner_id===source.owner_id&&c.id!==source.id&&!c.archived_at);
  if(!split&&!destinations.length)throw new Error('Add a destination category in this scope first.');
  const titles=split?await request({...base,titlesOnly:true}):[];
  const target=destinations.find(c=>source.code==='CP'&&c.code==='CM')??destinations[0];
  const field=(label,key,value,max)=>`<label class="field">${label}<input name="${key}" maxlength="${max}" required value="${esc(value)}"></label>`;
  const minimum=(label,key,value)=>`<label class="field">${label}<input type="number" name="${key}" min="0" max="168" step="any" required value="${value??0}"></label>`;
  const select=split?field('Keep category name','keepName',gs?'Gospel':source.name,100)+
    field('Keep code','keepCode',gs?'GOS':source.code,5)+minimum('Keep minimum hours','keepMin',gs?4:source.min_hours):
    `<label class="field">Merge into<select name="target">${destinations.map(c=>option(c.id,categoryLabel(c),target.id)).join('')}</select></label>`;
  const name=split?(gs?'Shepherding':''):source.code==='CP'&&target.code==='CM'?'Coordination and Corporate Prayer':target.name;
  const fields=select+field(split?'New category name':'Combined category name','name',name,100)+
    (split?field('New code','code',gs?'SHP':'',5):'')+minimum('Minimum hours','min',split?(gs?12:0):source.min_hours+target.min_hours)+
    (split?`<fieldset><legend>Move these activity titles</legend>${titles.map(title=>
      `<label class="staff-check"><input type="checkbox" name="title" value="${esc(title)}" ${gs&&/appoint|shepherd|bible stud|upper room|visit|home meeting|young people/i.test(title)?'checked':''}> ${esc(title||'(untitled)')}</label>`).join('')}</fieldset>`:'');
  formDialog(host,(split?'Split ':'Merge ')+source.code,fields,async data=>{
    const body={...base,...Object.fromEntries(data),min:Number(data.get('min')),keepMin:Number(data.get('keepMin')),titles:data.getAll('title')};
    const {counts,token}=await request(body);
    const action=split?'Split category':'Merge categories';
    const accepted=await confirmAction(`${action}? This moves ${counts.entries} entries in ${counts.weeks} weeks, including ${counts.submitted} submitted weeks, and updates ${counts.templates} templates.`,{label:action});
    if(!accepted)throw new Error('Changes have not been applied.');
    await request({...body,token});
    parent.close();
    await refresh();
  },{label:'Review changes',mount(form){
    if(!split)form.elements.target.onchange=()=>{
      const dest=destinations.find(c=>c.id===form.elements.target.value);
      form.elements.name.value=dest.name;form.elements.min.value=source.min_hours+dest.min_hours;
    };
  }});
}

export function categoryDialog(host,me,category,team,save,request,refresh){
  const siblings=me.categories.filter(c=>team?!c.owner_id:c.owner_id===me.user);
  const data=category??{revision:0,code:'',name:'',group_name:me.admin?'serving':'personal',color:'#5678a6',min_hours:0,
    position:Math.max(-10,...siblings.map(c=>c.position))+10};
  const allowedGroups=groups.filter(([key])=>me.admin||key==='personal'||key===data.group_name);
  const splitAction=me.admin||data.group_name==='personal'?button('Split…','split-category'):'';
  const actions=category?button('Merge into…','merge-category')+splitAction+button('Archive','archive-category','','danger'):'';
  return formDialog(host,category?'Edit category':team?'Add team category':'Add activity category',`
    <div class="staff-fields"><label class="field">Name<input name="name" maxlength="100" required value="${esc(data.name)}"></label>
    <label class="field">Code<input name="code" maxlength="5" required value="${esc(data.code)}"></label>
    <label class="field">Color<input type="color" name="color" value="${color(data.color)}"></label>
    <label class="field">Minimum hours per week<input type="number" name="min" min="0" max="168" step="0.25" value="${data.min_hours??0}" required></label></div>
    <label class="field">Group<select name="group">${allowedGroups.map(([key,label])=>option(key,label,data.group_name)).join('')}</select></label>
    <label class="staff-check"><input type="checkbox" name="appointment" ${data.is_appointment?'checked':''}> Use for student appointments</label>`,
  values=>save({...data,name:values.get('name'),code:values.get('code'),color:values.get('color'),
    min_hours:Number(values.get('min')),group_name:values.get('group'),is_appointment:values.has('appointment'),scope:team?'team':'mine'}),{
      label:category?'Save':'Add',actions,mount(form,dialog){
        for(const mode of ['merge','split']){
          const control=dialog.querySelector('[data-act='+mode+'-category]');
          if(control)control.onclick=()=>changeCategory(host,me,category,mode,request,refresh,dialog)
            .catch(error=>{form.querySelector('[role=status]').textContent=error.message;});
        }
        const archive=dialog.querySelector('[data-act=archive-category]');
        if(archive)archive.onclick=async()=>{
          if(!await confirmAction('Archive this category? Existing activities will keep their category.',{label:'Archive category',danger:true}))return;
          archive.disabled=true;
          try{await save({...data,archived:true,scope:team?'team':'mine'});dialog.close();}
          catch(error){form.querySelector('[role=status]').textContent=error.message;archive.disabled=false;}
        };
      }
    });
}
const presetHelp='Each week starts with its selected team template. Changes update untouched weeks. Edited and submitted timesheets keep their activities.';
function presetFields(me,term,selected){
  const shared=me.templates.filter(t=>!t.owner_id);
  return Array.from({length:term.weeks},(_,i)=>{
    const value=selected[i]??'';
    const label=term.start_date?weekLabel(term,i+1):'Week '+(i+1);
    return `<label class="field">${esc(label)}<select name="preset">${option('','Team default',value)}
      ${shared.map(t=>option(t.id,t.name,value)).join('')}${option('empty','Empty week',value)}</select></label>`;
  }).join('');
}
export function termPresetsDialog(host,me,term,save){
  return formDialog(host,'Weekly presets · '+term.name,`<p class="muted">${presetHelp}</p>
    ${presetFields(me,term,JSON.parse(term.weekly_presets??'[]'))}`,
    values=>save({revision:term.revision,presets:values.getAll('preset').map(value=>value||null)}));
}

export function termDialog(host,me,term,save){
  const now=staffDay().date;
  const data=term??{name:'',start_date:addDays(now,-weekday(now)),weeks:20,due_weekday:1,due_minute:1439,revision:0,active:!me.term};
  return formDialog(host,term?'Edit term':'New term',`
    <label class="field">Term name<input name="name" required maxlength="100" value="${esc(data.name)}"></label>
    <div class="staff-fields"><label class="field">Week 1 starts (Sunday)<input type="date" name="start" value="${data.start_date}" required></label>
    <label class="field">Number of weeks<input type="number" min="1" max="30" name="weeks" value="${data.weeks}" required></label>
    <div class="field">End date<output aria-label="End date" data-term-end></output></div>
    <label class="field">Due weekday after the week ends<select name="day">${days.map((name,index)=>option(index,name,data.due_weekday)).join('')}</select></label>
    <label class="field">Due time (Atlanta)<input type="time" name="time" required value="${timeInput(data.due_minute)}"></label></div>
    <label class="staff-check"><input type="checkbox" name="active" ${data.active?'checked':''} ${data.active||!me.admin?'disabled':''}> Active term</label>
    ${term?'':`<details><summary>Weekly timesheet presets</summary><p class="muted">${presetHelp}</p>
      <div class="stack" data-presets>${presetFields(me,data,[])}</div></details>`}`,
    values=>save({...data,name:values.get('name'),start_date:values.get('start'),weeks:Number(values.get('weeks')),
      due_weekday:Number(values.get('day')),due_minute:timeValue(values.get('time')),active:Boolean(data.active||values.has('active')),active_id:me.term?.id??null,
      ...(term?{}:{presets:values.getAll('preset').map(value=>value||null)})}),{mount(form){
      const {weeks,start}=form.elements,choices=[];
      const endDate=form.querySelector('[data-term-end]');
      const format=new Intl.DateTimeFormat('en-US',{dateStyle:'full',timeZone:'UTC'});
      const update=()=>{
        const end=start.valueAsDate;
        if(end&&weeks.validity.valid){
          end.setUTCDate(end.getUTCDate()+weeks.valueAsNumber*7-1);
          endDate.value=format.format(end);
        }else endDate.value='—';
        if(term)return;
        form.querySelectorAll('[name=preset]').forEach((select,i)=>choices[i]=select.value);
        form.querySelector('[data-presets]').innerHTML=presetFields(me,{weeks:Math.min(30,Math.max(0,Number(weeks.value))),start_date:start.value},choices);
      };
      weeks.addEventListener('input',update);start.addEventListener('input',update);
      update();
    }});
}

export function preferencesDialog(host,prefs,save){
  return formDialog(host,'Timesheet settings',`
    <label class="field">Sleep per night<input type="number" name="sleep" min="0" max="14" step="0.25" value="${prefs.sleep}" required></label>
    <label class="field">Show hours as<select name="format">${option('dec','Decimals (1.25)',prefs.hour_format)}
      ${option('hm','Hours and minutes (1:15)',prefs.hour_format)}</select></label>`,
    values=>save({...prefs,sleep:Number(values.get('sleep')),hour_format:values.get('format')}));
}
export function visibilityDialog(host,person,visibility,save){
  return formDialog(host,'Timesheet visibility',`<p><strong>${esc(person.name)}</strong></p>
    <label class="field">Who can view this timesheet<select name="level">${levels.map(([key,label])=>option(key,label,person.level)).join('')}</select></label>
    <fieldset class="staff-viewers"><legend>Select team members</legend>${visibility.people.filter(other=>other.id!==person.id).map(other=>
      `<label class="staff-check"><input type="checkbox" name="selected" value="${other.id}" ${person.selected.includes(other.id)?'checked':''}> ${esc(other.name)}</label>`).join('')}</fieldset>`,
    values=>save(person.id,{revision:person.revision,level:values.get('level'),selected:values.getAll('selected')}),{
      mount(form){const field=form.querySelector('fieldset'),update=()=>{field.hidden=form.elements.level.value!=='selected';};form.elements.level.onchange=update;update();}
    });
}
