// What to do when an upload, move, restore or rename would use a name that an item of the same type already has in that folder.
// The choice is asked each time unless the person saved one (account-scoped on this device, `library-name-clash`).
import {esc,get,put,showDialog} from '../ui.js';
import {formDialog} from './staff-ui.js';

const key='library-name-clash';
export const clashChoices={
  ask:['Ask me each time','Choose Keep both, Replace or Skip whenever a name is already used.'],
  keep:['Keep both','Add a number to the new name, such as “Report (2).pdf”.'],
  replace:['Replace','The item already there goes to trash, where it can be restored for 30 days. Folders are never replaced.'],
  skip:['Skip','Leave out anything whose name is already used.']
};
export function clashPreference(){
  const value=get(key,'ask');
  return Object.hasOwn(clashChoices,value)?value:'ask';
}
export const setClashPreference=value=>put(key,Object.hasOwn(clashChoices,value)?value:'ask');

const skipLabels={upload:'Don’t upload this one',move:'Leave it where it is',restore:'Leave it in trash',rename:'Choose another name',create:'Choose another name'};
const lead={upload:'Uploading',move:'Moving',restore:'Restoring',rename:'Renaming',create:'Creating'};

// Asks about one clash. Resolves {choice, all, remember}, or null when the person cancels the whole action.
function ask({name,keepName,where,what,operation,replaceable,remaining}){
  const dialog=document.createElement('dialog');
  dialog.className='action-dialog library-clash';
  dialog.setAttribute('aria-labelledby','library-clash-title');
  const option=(value,label,note,extra='')=>`<button type="submit" class="library-clash-option" value="${value}" ${extra}><strong>${esc(label)}</strong><small>${esc(note)}</small></button>`;
  dialog.innerHTML=`<form method="dialog" class="stack">
    <h2 id="library-clash-title">“${esc(name)}” is already in ${esc(where)}</h2>
    <p class="muted">${esc(lead[operation]||'Adding')} would give ${esc(what)} the same name as one already there.</p>
    <div class="library-clash-options">
      ${option('keep','Keep both','Name it “'+keepName+'”.')}
      ${replaceable?option('replace','Replace','The one already there goes to trash, where it can be restored.'):''}
      ${option('skip','Skip',skipLabels[operation]||'Leave it out')}
    </div>
    ${remaining?`<label class="check-row"><input type="checkbox" name="all"> Do this for the other ${remaining===1?'conflict':remaining+' conflicts'}</label>`:''}
    <label class="check-row"><input type="checkbox" name="remember"> Don’t ask again</label>
    <small class="muted">You can change this later in Library settings.</small>
    <div class="form-actions"><button type="button" class="button outline" data-cancel>Cancel</button></div>
  </form>`;
  if(!replaceable)dialog.querySelector('.library-clash-options').insertAdjacentHTML('afterend','<small class="muted">Folders, and pictures that belong to a document, are never replaced.</small>');
  document.body.append(dialog);
  return new Promise(resolve=>{
    const form=dialog.querySelector('form');
    const finish=answer=>{
      if(!dialog.isConnected)return;
      if(dialog.open)dialog.close();
      dialog.remove();
      resolve(answer);
    };
    form.addEventListener('submit',event=>{
      event.preventDefault();
      const choice=event.submitter?.value;
      if(!choice)return;
      finish({choice,all:Boolean(form.elements.all?.checked),remember:form.elements.remember.checked});
    });
    dialog.querySelector('[data-cancel]').onclick=()=>finish(null);
    dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});
    dialog.addEventListener('close',()=>finish(null),{once:true});
    showDialog(dialog);
    dialog.querySelector('.library-clash-option').focus({preventScroll:true});
  });
}

// One resolver per action, so "Do this for the other conflicts" covers only that action.
// Resolves 'keep', 'replace' or 'skip', or null to cancel the action. A saved Replace falls back to asking where it cannot apply.
export function clashResolver(){
  let forAll=null;
  return async details=>{
    const usable=choice=>choice&&choice!=='ask'&&(choice!=='replace'||details.replaceable);
    if(usable(forAll))return forAll;
    const saved=clashPreference();
    if(usable(saved))return saved;
    const answer=await ask(details);
    if(!answer)return null;
    if(answer.remember)setClashPreference(answer.choice);
    if(answer.all)forAll=answer.choice;
    return answer.choice;
  };
}

export function librarySettingsDialog(host,done){
  const current=clashPreference();
  return formDialog(host,'Library settings',`<fieldset class="stack library-settings-choices"><legend>When a name is already used</legend>
    <p class="muted">For uploads, moves, restores, renames and new folders, when an item of the same type in that folder already has the name. Saved on this device.</p>
    ${Object.entries(clashChoices).map(([value,[label,note]])=>`<label class="check-row"><input type="radio" name="clash" value="${value}" ${value===current?'checked':''}>
      <span><strong>${esc(label)}</strong><br><small class="muted">${esc(note)}</small></span></label>`).join('')}
    </fieldset>`,form=>{setClashPreference(form.get('clash'));done?.(clashChoices[clashPreference()][0]);},{label:'Save',confirmDiscard:()=>true});
}
