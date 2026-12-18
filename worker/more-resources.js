import {canonicalGlimmerRoute} from '../public/announcement-links.js';
import {RequestError} from './common.js';
import {groupId,json,payload} from './http.js';
import {requireManagement} from './roles.js';

async function settings(db){
  const {revision,links}=await db.prepare('SELECT revision,links FROM more_resources WHERE id=1').first();
  return {revision,links:JSON.parse(links).map(link=>({...link,href:canonicalGlimmerRoute(link.href)}))};
}

export async function publicMoreResources(db){
  const {revision,links}=await settings(db);
  return json({revision,links:links.flatMap((link,savedIndex)=>link.visible===false?[]:[{...link,savedIndex}])});
}

function resourceLink(item,index){
  const invalid=()=>new RequestError('Enter a title and a valid HTTPS URL or ACS link for resource '+(index+1)+'.');
  if(!item||typeof item.title!=='string'||typeof item.href!=='string'||typeof item.description!=='string')throw invalid();
  const title=item.title.trim(),href=canonicalGlimmerRoute(item.href.trim()),description=item.description.trim();
  if(item.visible!==undefined&&typeof item.visible!=='boolean')throw new RequestError('Choose whether to show resource '+(index+1)+'.');
  if(item.section!==undefined&&(typeof item.section!=='string'||item.section.trim().length>60))throw new RequestError('Enter a section name of up to 60 characters.');
  const section=item.section?.trim()?{section:item.section.trim()}:{};
  const visibility=item.visible===false?{visible:false}:{};
  if(!title||title.length>100||href.length>1800||description.length>240)throw invalid();
  if(/^#[a-z][a-z0-9-]*(?:\/[a-zA-Z0-9._~%-]+)*$/.test(href))return {title,href,description,...visibility,...section};
  const url=URL.canParse(href)?new URL(href):null;
  if(url?.protocol!=='https:'||url.username||url.password||url.href.length>1800)throw invalid();
  return {title,href:url.href,description,...visibility,...section};
}

export async function manageMoreResources(request,db,identity){
  requireManagement(identity,'resources');
  if(request.method==='GET')return json(await settings(db));
  if(request.method!=='PUT')throw new RequestError('Invalid method.',405);
  const {links,revision}=await payload(request,400_000);
  if(!Array.isArray(links)||links.length>35||!(revision==='initial'||typeof revision==='string'&&groupId.test(revision))){
    throw new RequestError('Provide up to 35 resources with a valid revision.');
  }
  const entries=links.map(resourceLink),next=crypto.randomUUID();
  if(links.some(link=>link.section===undefined)&&(await settings(db)).links.some(link=>link.section)){
    throw new RequestError('Update ACS before editing a list with custom sections.',409);
  }
  if(links.some(link=>link.visible===undefined)&&(await settings(db)).links.some(link=>link.visible===false)){
    throw new RequestError('Update ACS before editing a list with hidden resources.',409);
  }
  const result=await db.prepare(`UPDATE more_resources SET links=?,revision=? WHERE id=1 AND revision=?
    AND EXISTS (SELECT 1 FROM account_sessions JOIN application_roles USING(user_id) WHERE token_hash=? AND user_id=? AND expires>? AND role IN ('administrator','resources_manager'))`)
    .bind(JSON.stringify(entries),next,revision,identity.tokenHash,identity.userId,Date.now()).run();
  if(!result.meta.changes){
    if((await settings(db)).revision!==revision)throw new RequestError('More resources changed. Reload the list before saving again.',409);
    throw new RequestError('You no longer have permission to manage More resources.',403);
  }
  return json({revision:next,links:entries});
}
