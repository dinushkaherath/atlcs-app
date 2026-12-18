import test from 'node:test';
import assert from 'node:assert/strict';
import {pollChoices,previewPollVote} from '../public/features/fellowship.js';

const poll={id:'poll',options:['Monday','Tuesday','Wednesday'],multiple:true,votes:[
  {choice:0,count:3,mine:true},{choice:1,count:1,mine:false}
]};
const shares=markup=>[...markup.matchAll(/--poll-share:([\d.]+)%/g)].map(match=>Number(match[1]));

test('poll bars show relative shares, including zero counts and empty polls',()=>{
  assert.deepEqual(shares(pollChoices(poll)),[75,25,0]);
  assert.deepEqual(shares(pollChoices({...poll,votes:[]})),[0,0,0]);
});

test('optimistic voting recalculates every visible bar on a changed ballot',()=>{
  const buttons=poll.options.map((option,choice)=>{
    const nodes={'.poll-choice-mark':{},'.poll-choice-count':{setAttribute(){}}};
    return {dataset:{vote:String(choice)},setAttribute(){},querySelector:s=>nodes[s],
      style:{setProperty(key,value){assert.equal(key,'--poll-share');this.share=parseFloat(value);}}};
  });
  previewPollVote({querySelectorAll:()=>buttons},poll,[1,2]);
  assert.deepEqual(buttons.map(b=>b.style.share),[40,40,20]);
  assert.deepEqual(buttons.map(b=>b.querySelector('.poll-choice-count').textContent),[2,2,1]);
});

test('blind polls expose neither vote counts nor bars until results reveal',()=>{
  const hidden=pollChoices({...poll,blind:true,resultsHidden:true});
  assert.deepEqual(shares(hidden),[]);
  assert.doesNotMatch(hidden,/poll-choice-count/);
  assert.deepEqual(shares(pollChoices({...poll,blind:true,resultsHidden:false,revealedAt:Date.now()})),[75,25,0]);
});
