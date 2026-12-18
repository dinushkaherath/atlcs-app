import {esc} from '../ui.js';

// Open a tab for printing during the click, before anything slow, or pop-up blockers stop it.
// library-export.js fills it in.
export function openPrintTab(name){
  const tab=window.open('','_blank');
  if(!tab)throw new Error('Allow pop-ups for atlcs.app to print, or download a copy from the File menu.');
  tab.document.write('<!doctype html><title>Preparing to print</title><p style="font:16px system-ui;padding:2rem">Preparing '+esc(name)+' for printing…</p>');
  return tab;
}
