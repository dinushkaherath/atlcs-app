import {api} from '../api.js';
import {confirmAction,promptAction,esc,notice,icon,linkButton,iconButton} from '../ui.js';
import {jsonRequest,protectInput} from './forms.js';
import {resourcePages,resourceKey as pageKey,resourceSection} from './resource-pages.js';
const acsPages=resourcePages.filter(([,href])=>href!=='#library');

export function moreEditor(){
  return `<form class="panel admin-form" data-more-editor>
    <div class="section-head"><h2>More resources</h2>${linkButton('View More','#more','text-button')}</div>
    <p class="muted">Edit, reorder, or hide links on the More tab. Choose an ACS page below or enter a custom link. Section names group resources; sections appear in the order of their first resource.</p>
    <fieldset class="more-editor-fields" disabled>
      <div class="panel more-resource-fields">
        <label class="field">Available ACS pages
          <select data-resource-page data-draft-ignore><option value="">Choose a page</option>${acsPages.map(([title,href])=>`<option value="${esc(href)}">${esc(title)}</option>`).join('')}</select>
        </label>
        <button class="button outline" type="button" data-resource-add-page disabled>Add selected page</button>
        <p class="muted">Pages already in the list can be edited or shown again below. Changes take effect when you save.</p>
      </div>
      <details class="panel more-resource-fields"><summary>Manage sections</summary><div data-resource-sections class="stack"></div></details>
      <div class="stack" data-resource-rows></div>
      <div class="form-actions">
        <button class="button outline" type="button" data-resource-add>Add custom resource</button>
        <button class="button primary" type="submit">Save resources</button>
      </div>
    </fieldset>
    <p role="status"></p>
    <button class="button outline" type="button" data-resource-reload hidden>Reload saved resources</button>
  </form>`;
}

export function bindMoreEditor(form,beginWork){
  const fields=form.querySelector('.more-editor-fields');
  const rows=form.querySelector('[data-resource-rows]');
  const add=form.querySelector('[data-resource-add]');
  const sectionList=form.querySelector('[data-resource-sections]');
  const picker=form.querySelector('[data-resource-page]');
  const addPage=form.querySelector('[data-resource-add-page]');
  const reload=form.querySelector('[data-resource-reload]');
  const status=form.querySelector('[role=status]');
  let revision,loading=false;
  const changes=protectInput(form);
  function groups(){
    const result=new Map();
    for(const entry of rows.children){
      const name=resourceSection({href:entry.querySelector('[name=href]').value,section:entry.querySelector('[name=section]').value});
      if(!result.has(name))result.set(name,[]);
      result.get(name).push(entry);
    }
    return [...result];
  }
  function sectionControls(){
    const entries=groups();
    sectionList.innerHTML=entries.map(([name],index)=>'<div class="ux-section-editor"><strong>'+esc(name)+'</strong>'+
      iconButton('edit','Rename '+name,{attributes:'data-rename-section="'+index+'"'})+
      iconButton('chevron-up','Move '+name+' section up',{attributes:'data-section-up="'+index+'"'+(index===0?' disabled':'')})+
      iconButton('chevron-down','Move '+name+' section down',{attributes:'data-section-down="'+index+'"'+(index===entries.length-1?' disabled':'')})+'</div>').join('');
  }
  sectionList.onclick=async event=>{
    const button=event.target.closest('button');
    if(!button||button.disabled)return;
    const entries=groups();
    if(button.dataset.renameSection!==undefined){
      const [name,items]=entries[Number(button.dataset.renameSection)];
      const value=await promptAction('Rename the '+name+' section.',{inputLabel:'New section name',label:'Rename section',maxLength:60});
      if(value?.trim()){
        for(const item of items)item.querySelector('[name=section]').value=value.trim();
        updateRows();
      }
      return;
    }
    const up=button.dataset.sectionUp!==undefined,index=Number(up?button.dataset.sectionUp:button.dataset.sectionDown),next=index+(up?-1:1);
    if(!entries[next])return;
    [entries[index],entries[next]]=[entries[next],entries[index]];
    for(const [,items] of entries)for(const entry of items)rows.append(entry);
    updateRows();
    sectionList.querySelector('[data-section-'+(up?'up':'down')+'="'+next+'"]')?.focus({preventScroll:true});
  };
  function updateRows(){
    const count=rows.children.length;
    add.disabled=count>=35;
    sectionControls();
    const existing=new Map();
    for(const entry of rows.children){
      const key=pageKey(entry.querySelector('[name=href]').value);
      const visible=entry.querySelector('[name=visible]').checked;
      existing.set(key,visible||existing.get(key)||false);
    }
    for(const [title,href] of acsPages){
      const option=[...picker.options].find(option=>option.value===href);
      const key=pageKey(href);
      option.disabled=existing.has(key);
      option.textContent=title+(option.disabled?(existing.get(key)?' (added)':' (hidden in More)'):'');
    }
    if(picker.selectedOptions[0]?.disabled)picker.value='';
    addPage.disabled=count>=35||!picker.value;
    for(const [index,entry] of [...rows.children].entries()){
      entry.querySelector('legend').textContent='Resource '+(index+1);
      entry.querySelector('[data-move-up]').disabled=index===0;
      entry.querySelector('[data-move-down]').disabled=index===count-1;
    }
  }
  function appendRow({title='',href='',description='',visible=true,section=''}={}){
    const entry=document.createElement('fieldset');
    entry.className='panel more-resource-fields';
    entry.innerHTML=`<legend></legend>
      <label class="field">Title<input name="title" maxlength="100" required value="${esc(title)}"></label>
      <label class="field">Link<input name="href" maxlength="1800" required placeholder="#ebooks or https://…" value="${esc(href)}"></label>
      <label class="field">Section<input name="section" maxlength="60" placeholder="${esc(resourceSection({href}))}" value="${esc(section)}"></label>
      <label class="field">Description (optional)<input name="description" maxlength="240" value="${esc(description)}"></label>
      <label class="check-label"><input type="checkbox" name="visible" ${visible?'checked':''}>Show in More</label>
      <div class="form-actions">
        <button class="button outline" type="button" data-move-up aria-label="Move resource up">${icon('chevron-up')}</button>
        <button class="button outline" type="button" data-move-down aria-label="Move resource down">${icon('chevron-down')}</button>
        ${iconButton('trash','Remove resource',{danger:true,attributes:'data-remove'})}
      </div>`;
    const up=entry.querySelector('[data-move-up]'),down=entry.querySelector('[data-move-down]');
    function move(button,sibling,moveUp){
      if(!sibling)return;
      if(moveUp)sibling.before(entry);
      else sibling.after(entry);
      updateRows();
      (button.disabled?entry.querySelector('input'):button).focus();
    }
    up.onclick=()=>move(up,entry.previousElementSibling,true);
    down.onclick=()=>move(down,entry.nextElementSibling,false);
    entry.querySelector('[data-remove]').onclick=async()=>{
      if ([...entry.querySelectorAll('input:not([type=checkbox])')].some(input=>input.value.trim())&&
          !await confirmAction('Remove this resource from the editor?',{label:'Remove resource',danger:true})) return;
      const neighbor=entry.nextElementSibling??entry.previousElementSibling;
      entry.remove();
      updateRows();
      (neighbor?.querySelector('input')??add).focus();
    };
    entry.querySelector('[name=href]').addEventListener('input',()=>{
      entry.querySelector('[name=section]').placeholder=resourceSection({href:entry.querySelector('[name=href]').value});
      updateRows();
    });
    entry.querySelector('[name=visible]').addEventListener('change',updateRows);
    entry.querySelector('[name=section]').addEventListener('change',updateRows);
    rows.append(entry);
    return entry;
  }
  async function load(){
    if(loading)return;
    loading=true;
    fields.disabled=true;
    reload.hidden=true;
    status.textContent='Loading resources…';
    try{
      const data=await api('admin/more-resources');
      revision=data.revision;
      rows.replaceChildren();
      data.links.forEach((link,index)=>{appendRow(link).dataset.savedIndex=index;});
      updateRows();
      changes.saved();
      status.textContent='';
    }catch(error){
      status.textContent=error.message;
      reload.hidden=false;
    }finally{loading=false;fields.disabled=!revision;}
  }
  reload.onclick=async()=>{if(await changes.discard())await load();};
  add.onclick=()=>{
    const entry=appendRow();
    updateRows();
    entry.querySelector('input').focus();
  };
  picker.onchange=updateRows;
  addPage.onclick=()=>{
    const page=acsPages.find(([,href])=>href===picker.value);
    if(!page||addPage.disabled)return;
    const [title,href]=page;
    const entry=appendRow({title,href});
    picker.value='';
    updateRows();
    entry.querySelector('[name=title]').focus();
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if(fields.disabled)return;
    const links=[...rows.children].map(entry=>Object.fromEntries([...entry.querySelectorAll('input')].map(input=>[input.name,input.type==='checkbox'?input.checked:input.value])));
    const done=beginWork();
    fields.disabled=true;
    status.textContent='Saving resources…';
    try{
      const data=await api('admin/more-resources',jsonRequest('PUT',{revision,links}));
      revision=data.revision;
      data.links.forEach((link,index)=>{
        rows.children[index].dataset.savedIndex=index;
        for(const input of rows.children[index].querySelectorAll('input')){
          if(input.type==='checkbox')input.checked=link.visible!==false;
          else input.value=link[input.name]??'';
        }
      });
      updateRows();
      changes.saved();
      status.textContent='More resources saved.';
    }catch(error){
      status.textContent=error.message;
      reload.hidden=error.status!==409;
    }finally{
      fields.disabled=false;
      done();
    }
  };
  let ready;
  return async target=>{
    if(!loading&&(!revision||(target&&target.revision!==revision&&!fields.disabled&&!changes.dirty())))ready=load();
    await ready;
    if(!target||form.closest('[hidden]')||!revision)return;
    const entry=revision===target.revision&&[...rows.children].find(row=>row.dataset.savedIndex===target.index);
    if(entry)entry.querySelector('[name=title]').focus();
    else notice('This resource list has changed. Open More to select the current resource.');
  };
}
