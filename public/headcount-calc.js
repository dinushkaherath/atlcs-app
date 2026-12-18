// Upper Room headcount: groups, totals and weekly series, shared by the app and the Worker
// so the roll call, statistics and CSV always agree with each other (and with the old sheet).

export const headcountGroups=[
  {key:'gt',label:'GT',short:'GT'},
  {key:'college',label:'Other college-age',short:'Other college'},
  {key:'team',label:'Team',short:'Team'},
  {key:'community',label:'Community Saints',short:'Community'}
];
export const headcountGroupKeys=headcountGroups.map(group=>group.key);
export const headcountGenders=[{key:'brother',label:'Brothers',one:'Brother'},{key:'sister',label:'Sisters',one:'Sister'}];
export const headcountGroupLabel=key=>headcountGroups.find(group=>group.key===key)?.label??'Guests';

// The school year starts on August 1 (team time zone); 2026 means the 2026–27 school year.
const yearParts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'numeric'});
export function schoolYear(ms){
  const parts=Object.fromEntries(yearParts.formatToParts(new Date(ms)).map(part=>[part.type,part.value]));
  return Number(parts.month)>=8?Number(parts.year):Number(parts.year)-1;
}
export const schoolYearLabel=year=>year+'–'+String((year+1)%100).padStart(2,'0');
export const isNewIn=(person,year)=>person.newYear!=null&&Number(person.newYear)===year;

const empty=()=>({brother:0,sister:0,total:0});
function add(cell,gender){
  if(gender==='brother'||gender==='sister')cell[gender]++;
  cell.total++;
}

// people: [{group, gender, newYear, status}] for one occurrence. `year` is that occurrence's school year.
// Guests (walk-ins and anyone not on a list) are reported but, as in the sheet, not part of Total.
export function headcountTotals(people,year){
  const present={gtNew:empty(),guests:empty()},possible={};
  for(const key of headcountGroupKeys){present[key]=empty();possible[key]=empty();}
  for(const person of people){
    const listed=headcountGroupKeys.includes(person.group);
    if(listed)add(possible[person.group],person.gender);
    if(person.status!=='present')continue;
    if(!listed){add(present.guests,person.gender);continue;}
    add(present[person.group],person.gender);
    if(person.group==='gt'&&isNewIn(person,year))add(present.gtNew,person.gender);
  }
  const sum=keys=>{const cell=empty();for(const key of keys)for(const field of ['brother','sister','total'])cell[field]+=present[key][field];return cell;};
  const collegeTotal=sum(['gt','college']),total=sum(headcountGroupKeys);
  const possibleTotal=empty();
  for(const key of headcountGroupKeys)for(const field of ['brother','sister','total'])possibleTotal[field]+=possible[key][field];
  return {...present,collegeTotal,total,possible,possibleTotal,gtShare:total.total?present.gt.total/total.total:0};
}

// The sheet's Overview columns, in order.
export const headcountColumns=[
  {key:'gtNewBrother',label:'New GT Brothers',pick:t=>t.gtNew.brother},
  {key:'gtNewSister',label:'New GT Sisters',pick:t=>t.gtNew.sister},
  {key:'gtBrother',label:'GT Brothers',pick:t=>t.gt.brother,chart:true},
  {key:'gtSister',label:'GT Sisters',pick:t=>t.gt.sister,chart:true},
  {key:'collegeBrother',label:'Other College B',pick:t=>t.college.brother,chart:true},
  {key:'collegeSister',label:'Other College S',pick:t=>t.college.sister,chart:true},
  {key:'communityBrother',label:'Community B',pick:t=>t.community.brother,chart:true},
  {key:'communitySister',label:'Community S',pick:t=>t.community.sister,chart:true},
  {key:'teamBrother',label:'Team B',pick:t=>t.team.brother,chart:true},
  {key:'teamSister',label:'Team S',pick:t=>t.team.sister,chart:true},
  {key:'total',label:'Total',pick:t=>t.total.total}
];

// occurrences: [{id, starts}]; attendees: [{eventId, group, gender, newYear, status}].
// Only occurrences with any marked attendance count, like breaks in the sheet.
export function headcountSeries(occurrences,attendees){
  const byEvent=new Map(occurrences.map(occurrence=>[occurrence.id,[]]));
  for(const person of attendees)byEvent.get(person.eventId)?.push(person);
  const weeks=occurrences.filter(occurrence=>byEvent.get(occurrence.id).some(person=>person.status==='present'))
    .map(occurrence=>{
      const totals=headcountTotals(byEvent.get(occurrence.id),schoolYear(occurrence.starts));
      return {id:occurrence.id,starts:occurrence.starts,totals,values:headcountColumns.map(column=>column.pick(totals))};
    });
  const highest=headcountColumns.map((_,index)=>weeks.length?Math.max(...weeks.map(week=>week.values[index])):0);
  const average=headcountColumns.map((_,index)=>weeks.length?Math.round(weeks.reduce((sum,week)=>sum+week.values[index],0)/weeks.length):0);
  return {weeks,highest,average};
}
