export const ebookVolumes=[1,2,3].map(volume=>({
  id:'basic-elements-'+volume,
  title:'Basic Elements of the Christian Life, Volume '+volume,
  source:'Bibles for America',
  publisher:'https://biblesforamerica.org/books'
}));
export const ebookBooklets=[
  {id:'himself',title:'Himself',source:'A. B. Simpson',pdf:'/assets/ebooks/himself.pdf'},
  ...[
    ['praising','Praising','Praising'],
    ['the-god-of-resurrection','The God of Resurrection','TheGodOfResurrection'],
    ['a-god-who-hides-himself','A God Who Hides Himself','AGodWhoHidesHimself'],
    ['deep-calls-unto-deep','Deep Calls Unto Deep','DeepCallsUntoDeep']
  ].map(([id,title,file])=>({id,title,source:'Living Stream Ministry',publisher:'https://www.lsm.org/booklets/#'+file}))
];
