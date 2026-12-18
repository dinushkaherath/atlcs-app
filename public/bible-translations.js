export const bibleTranslations={
  rcv:'Recovery Version',
  niv:'New International Version',
  esv:'English Standard Version',
  csb:'Christian Standard Bible',
  asv:'American Standard Version',
  nasb:'New American Standard Bible',
  ylt:'Young’s Literal Translation',
  nlt:'New Living Translation',
  kjv:'King James Version',
  nkjv:'New King James Version'
};

export const bibleTranslationAbbreviation=code=>({rcv:'RcV',nasb:'NAS',nkjv:'NKJ'})[code]??code.toUpperCase();

export const bibleBookPath=(translation,book)=>translation==='rcv'?'assets/rcv/'+book+'.json':
  'assets/bible/'+translation+'/'+book+'.json';
