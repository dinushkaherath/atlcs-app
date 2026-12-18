export const rsvpFieldTypes={
  text:'Short answer',
  paragraph:'Paragraph',
  phone:'Phone number',
  email:'Email address',
  number:'Numerals only',
  multiple_select:'Multiple select',
  multiple_choice:'Multiple choice',
  yes_no:'Yes or no',
  date:'Date'
};

export const hasCustomChoices=type=>type==='multiple_select'||type==='multiple_choice';
export const rsvpChoices=({type,options})=>type==='yes_no'?['Yes','No']:hasCustomChoices(type)?options:undefined;
export const rsvpOtherLimit=250;
