// Staff list of interest-form sign-ups (#team/students/signups).
import {api} from '../api.js';
import {empty,esc,icon,linkButton} from '../ui.js';
import {jsonRequest} from './forms.js';
import {button,redrawStaff,staffDataChanged,watchStaff} from './staff-ui.js';
import {campusLabels,interestLabels,levelLabels} from './signup.js';

const when=value=>new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium'}).format(value);
// Matches the default campus list in the staff Students settings.
const directoryCampus={gt:'gt',gsu:'gsu',emory:'emory',other:'other school'};

export const signupSummary=signup=>signup.is_student?
  [signup.campus==='other'?signup.campus_other||'Other school':campusLabels[signup.campus],levelLabels[signup.level],signup.class_year&&'Class of '+signup.class_year].filter(Boolean).join(' · '):
  'Not a student · '+signup.profession;
const accountLabel=signup=>signup.account_id?'Has an account':signup.wants_account?'Asked for an account (not verified yet)':'Interest only';
export const directoryClassYear=signup=>signup.is_student&&signup.class_year?String(signup.class_year)+(signup.level&&signup.level!=='undergrad'?' ('+levelLabels[signup.level]+')':''):'';

export async function renderSignups(content,{title,alive,directory,signal}){
  let showAll=false,list=[],campuses=[],loaded=false,saving=0;
  const status=message=>{const element=content.querySelector('[data-signup-status]');if(element)element.textContent=message;};
  async function load(canApply){
    try{
      const [data,options]=await Promise.all([api('staff/signups',{signal}),api('staff/options',{signal})]);
      if(!alive()||canApply&&!canApply())return;
      const nextCampuses=options.options.filter(option=>option.kind==='campus'&&!option.retired_at);
      if(loaded&&canApply&&!staffDataChanged([list,campuses],[data.signups,nextCampuses]))return;
      list=data.signups;campuses=nextCampuses;loaded=true;
      if(canApply)redrawStaff(content,render);
      else render();
    }catch(error){
      if(alive()&&(!canApply||canApply()&&[401,403].includes(error.status))){
        loaded=false;list=[];campuses=[];
        content.innerHTML=title()+empty(error.message,linkButton('Student directory',directory));
      }
    }
  }
  const campusId=signup=>{
    const label=signup.is_student?directoryCampus[signup.campus]:'not in school';
    return campuses.find(option=>option.label.trim().toLowerCase()===label)?.id??'';
  };
  function card(signup){
    const interests=signup.interests.map(key=>interestLabels[key]).filter(Boolean);
    return `<li class="staff-note-card" data-signup="${esc(signup.id)}">
      <div class="staff-row staff-between"><strong>${esc(signup.name)}</strong><small>${when(signup.created_at)}</small></div>
      <span>${esc(signupSummary(signup))}</span>
      <small><a href="mailto:${esc(signup.email)}">${esc(signup.email)}</a>${signup.phone?` · <a href="tel:${esc(signup.phone)}">${esc(signup.phone)}</a>`:''}</small>
      ${interests.length?`<small>Interested in: ${esc(interests.join(', '))}</small>`:''}
      <small>${esc(accountLabel(signup))}${signup.followed_up_at?` · Followed up ${when(signup.followed_up_at)}${signup.followed_up_by?' by '+esc(signup.followed_up_by):''}`:''}</small>
      <div class="staff-row">${signup.student_id?linkButton('Open student',directory+'/'+signup.student_id):button('Add to directory','signup-add',`data-id="${esc(signup.id)}"`)}
        ${button(signup.followed_up_at?'Mark not followed up':'Mark followed up','signup-follow',`data-id="${esc(signup.id)}"`,signup.followed_up_at?'outline':'primary')}</div>
      <div data-signup-matches></div></li>`;
  }
  function render(){
    const shown=showAll?list:list.filter(signup=>!signup.followed_up_at);
    content.innerHTML=title()+`<a class="staff-archive-back" href="${directory}">${icon('back')}Student directory</a>
      <section class="staff-section"><div class="staff-row staff-between"><h2>Sign-ups</h2>
        <fieldset class="staff-directory-status"><legend>Show</legend>
          ${[['new','Not followed up'],['all','All']].map(([value,label])=>`<label><input type="radio" name="signup-filter" value="${value}" ${(value==='all')===showAll?'checked':''}><span>${label}</span></label>`).join('')}
        </fieldset></div>
        <p class="muted">People who filled out the sign-up form. Add them to the student directory or mark them followed up.</p>
        <p role="status" data-signup-status></p>
        ${shown.length?`<ul class="staff-student-activity">${shown.map(card).join('')}</ul>`:`<p class="muted">${showAll?'No sign-ups yet.':'Everyone has been followed up.'}</p>`}</section>`;
  }
  async function update(signup,changes){
    const result=await api('staff/signups/'+signup.id,jsonRequest('PUT',{revision:signup.revision,...changes}));
    Object.assign(signup,changes.followedUp===undefined?{}:{followed_up_at:changes.followedUp?Date.now():null},
      changes.studentId===undefined?{}:{student_id:changes.studentId},{revision:result.revision});
  }
  content.addEventListener('change',event=>{
    if(event.target.name!=='signup-filter')return;
    showAll=event.target.value==='all';render();
  },{signal});
  content.addEventListener('click',async event=>{
    const target=event.target.closest('[data-act^="signup-"]');
    if(!target)return;
    const signup=list.find(item=>item.id===target.dataset.id);
    if(!signup)return;
    saving++;
    target.disabled=true;status('');
    try{
      if(target.dataset.act==='signup-follow'){
        await update(signup,{followedUp:!signup.followed_up_at});
        if(signup.followed_up_at)signup.followed_up_by='';
        render();
      }else if(target.dataset.act==='signup-add'){
        try{
          const created=await api('staff/students',jsonRequest('POST',{revision:0,name:signup.name,email:signup.email,phone:signup.phone||null,
            campus:campusId(signup)||null,class_year:directoryClassYear(signup),account_id:signup.account_id||null}));
          await update(signup,{studentId:created.id});
          render();status(signup.name+' was added to the student directory.');
        }catch(error){
          const matches=error.status===409?error.current?.matches:null;
          if(!matches?.length)throw error;
          const slot=content.querySelector(`[data-signup="${CSS.escape(signup.id)}"] [data-signup-matches]`);
          slot.innerHTML='<p>This person may already be in the directory:</p>'+matches.map(match=>`<div class="staff-row">${linkButton(match.name,directory+'/'+match.id)}
            ${button('Link to this student','signup-link',`data-id="${esc(signup.id)}" data-student="${esc(match.id)}"`)}</div>`).join('');
          target.disabled=false;
        }
      }else if(target.dataset.act==='signup-link'){
        await update(signup,{studentId:target.dataset.student});
        render();status('Linked to the existing student.');
      }
    }catch(error){status(error.message);target.disabled=false;}
    finally{saving--;}
  },{signal});
  await load();
  watchStaff(content,{active:alive,signal,ready:()=>!saving&&!content.querySelector('[data-signup-matches]:not(:empty)')},load);
}
