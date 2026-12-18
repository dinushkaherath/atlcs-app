import {api} from '../api.js';
import {empty,esc,heading,linkButton,reloadAccount} from '../ui.js';
import {addDays,clock} from '../staff-calc.js';
import {profileAccount} from './account.js';
import {jsonRequest} from './forms.js';

function dateLabel(date){
  return new Intl.DateTimeFormat('en-US',{dateStyle:'long',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'));
}

function appointmentCard(entry){
  const date=addDays(entry.date,Math.floor(entry.start_minute/1440));
  const original=dateLabel(date)+' · '+clock(entry.start_minute)+' – '+clock(entry.end_minute);
  let schedule=original;
  if(entry.rescheduled_at){
    const [day,time]=entry.rescheduled_at.split('T'),[hours,minutes]=time.split(':').map(Number);
    schedule=dateLabel(day)+' · '+clock(hours*60+minutes);
  }
  const status={present:'Present',canceled:'Canceled',rescheduled:'Rescheduled'}[entry.attendance];
  return `<article class="panel"><h2>Appointment with ${esc(entry.staff_name)}</h2><p>${esc(schedule)} (Atlanta)</p>
    ${status?`<p>${status}</p>`:''}${entry.rescheduled_at?`<small>Originally ${esc(original)} (Atlanta)</small>`:''}</article>`;
}

export async function renderAppointments(view,token){
  view.innerHTML=heading('My appointments')+'<section class="stack" data-appointments role="region" aria-label="Appointments"><p role="status">Loading appointments…</p></section>';
  const slot=view.querySelector('[data-appointments]');
  try{
    const {appointments}=await api('appointments');
    if(!slot.isConnected)return;
    if(token){
      const {email}=await api('profile');
      if(!slot.isConnected)return;
      slot.innerHTML='<div class="panel stack"><h2>Appointment invitation</h2><p>Add this appointment to '+esc(email)+'.</p><button class="button primary" type="button">Accept invitation</button><p role="status"></p></div>'+linkButton('My appointments','#appointments');
      const accept=slot.querySelector('button');
      accept.onclick=async()=>{
        accept.disabled=true;
        try{
          await api('appointments/accept',jsonRequest('POST',{token}));
          if(slot.isConnected)location.replace('#appointments');
        }catch(error){slot.querySelector('[role=status]').textContent=error.message;accept.disabled=false;}
      };
    }else slot.innerHTML=appointments.length?appointments.map(appointmentCard).join(''):empty('Your shared appointments will appear here.');
  }catch(error){
    if(!slot.isConnected)return;
    if(error.status!==401){slot.textContent=error.message;return;}
    slot.innerHTML='<p>Create an ATLCS account or sign in with the email you gave staff to view your appointments.</p><div class="panel" data-access></div>';
    const target=slot.querySelector('[data-access]');
    profileAccount(target,{name:''},reloadAccount);
    if(token)target.querySelector('[data-mode=register]').click();
  }
}
