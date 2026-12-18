import {esc,iconButton} from '../ui.js';
import {button,formDialog,option} from './staff-ui.js';

export const searchFields={
  name:'Student name',phone:'Phone',email:'Email',campus:'Campus',stage:'Stage',class_year:'Class year',
  primary:'Primary contact',team:'Additional contact',requests:'Primary seat requests',notes:'Note content',
  author:'Note author',appointments:'Appointments',events:'Events',status:'Student status',account:'ACS account link status'
};
const fields={...searchFields,code:'ACS member code',photo:'Profile picture',last:'Last met',next:'Next appointment',created:'Date added (UTC)'};
export const sortFields=Object.fromEntries(['name','campus','stage','class_year','primary','requests','phone','email','status','account','photo','last','next','created']
  .map(key=>[key,key==='requests'?'Number of seat requests':fields[key]]));
const options=(items,selected)=>Object.entries(items).map(([key,label])=>option(key,label,selected)).join('');
const newRule=()=>({field:'name',op:'contains',value:''});
const newGroup=()=>({match:'all',rules:[newRule()]});
const joinSelect=(label,value)=>`<label class="field">${label}<select data-match aria-label="${label}">${options({all:'All (AND)',any:'Any (OR)'},value)}</select></label>`;

export function studentFilterDialog(host,raw,listing,apply){
  const initial=raw?JSON.parse(raw):{match:'all',groups:[newGroup()]};
  const names=listing.staff.map(person=>person.name);
  const suggestions={campus:listing.options.filter(o=>o.kind==='campus').map(o=>o.label),
    stage:listing.options.filter(o=>o.kind==='stage').map(o=>o.label),class_year:listing.years,
    primary:['Unassigned',...names],team:names,requests:names,author:names};
  const fixed={status:['Active','Archived'],account:['Linked','Unlinked'],photo:['Yes','No']};
  const date=field=>['last','next','created'].includes(field);
  function ruleInputs({field,op,value}){
    const comparisons=fixed[field]?{}:date(field)?{before:'Is before',after:'Is after'}:{contains:'Contains',excludes:'Does not contain'};
    const operators={...comparisons,is:'Is',isNot:'Is not',...(fixed[field]?{}:{empty:'Is empty',present:'Has a value'})};
    if(!Object.hasOwn(operators,op))op=Object.keys(operators)[0];
    const input=fixed[field]?`<select data-value>${fixed[field].map(item=>option(item,item,value)).join('')}</select>`:
      `<input data-value type="${date(field)?'date':'text'}" maxlength="100" value="${esc(value)}" ${suggestions[field]?`list="student-values-${field}"`:''} required>`;
    return `<label class="field">Field<select data-field aria-label="Field">${options(fields,field)}</select></label>
      <label class="field">Condition<select data-op aria-label="Condition">${options(operators,op)}</select></label>
      ${['empty','present'].includes(op)?'':`<label class="field">Value${input}</label>`}
      ${iconButton('x','Remove condition',{attributes:'data-remove-rule'})}`;
  }
  const ruleRow=rule=>`<div class="student-rule" data-rule>${ruleInputs(rule)}</div>`;
  const groupRow=group=>`<fieldset class="stack" data-group><legend>Condition group</legend>
    ${joinSelect('Match conditions',group.match)}<div class="stack" data-rules>${group.rules.map(ruleRow).join('')}</div>
    <div class="staff-row">${button('Add condition','add-rule')}${button('Remove group','remove-group')}</div></fieldset>`;
  const markup=joinSelect('Match groups',initial.match)+`<div class="stack" data-groups>${initial.groups.map(groupRow).join('')}</div>
    ${button('Add group','add-group')}${Object.entries(suggestions).map(([field,values])=>`<datalist id="student-values-${field}">${values.map(value=>option(value,value)).join('')}</datalist>`).join('')}`;
  const readRule=row=>({field:row.querySelector('[data-field]').value,op:row.querySelector('[data-op]').value,value:row.querySelector('[data-value]')?.value.trim()||''});
  const state=form=>({match:form.querySelector('[data-match]').value,groups:[...form.querySelectorAll('[data-group]')].map(group=>({
    match:group.querySelector('[data-match]').value,rules:[...group.querySelectorAll('[data-rule]')].map(readRule)
  }))});
  formDialog(host,'Advanced student filters',markup,async(_,form)=>{
    const query=state(form);
    if(query.groups.some(group=>group.rules.some(rule=>!rule.value&&!['empty','present'].includes(rule.op))))throw new Error('Enter a value for each condition.');
    apply(query.groups.length?JSON.stringify(query):'');
  },{label:'Apply filters',mount(form){
    function refresh(){
      const full=form.querySelectorAll('[data-rule]').length>=8;
      for(const add of form.querySelectorAll('[data-act="add-rule"],[data-act="add-group"]'))add.disabled=full;
    }
    form.onchange=event=>{
      if(!event.target.matches('[data-field],[data-op]'))return;
      const row=event.target.closest('[data-rule]'),rule=readRule(row),changedField=event.target.hasAttribute('data-field');
      if(changedField){rule.value='';rule.op='contains';}
      row.innerHTML=ruleInputs(rule);
      row.querySelector(changedField?'[data-field]':'[data-op]').focus();
    };
    form.addEventListener('click',event=>{
      const control=event.target.closest('button'),group=control?.closest('[data-group]');
      if(!control)return;
      if(control.dataset.act==='add-group')form.querySelector('[data-groups]').insertAdjacentHTML('beforeend',groupRow(newGroup()));
      else if(control.dataset.act==='add-rule')group.querySelector('[data-rules]').insertAdjacentHTML('beforeend',ruleRow(newRule()));
      else if(control.dataset.act==='remove-group')group.remove();
      else if(control.hasAttribute('data-remove-rule')){
        control.closest('[data-rule]').remove();
        if(!group.querySelector('[data-rule]'))group.remove();
      }else return;
      refresh();
    });
    refresh();
  }});
}
