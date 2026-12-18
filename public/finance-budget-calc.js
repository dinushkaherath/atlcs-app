export const maxBudgetTeamSize=1000;
export const budgetCalculations=[
  ['fixed','Fixed amount'],
  ['team','Per person · full team'],
  ['custom','Per person · custom count'],
  ['students','Per student'],
  ['mixed','Team and students']
];

export function budgetQuantity(line,teamSize){
  return line.calculation==='team'||(line.calculation==='mixed'&&line.quantity==null)?teamSize:line.quantity;
}

export function budgetAmount(line,teamSize){
  if(line.calculation==='fixed'||!line.calculation)return line.amount_cents;
  const quantity=budgetQuantity(line,teamSize);
  const team=line.unit_cents==null||quantity==null?null:line.unit_cents*quantity;
  const students=line.student_unit_cents==null||line.student_count==null?null:line.student_unit_cents*line.student_count;
  if(line.calculation==='students')return students;
  if(line.calculation==='mixed')return team==null||students==null?null:team+students;
  return team;
}

export const maxBudgetBulkLines=250;
export const budgetBulkFields=[
  ['kind','Type','kind'],
  ['area','Work area','text',80],
  ['category','Category','text',120],
  ['account_code','Account code','text',16],
  ['period','Season','text',60],
  ['quarter','Quarter','quarter'],
  ['calculation','Calculation','calculation'],
  ['unit_cents','Unit cost (USD)','money'],
  ['quantity','Participant count or quantity','count'],
  ['student_count','Student participants','count'],
  ['student_unit_cents','Cost per student (USD)','money'],
  ['amount_cents','Fixed amount (USD)','money'],
  ['notes','Notes','notes']
];
