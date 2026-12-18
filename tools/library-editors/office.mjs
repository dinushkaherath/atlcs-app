// Rebuilds public/vendor/office/doc.js, the Word writer used for Library exports: node office.mjs
import {build} from 'esbuild';
await build({stdin:{contents:`export {AlignmentType,BorderStyle,Document,ExternalHyperlink,Footer,FootnoteReferenceRun,Header,ImageRun,LevelFormat,Packer,PageNumber,Paragraph,ShadingType,Table,TableCell,TableRow,TextRun,WidthType} from 'docx';`,resolveDir:'.',loader:'js'},
  bundle:true,format:'esm',minify:true,outfile:'../../public/vendor/office/doc.js',legalComments:'none',define:{global:'globalThis','process.env.NODE_ENV':'"production"'},logLevel:'info'});
