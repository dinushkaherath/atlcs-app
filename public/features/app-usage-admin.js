import {esc} from '../ui.js';

export function bindAppUsage(node){
  node.innerHTML='<h2>App usage</h2><label class="field">Period<select><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="90">Last 90 days</option></select></label><a class="button outline" data-export>Download CSV</a><p>Dates use UTC. Returning browsers visited on at least two days in the period. Shortcut views count each visible destination once per page visit. Completions count saved event RSVP forms.</p><p role="status"></p><div data-results></div>';
  const select=node.querySelector('select'),output=node.querySelector('[data-results]'),status=node.querySelector('[role=status]');
  let revision=0;
  async function load(){
    const id=++revision,url='/api/admin/app-usage?days='+select.value;
    node.querySelector('[data-export]').href=url+'&format=csv';
    output.replaceChildren();status.textContent='Loading usage…';
    try{
      const response=await fetch(url,{cache:'no-store'});
      if(!response.ok)throw new Error('Could not load the usage report.');
      const {rows,from,launches}=await response.json();
      if(id!==revision)return;
      status.textContent='Showing activity since '+from+' (UTC).';
      if(launches){
        const seconds=ms=>ms==null?'—':(ms/1000).toFixed(1)+' s';
        const section=document.createElement('details');section.open=true;
        section.innerHTML='<summary>Launch time</summary><p class="muted">Time from opening the app to its first page. Saved copy: opened from the copy kept on the device. Downloaded: a first visit, or after the browser cleared it. 3 in 4 and 9 in 10 launches were at least this fast.</p><div style="overflow-x:auto"><table><thead><tr>'+
          ['Opened from','Launches','Typical (median)','3 in 4','9 in 10'].map(s=>'<th scope="col">'+s+'</th>').join('')+'</tr></thead><tbody>'+
          [['cached','Saved copy'],['first','Downloaded']].map(([kind,label])=>{const l=launches[kind];return '<tr><th scope="row">'+label+'</th><td>'+l.count+'</td><td>'+seconds(l.median)+'</td><td>'+seconds(l.p75)+'</td><td>'+seconds(l.p90)+'</td></tr>';}).join('')+
          '</tbody></table></div>';
        output.append(section);
      }
      for(const group of new Set(rows.map(row=>row.group))){
        const section=document.createElement('details');
        const entries=rows.filter(row=>row.group===group).sort((a,b)=>b.visits-a.visits);
        section.innerHTML='<summary>'+esc(group)+'</summary><div style="overflow-x:auto"><table><thead><tr>'+['Page or tool','Visits','Browsers','Returning browsers','Shortcut views','Shortcut clicks','Completions'].map(s=>'<th scope="col">'+s+'</th>').join('')+'</tr></thead><tbody>'+entries.map(r=>'<tr><th scope="row">'+esc(r.label)+'</th>'+[r.visits,r.browsers,r.returning,r.shown,r.opened,r.completed].map(v=>'<td>'+esc(String(v))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
        output.append(section);
      }
    }catch(error){if(id===revision)status.textContent=error.message;}
  }
  select.onchange=load;
  return load;
}
