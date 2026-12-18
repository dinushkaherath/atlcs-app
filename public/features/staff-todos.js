import {rememberTask} from './team-history.js';
import {staffDay} from '../staff-calc.js';
import {shortDate} from '../coord-calc.js';
import {api} from '../api.js';
import {confirmAction,esc,iconButton} from '../ui.js';
import {jsonRequest} from './forms.js';
import {formDialog,option,staffDataChanged,watchStaff} from './staff-ui.js';

const deadlineFormat=new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
function inputTime(timestamp){
  if(!timestamp)return '';
  const date=new Date(timestamp);
  return new Date(timestamp-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
export async function renderTodos(content,dialogs,{header,item,active,me,signal}){
  if(!active())return;
  let tasks=[],generation=0,saving=false,loaded=false;
  const names=new Map(me.staff.map(person=>[person.id,person.name]));
  content.innerHTML=header()+'<section class="staff-section"><div class="staff-row staff-between"><h2>To do</h2><button type="button" class="button outline" data-add-task>Add task</button></div><div class="staff-todo-groups" data-tasks></div><p role="status" class="muted"></p></section>';
  const list=content.querySelector('[data-tasks]'),add=content.querySelector('[data-add-task]');
  const status=list.nextElementSibling;
  add.disabled=true;
  status.textContent='Loading tasks…';
  function urgency(task){
    if(task.project_id){
      if(!task.due_date||!(task.assignee_name||task.assignee_id))return 'Needs assignment or deadline';
      if(task.done)return '';
      const today=staffDay().date;
      return task.due_date<today?'Overdue':task.due_date===today?'Due today':'';
    }
    if(!task.assignee_id||!task.due_at)return 'Needs assignment or deadline';
    if(task.done)return '';
    if(task.due_at<=Date.now())return 'Overdue';
    return task.due_at<=Date.now()+86400000?'Due within 24 hours':'';
  }
  function taskRow(task){
    return `<li class="staff-row staff-between" data-task="${esc(task.id)}">
      <label class="staff-todo-label"><input type="checkbox" data-todo-action="toggle" aria-label="${esc(task.title)}" ${task.done?'checked':''} ${(task.assignee_id===me.user&&(task.project_id||task.due_at))?'':'disabled'}>
        <span><strong>${esc(task.title)}</strong><small>${esc(task.assignee_name??names.get(task.assignee_id)??(task.assignee_id?'Former staff member':'Unassigned'))}
        · ${task.due_date?esc(shortDate(task.due_date)):task.due_at?esc(deadlineFormat.format(task.due_at)):'No deadline'}</small>
        <small data-urgency class="${task.assignee_id===me.user?'own':''}">${urgency(task)}</small></span></label>
      ${task.project_id?`<a class="staff-todo-project" href="#team/coord/project/${esc(task.project_id)}">${esc(task.project_title)}</a>`:`<div class="staff-row">${iconButton('edit','Edit '+task.title,{attributes:'data-todo-action="edit"'})}
      ${iconButton('trash','Delete '+task.title,{danger:true,attributes:'data-todo-action="delete"'})}</div>`}</li>`;
  }
  function taskGroup(title,rows,empty){
    return `<section class="staff-todo-group"><h3>${title}</h3>${rows.length
      ? `<ul class="staff-student-list">${rows.map(taskRow).join('')}</ul>`
      : `<p class="muted">${empty}</p>`}</section>`;
  }
  function draw(){
    const deadline=task=>task.due_at||(task.due_date?Date.parse(task.due_date):0);
    const sorted=[...tasks].sort((a,b)=>a.done-b.done||deadline(a)-deadline(b)||a.id.localeCompare(b.id));
    const focused=document.activeElement.closest('[data-task]'),action=document.activeElement.dataset.todoAction;
    list.innerHTML=taskGroup('My tasks',sorted.filter(task=>task.assignee_id===me.user),'No tasks assigned to you.')+
      taskGroup('Other tasks',sorted.filter(task=>task.assignee_id!==me.user),'No other tasks.');
    if(focused&&action)(list.querySelector(`[data-task="${CSS.escape(focused.dataset.task)}"] [data-todo-action="${action}"]`)??add).focus({preventScroll:true});
  }
  function apply(id,task){
    ++generation;
    tasks=tasks.filter(row=>row.id!==id);
    if(task)tasks.push(task);
    if(active())draw();
    window.dispatchEvent(new Event('acs-todos-changed'));
  }
  function edit(task){
    const id=task?.id??crypto.randomUUID();
    const title=task?`<p>${esc(task.title)}</p>`:'<label class="field">Task<input name="title" required maxlength="240"></label>';
    const fields=title+`<label class="field">Assigned to<select required name="assignee"><option value="">Choose a staff member</option>
      ${me.staff.map(person=>option(person.id,person.name,task?.assignee_id)).join('')}</select></label>
      <label class="field">Deadline (${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)})<input type="datetime-local" required name="deadline" value="${inputTime(task?.due_at)}"></label>`;
    formDialog(dialogs,task?'Edit task':'Add task',fields,async data=>{
      const value=data.get('deadline'),due_at=new Date(value).getTime();
      if(!Number.isFinite(due_at)||inputTime(due_at)!==value)throw new Error('Choose a valid local date and time.');
      const body={assignee_id:data.get('assignee'),due_at,...(task?{revision:task.revision}:{id,title:data.get('title')})};
      try{
        const saved=await api(task?'staff/todos/'+id:'staff/todos',jsonRequest(task?'PUT':'POST',body));
        rememberTask(me.user,task,saved,task?'edit':'add');
        apply(id,saved);
        status.textContent=task?'Task updated.':'Task added.';
      }catch(error){
        if(error.status===409){apply(id,error.current);throw new Error('This task changed. Close and reopen it to review the latest details.');}
        throw error;
      }
    },{label:task?'Save':'Add task'});
  }
  async function change(task,done,{remove=false}={}){
    if(saving)throw new Error('Wait for the current task to finish saving.');
    const focused=list.contains(document.activeElement)?document.activeElement.dataset.todoAction:null;
    saving=list.inert=true;
    try{
      const path=(task.project_id?'staff/coord/tasks/':'staff/todos/')+task.id;
      const updated=await api(path,jsonRequest(remove?'DELETE':'PUT',{revision:task.revision,done}));
      const saved=task.project_id?{...task,revision:updated.revision,done:Number(Boolean(updated.done_at))}:updated;
      rememberTask(me.user,task,updated,remove?'delete':'done');
      list.inert=false;
      apply(task.id,remove?null:saved);
      return saved;
    }catch(error){
      if([403,404,409].includes(error.status)&&active()){
        list.inert=false;
        await refresh({force:true});
      }
      if(active())draw();
      throw error;
    }finally{
      saving=list.inert=false;
      if(active()&&focused&&document.activeElement===document.body){
        const control=list.querySelector(`[data-task="${CSS.escape(task.id)}"] [data-todo-action="${focused}"]:enabled`);
        (control??add).focus({preventScroll:true});
      }
    }
  }
  add.onclick=()=>edit();
  list.onclick=async event=>{
    const control=event.target.closest('[data-todo-action]');
    if(!control||list.inert)return;
    const task=tasks.find(row=>row.id===control.closest('[data-task]').dataset.task);
    if(control.dataset.todoAction==='edit'){edit(task);return;}
    const remove=control.dataset.todoAction==='delete';
    if(remove&&!await confirmAction('Delete “'+task.title+'” from the team list?',{label:'Delete task',danger:true}))return;
    if(!active())return;
    try{
      status.textContent='';
      const saved=await change(task,!task.done,{remove});
      if(remove)status.textContent='Task deleted.';
      else status.textContent=saved.done?'Task completed.':'Task reopened.';
    }catch(error){
      status.textContent=error.message;
    }
  };
  async function refresh({force=false,canApply}={}){
    if(!active()||document.hidden||saving&&!force)return;
    const request=++generation;
    try{
      const latest=await api('staff/todos',{signal});
      if(!active()||request!==generation||saving&&!force||canApply&&!canApply())return;
      if(force||!loaded||staffDataChanged(tasks,latest)){
        tasks=latest;list.hidden=false;add.disabled=false;draw();
        if(!loaded){
          loaded=true;status.textContent='';
          if(item){
            const task=list.querySelector(`[data-task="${CSS.escape(item)}"]`);
            if(task){
              task.tabIndex=-1;
              task.focus({preventScroll:true});
              task.scrollIntoView({block:'center'});
            }else status.textContent='This task is unavailable.';
          }
        }
      }
      else for(const row of list.querySelectorAll('[data-task]')){
        const task=tasks.find(item=>item.id===row.dataset.task);
        row.querySelector('[data-urgency]').textContent=urgency(task);
      }
    }catch(error){
      if(active()&&request===generation&&(!canApply||canApply())&&(!loaded||[401,403].includes(error.status))){
        loaded=false;tasks=[];list.replaceChildren();list.hidden=true;add.disabled=true;status.textContent=error.message;
      }
    }
  }
  await refresh({force:true});
  const check=watchStaff(content,{active,signal,ready:()=>!saving},canApply=>refresh({canApply}));
  if(check)window.addEventListener('acs-todos-changed',check,{signal});
}
