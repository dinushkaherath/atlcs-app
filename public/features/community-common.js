import {api,saveOfflineConversation} from '../api.js';

export const post=data=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
export function errorIn(el,error){if(el.isConnected)el.textContent=error.message;}


// A request can finish after navigation. New access controls wait for that
// same submission before reading the current account's status.
let submission;
export async function communityRequestStatus(send=false) {
  if(submission)return submission;
  if(!send)return api('community-request');
  submission=api('community-request',post({})).then(async result=>{
    await saveOfflineConversation('community-request',result);
    return result;
  }).finally(()=>{submission=undefined;});
  return submission;
}

export function bindCommunityAccess(container,{requestMessage,approved=false,onApproved}={}) {
  const message=container.querySelector('[data-access-state]');
  const request=container.querySelector('[data-access-request]');
  const refresh=container.querySelector('[data-access-refresh]');
  async function update(send=false) {
    request.disabled=refresh.disabled=true;
    if(send)message.textContent='Submitting your request…';
    try {
      const {status}=approved?{status:'approved'}:await communityRequestStatus(send);
      message.textContent=status==='approved'?'You have community access.':status==='pending'?'Request submitted. An ACS administrator will review it.':requestMessage;
      request.hidden=status!=='not_requested';
      refresh.hidden=status!=='pending'&&!(status==='approved'&&onApproved);
      refresh.textContent=status==='approved'&&onApproved?'Open page':'Check status';
    } catch(error) {
      message.textContent=error.message;
      request.hidden=true;
      refresh.hidden=false;
    } finally {
      request.disabled=refresh.disabled=false;
    }
  }
  request.onclick=()=>update(true);
  refresh.onclick=()=>refresh.textContent==='Open page'&&onApproved?onApproved():update();
  return update();
}
