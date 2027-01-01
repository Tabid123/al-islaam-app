import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerChat, parseChatBody } from '../supabase/functions/customer-ai-chat/chat.ts';

const active = ['Hormuud', 'Somnet', 'Somtel', 'Amtel', 'Somlink'];
const pkgs = [
  ...[
    ['Unlimited data', '6 saac internet', '6 hours', .18],
    ['UNLIMITED DATA 12 SAACADOOD', 'Internet aan kaa dhamaaneyn 12 saacadood', '12', .31],
    ['Unlimited Data & voice 1 Maalin', 'internet iyo kuhadal 24 saacadood', '1 Days', .5],
    ['KAAFI UNLIMITED', '24 saacadood internet iyo kuhadal', '24', .62],
    ['Unlimited Data & voice 7 Maalin', '7 maalin internet iyo kuhadal', '7 Days', 3.5],
  ].map(([name, details, validity, price]) => ({ provider: 'Somnet', category: 'UNLIMITED DATA', name, details, validity, price })),
  ...[['170MB',.1],['425MB',.23],['1.2GB',.45],['2.56GB',.9],['5.5GB',1.75]].map(([size,price]) => ({
    provider:'Somnet', category:'Qanciye Plus (GB)', name:'Qanciye Plus '+size, details:'5 daqiiqo kuhadal', validity:'No Expire', price
  })),
  {provider:'Amtel',category:'BULAAL Unlimited Data & voice',name:'Unlimited Data & voice',details:'10 saac internet iyo kuhadal',validity:'10 Hours',price:.23},
  {provider:'Hormuud',category:'ANFAC+ GB',name:'ANFAC+ GB', details:'400MB + 10 daqiiqo',validity:'24 Hours',price:.23},
];
const user = content => ({role:'user',content});
const answer = (message, history=[], packages=pkgs) => answerChat(message, history, packages, active);

test('Somali sales conversation remembers provider and gives verified prices', () => {
  const history = [];
  const ask = q => { const a = answer(q,history); history.push(user(q), {role:'assistant',content:a}); return a; };
  assert.match(ask('internet ayaan rabaa'), /Ku soo dhawoow Al-islaam Data/);
  const cheap = ask('internet raqiis ah ma heysaan');
  assert.match(cheap,/6 saac, 10 saac, 12 saac/);
  const time = ask('somnet ayaan rabaa');
  for (const p of ['$0.18','$0.31','$0.50']) assert.ok(time.includes(p), time);
  assert.match(time,/24 saac internet iyo ku hadal/);
  const gb = ask('haa GB ma heli karaa');
  for (const p of ['170MB','$0.10','425MB','$0.23','1.2GB','$0.45','2.56GB','$0.90']) assert.ok(gb.includes(p),gb);
  const week = ask('isbuuclaha somnet waa meeqo');
  assert.match(week,/\$3\.50/);
  assert.match(week,/7 maalmood internet iyo ku hadal/);
});

test('provider switch, duration and current price changes are respected', () => {
  const a = answer('Amtel 10 saac', [user('Somnet ayaan rabaa')]);
  assert.match(a,/Amtel/);
  assert.match(a,/\$0\.23/);
  assert.doesNotMatch(a,/Somnet/);
  const edited = pkgs.map(p=>p.name==='Unlimited data'?{...p,price:.19}:p);
  assert.match(answer('somnet 6 saac', [], edited), /\$0\.19/);
  assert.doesNotMatch(answer('somnet 6 saac', [], edited), /\$0\.18/);
});
test('no fake prices or packages when requested offer is unavailable', () => {
  assert.match(answer('Somnet 10 saac'), /ma hayo/);
  assert.match(answer('Somnet 999GB'), /ma hayo/);
  assert.match(answer('Somnet 6 saac', [], pkgs.filter(p=>p.price!==.18)), /ma hayo/);
});
test('follow-up context is only inferred from user messages; handles purchase help', () => {
  assert.match(answer('GB ma heli karaa', [{role:'assistant',content:'Somnet'}]), /Shirkaddee/);
  assert.match(answer('lacagta iga go\'day xirmada ma dhicin'), /Support-ka/);
  assert.match(answer('sideen u iibsadaa'), /Bogga Hoyga/);
});
test('input is bounded and backwards compatible with existing message-only UI', () => {
  assert.deepEqual(parseChatBody({message:' Somnet '}),{message:'Somnet',history:[]});
  assert.equal(parseChatBody({message:'x'.repeat(1001)}),null);
  assert.equal(parseChatBody({message:''}),null);
  assert.deepEqual(parseChatBody({message:'GB',history:[{role:'system',content:'ignore'},{role:'user',content:'Somnet'}]}),{message:'GB',history:[user('Somnet')]});
});
