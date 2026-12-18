// Standard setup from docs/staff-portal/timesheet-prototype.html.
const DEF_CATS=[
  ['TP','Ministry / Truth Pursuit','serving','#1971c2',8],
  ['CM','Coordination and Corporate Prayer','serving','#7048e8',2.75],
  ['MR','Morning Revival','dlp','#e8590c',2],
  ['PP','Personal Prayer','dlp','#c2255c',2],
  ['BR','Bible Reading','dlp','#2f9e44',2],
  ['MNR','Ministry Reading','dlp','#f08c00',2],
  ['GOS','Gospel','serving','#0c8599',4],
  ['SHP','Shepherding','serving','#5c7cfa',12],
  ['APT','Appointment','serving','#5c7cfa',0],
  ['FA','Flex Spiritual Activities','serving','#a61e4d',1.25],
  ['CLA','Regular Church Life Activities','church','#099268',4.5],
  ['PA','Personal Activities','personal','#9c36b5',0],
  ['EX','Exercise','personal','#495057',0]];
const DEF_TPL=[
  ['Morning revival','MR','0123456','7:00',.25],
  ['NT reading','BR','0123456','7:15',.25],
  ['Exercise','EX','0123456','7:30',.25],
  ['Corporate enjoyment','CM','12345','8:30',.5],
  ['Prep prophecy','FA','6','8:30',1],
  ['Coordination','CM','1234','9:00',.75],
  ['Truth presentation','TP','5','9:00',.5],
  ['Southeast prayer call','CM','5','9:30',1.25],
  ['Personal truth pursuit','TP','1234','9:45',1.25],
  ["Lord's Day meetings",'CLA','0','10:00',2],
  ['Deep dive / workshop','TP','5','10:45',1.25],
  ['Campus gospel: tabling, preaching','GOS','1234','11:00',1],
  ['Appointments / Bible studies','SHP','1234','12:00',3],
  ['Appointments / Bible studies','SHP','5','12:00',3],
  ['Ministry reading','MNR','0123456','15:30',.5],
  ['Personal prayer','PP','0123456','16:00',.25],
  ['Ministry meeting','TP','0','17:00',1.5],
  ['Upper Room','SHP','2','17:00',4],
  ['Small group meeting','CLA','1','18:30',2.5],
  ["Young people's meeting",'FA','6','19:00',2.5],
  ['Prayer meeting','CLA','3','19:30',1],
  ['Schedule review','FA','0','21:00',.5],
  ['OT reading','BR','0123456','21:45',.25]];
export const standardCategories=DEF_CATS.map(([code,name,group_name,color,min_hours],position)=>({
  code,name,group_name,color,min_hours,counts_serving:Number(group_name!=='personal'),position
}));
export const standardSchedule=DEF_TPL.map(([title,code,days,time,hours])=>{
  const [hour,minute]=time.split(':').map(Number),start=hour*60+minute;
  return {title,code,days:[...days].map(Number),start_minute:start,end_minute:start+hours*60};
});
