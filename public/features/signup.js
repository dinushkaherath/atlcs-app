// Sign-up as an interest form. Creating an account is optional and needs a verified email.
import {api} from '../api.js';
import {addPasswordToggle,esc} from '../ui.js';
import {jsonRequest,protectInput} from './forms.js';

export const campusLabels={gt:'GT',gsu:'GSU',emory:'Emory',other:'Other'};
export const levelLabels={undergrad:'Undergrad',masters:"Master's",phd:'PhD',other:'Other'};
export const interestLabels={
  one_on_one:'One-on-one Bible study',club_meeting:'Weekly club meeting and dinner',sunday_worship:'Sunday worship / church life',
  events:'Events and retreats',community:'Making friends / community',prayer:'Prayer',serving:'Serving / volunteering',exploring:'Just exploring'
};

function atlantaDate(now){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'numeric'})
    .formatToParts(now).map(part=>[part.type,part.value]));
  return {year:Number(parts.year),month:Number(parts.month)};
}
// The graduation year of this school year's freshmen. The school year turns over on August 1.
export function defaultClassYear(now=Date.now()){
  const {year,month}=atlantaDate(now);
  return month>=8?year+4:year+3;
}
export function classYearChoices(now=Date.now()){
  const {year}=atlantaDate(now);
  return Array.from({length:8},(_,index)=>year+index);
}

const option=(value,label,selected)=>`<option value="${esc(value)}"${String(value)===String(selected)?' selected':''}>${esc(label)}</option>`;

export function renderSignup(target,{name='',onSignIn,onAccountCreated}={}){
  const defaultYear=defaultClassYear();
  const words=String(name).trim().split(/\s+/).filter(Boolean);
  const first=words.length>1?words.slice(0,-1).join(' '):words.join(''),last=words.length>1?words.at(-1):'';
  target.innerHTML=`<form class="account-form signup-form" novalidate>
    <div class="signup-names">
      <label class="field"><span>First name</span><input name="firstName" required maxlength="40" autocomplete="given-name" value="${esc(first)}"></label>
      <label class="field"><span>Last name</span><input name="lastName" required maxlength="40" autocomplete="family-name" value="${esc(last)}"></label>
    </div>
    <label class="field"><span>Email address</span><input name="email" type="email" required maxlength="254" autocomplete="email"></label>
    <label class="field"><span>Phone (optional)</span><input name="phone" type="tel" maxlength="30" autocomplete="tel"></label>
    <fieldset class="signup-choice"><legend>Are you a college student?</legend>
      <label class="check-label"><input type="radio" name="isStudent" value="yes" required> Yes</label>
      <label class="check-label"><input type="radio" name="isStudent" value="no" required> No</label>
    </fieldset>
    <div class="account-form" data-student hidden>
      <label class="field"><span>Campus</span><select name="campus" required disabled>${Object.entries(campusLabels).map(([key,label])=>option(key,label,'gt')).join('')}</select></label>
      <label class="field" data-campus-other hidden><span>Which school?</span><input name="campusOther" maxlength="100" required disabled></label>
      <label class="field"><span>Level</span><select name="level" required disabled>${Object.entries(levelLabels).map(([key,label])=>option(key,label,'undergrad')).join('')}</select></label>
      <label class="field"><span>Expected graduation year</span><select name="classYear" required disabled>${classYearChoices().map(year=>option(year,String(year),defaultYear)).join('')}</select></label>
    </div>
    <div class="account-form" data-nonstudent hidden>
      <label class="field"><span>Profession</span><input name="profession" maxlength="100" required disabled placeholder="For example: nurse, engineer, retired"></label>
    </div>
    <fieldset class="signup-choice"><legend>What are you interested in or looking for?</legend>
      ${Object.entries(interestLabels).map(([key,label])=>`<label class="check-label"><input type="checkbox" name="interests" value="${key}"> ${esc(label)}</label>`).join('')}
    </fieldset>
    <div><label class="check-label"><input type="checkbox" name="createAccount" checked> Create an atlcs.app account for me (I'll verify my email)</label>
      <p class="muted">With an account you can see events, announcements and more. Uncheck to just send your info.</p></div>
    <button type="submit" class="button primary">Sign up</button><p role="status"></p></form>`;
  const form=target.querySelector('form'),status=form.querySelector('[role=status]'),submit=form.querySelector('[type=submit]');
  const student=form.querySelector('[data-student]'),nonstudent=form.querySelector('[data-nonstudent]'),other=form.querySelector('[data-campus-other]');
  let touched=false,done=false;
  form.addEventListener('input',()=>{touched=true;});
  protectInput(form,{changed:()=>touched&&!done});
  const show=(block,visible)=>{block.hidden=!visible;block.querySelectorAll('input,select').forEach(field=>{field.disabled=!visible;});};
  function sync(){
    const value=form.elements.isStudent.value;
    show(student,value==='yes');show(nonstudent,value==='no');
    const otherCampus=value==='yes'&&form.elements.campus.value==='other';
    other.hidden=!otherCampus;form.elements.campusOther.disabled=!otherCampus;
    submit.textContent=form.elements.createAccount.checked?'Sign up':'Send';
  }
  form.addEventListener('change',sync);sync();

  let busy=false;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(busy)return;
    if(!form.reportValidity())return;
    const data=new FormData(form),isStudent=data.get('isStudent')==='yes',createAccount=data.has('createAccount');
    const body={firstName:data.get('firstName'),lastName:data.get('lastName'),email:data.get('email'),phone:data.get('phone'),isStudent,interests:data.getAll('interests'),createAccount};
    if(isStudent)Object.assign(body,{campus:data.get('campus'),campusOther:data.get('campusOther')??'',level:data.get('level'),classYear:Number(data.get('classYear'))});
    else body.profession=data.get('profession');
    busy=submit.disabled=true;status.textContent='Sending…';
    try{
      const result=await api('auth/interest',jsonRequest('POST',body));
      done=true;
      if(result.accountExists)return existingAccount(body.email);
      if(!createAccount)return thanks();
      codeStep(body.email,result.verification);
    }catch(error){status.textContent=error.message;}
    finally{busy=submit.disabled=false;}
  });

  function thanks(){
    target.innerHTML='<div class="panel stack" role="status"><h3>Thanks!</h3><p>We got your info. Someone from our team will reach out.</p></div>';
  }
  function existingAccount(email){
    target.innerHTML='<div class="panel stack" role="status"><h3>You already have an account</h3><p>Thanks, we saved your answers. <strong>'+esc(email)+
      '</strong> already has an atlcs.app account, so sign in instead.</p><div class="form-actions"><button type="button" class="button primary">Sign in</button>'+
      '<a class="button outline" href="#reset-password">Forgot password?</a></div></div>';
    target.querySelector('button').onclick=()=>onSignIn?.(email);
  }
  function codeStep(email,verification){
    target.innerHTML=`<form class="account-form" novalidate><h3>Check your email</h3>
      <p>We sent a six-digit code to <strong>${esc(email)}</strong>. Check your spam folder too. The code works for 15 minutes.</p>
      <label class="field"><span>Six-digit code</span><input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code"></label>
      <div class="form-actions"><button type="submit" class="button primary">Verify</button><button type="button" class="button outline" data-resend>Resend code</button></div>
      <p role="status"></p></form>`;
    const step=target.querySelector('form'),code=step.elements.code,stepStatus=step.querySelector('[role=status]');
    const resend=step.querySelector('[data-resend]'),verify=step.querySelector('[type=submit]');
    let timer;
    const wait=seconds=>{
      clearInterval(timer);let left=seconds;resend.disabled=true;
      const tick=()=>{if(!resend.isConnected){clearInterval(timer);return;}
        if(left<=0){clearInterval(timer);resend.disabled=false;resend.textContent='Resend code';return;}
        resend.textContent='Resend code ('+left--+'s)';};
      tick();timer=setInterval(tick,1000);
    };
    wait(verification?.retryAfter??60);
    code.focus();
    resend.onclick=async()=>{
      resend.disabled=true;stepStatus.textContent='Sending a new code…';
      try{const result=await api('auth/resend-signup-code',jsonRequest('POST',{email}));
        if(result.accountExists){existingAccount(email);return;}
        stepStatus.textContent=result.verification.sent?'We sent a new code.':'A code was sent recently. Try again in a moment.';
        wait(result.verification.retryAfter);
      }catch(error){stepStatus.textContent=error.message;resend.disabled=false;}
    };
    step.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!step.reportValidity())return;
      verify.disabled=true;stepStatus.textContent='Checking…';
      try{await api('auth/verify-signup',jsonRequest('POST',{email,code:code.value}));clearInterval(timer);passwordStep(email,code.value);}
      catch(error){stepStatus.textContent=error.message;verify.disabled=false;}
    });
  }
  function passwordStep(email,code){
    target.innerHTML=`<form class="account-form"><h3>Choose a password</h3><p>Your email is verified. Choose a password for <strong>${esc(email)}</strong>.</p>
      <input type="email" name="username" value="${esc(email)}" autocomplete="username" hidden>
      <label class="field"><span>Password</span><input name="password" type="password" required minlength="12" maxlength="128" autocomplete="new-password"></label>
      <p class="muted">Use at least 12 characters.</p>
      <button type="submit" class="button primary">Create account</button><p role="status"></p></form>`;
    const step=target.querySelector('form'),stepStatus=step.querySelector('[role=status]'),create=step.querySelector('[type=submit]');
    addPasswordToggle(step.elements.password,'password');
    step.elements.password.focus();
    step.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!step.reportValidity())return;
      create.disabled=true;stepStatus.textContent='Creating your account…';
      try{
        await api('auth/complete-signup',jsonRequest('POST',{email,code,password:step.elements.password.value}));
        stepStatus.textContent='Opening your account…';
        onAccountCreated?.(email);
      }catch(error){
        stepStatus.textContent=error.message;create.disabled=false;
        if(error.status===410)stepStatus.textContent+=' Use “Forgot password?” with this email, or fill out the form again.';
      }
    });
  }
  return form;
}
