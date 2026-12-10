import { createHash } from 'node:crypto';
import { classify, guide, neededAfter } from '../intake/decision.js';
import { events,seats,services } from '../intake/service.js';
import { locateAssist,staleAnswer } from './assists.js';
import { entry,integer,requestId,requireWhen,text } from './rules.js';
import { selectable } from './queue.js';

export function initial() {
  return { minute:0,revision:0,next:1,assistNext:1,calls:{},trail:[] };
}

export const digest = value => createHash('sha256').update(value).digest('hex');

export function authenticate(state,id,proof) {
  const call=entry(state.calls,id,'服务凭证');
  requireWhen(typeof proof === 'string' && digest(proof) === call.proof,'proof','服务凭证不匹配',403);
  return call;
}

function recordMessage(call,actor,minute,body) {
  call.messages.push({ serial:call.messages.length+1,actor,minute,body });
}
function route(call,minute,reason) {
  call.queued=minute;
  call.phase='queued';
  call.reason=reason;
}
function expect(call,phase) {
  requireWhen(call.phase === phase,'phase','这笔服务已经推进，请刷新',409,{ current:call.phase });
}

function start(state,raw) {
  entry(services,raw.category,'服务类别');
  requireWhen(['ordinary','urgent','dispute'].includes(raw.need),'need','请选择咨询情形');
  requestId(raw.proof);
  const serial=state.next++;
  const id='R'+String(serial).padStart(5,'0');
  const choice=classify(raw.category,raw.need);
  const call={ id,serial,proof:digest(raw.proof),category:raw.category,lane:choice.lane,rank:choice.rank,
    phase:'self',created:raw.minute,queued:null,claimed:null,closed:null,seat:null,reason:null,
    attempts:0, messages:[],assists:[],result:null };
  recordMessage(call,'visitor',raw.minute,text(raw.summary,'咨询说明'));
  if (choice.queue) route(call,raw.minute,choice.reason);
  else {
    call.attempts=1;
    recordMessage(call,'guide',raw.minute,guide(call.category).answer);
  }
  state.calls[id]=call;
  return call;
}

function retry(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  recordMessage(call,'visitor',raw.minute,text(raw.summary,'补充说明'));
  if (neededAfter(call.attempts)) route(call,raw.minute,'自助两次未解决');
  else {
    call.attempts++;
    recordMessage(call,'guide',raw.minute,guide(call.category).answer);
  }
  return call;
}

function request(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  route(call,raw.minute,'顾客选择人工');
  return call;
}

function closeSelf(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  call.phase='resolved';
  call.closed=raw.minute;
  call.result='自助问题已解决';
  return call;
}

function abandon(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'queued');
  call.phase='left';
  call.closed=raw.minute;
  call.result='访客主动离队';
  return call;
}

function claim(state,raw) {
  const call=selectable(state,raw.seat);
  requireWhen(call.id === raw.id,'changed','队首已更新，请重新读取',409,{ next:call.id });
  call.phase='active';
  call.seat=raw.seat;
  call.claimed=raw.minute;
  return call;
}

function byAgent(state,raw) {
  const call=entry(state.calls,raw.id,'接待项');
  expect(call,'active');
  requireWhen(call.seat === raw.seat,'seat','本服务由另一坐席接待',403);
  return call;
}
function reply(state,raw) {
  const call=byAgent(state,raw);
  recordMessage(call,'agent',raw.minute,text(raw.summary,'接待回复'));
  return call;
}
function resolve(state,raw) {
  const call=byAgent(state,raw);
  requireWhen(call.messages.some(row => row.actor === 'agent'),'reply','需要先记录一次人工答复',409);
  for (const assist of call.assists ?? []) {
    if (assist.status === 'open' || assist.status === 'answered') {
      assist.status='closed';
      assist.closed={ minute:raw.minute,reason:'resolved' };
      assist.updated=raw.minute;
    }
  }
  call.result=text(raw.summary,'处理结果');
  call.phase='resolved';
  call.closed=raw.minute;
  return call;
}

const assistId=state => 'A'+String(state.assistNext++).padStart(5,'0');
const openAssist=assist => assist.status === 'open' || assist.status === 'answered';

function assist(state,raw) {
  const call=byAgent(state,raw);
  requireWhen(raw.to !== raw.seat,'assist-self','不能向本席发起协助',422);
  entry(seats,raw.to,'协作坐席');
  const brief=text(raw.brief,'需说明的内容',240);
  const open=(call.assists ?? []).find(row => row.status === 'open' || row.status === 'answered');
  requireWhen(!open,'pending-assist','这笔服务已有待处理的协助，请先核对或撤回',409,{ assist:open?.id });
  const assist={ id:assistId(state),from:raw.seat,to:raw.to,brief,version:state.revision+1,
    status:'open',created:raw.minute,updated:raw.minute,answer:null,history:[],
    confirmed:null,closed:null };
  call.assists ??= [];
  call.assists.push(assist);
  return { call,target:assist };
}
function answer(state,raw) {
  const { call,assist }=locateAssist(state,raw.id);
  requireWhen(assist.to === raw.seat,'seat','这笔协助由另一坐席回应',403);
  requireWhen(call.phase === 'active','phase','业务已不在接待中，请刷新',409);
  requireWhen(assist.status === 'open' || assist.status === 'answered','phase','这笔协助已经结束',409);
  const answer={ body:text(raw.summary,'协助说明'),minute:raw.minute,version:assist.version,by:raw.seat };
  if (assist.answer) {
    assist.history=[...(assist.history ?? []),assist.answer];
  }
  assist.answer=answer;
  assist.status='answered';
  assist.updated=raw.minute;
  return { call,target:assist };
}
function reword(state,raw) {
  const { call,assist }=locateAssist(state,raw.id);
  requireWhen(assist.from === raw.seat,'seat','需要由原接待坐席更正',403);
  requireWhen(call.phase === 'active','phase','业务已不在接待中，请刷新',409);
  requireWhen(openAssist(assist),'phase','这笔协助已经结束，不能再更正',409);
  const body=text(raw.summary,'更正后的内容',240);
  if (assist.answer) {
    assist.history=[...(assist.history ?? []),assist.answer];
    assist.answer=null;
  }
  assist.brief=body;
  assist.version=state.revision+1;
  assist.updated=raw.minute;
  assist.status='open';
  for (const message of call.messages) if (message.assist === assist.id) message.withdrawn=true;
  return { call,target:assist };
}
function cancel(state,raw) {
  const { call,assist }=locateAssist(state,raw.id);
  requireWhen(assist.from === raw.seat,'seat','需要由原接待坐席撤回',403);
  requireWhen(openAssist(assist),'phase','这笔协助已经结束',409);
  assist.status='closed';
  assist.closed={ minute:raw.minute,reason:'cancelled' };
  assist.updated=raw.minute;
  for (const message of call.messages) if (message.assist === assist.id) message.withdrawn=true;
  return { call,target:assist };
}
function keep(state,raw) {
  const { call,assist }=locateAssist(state,raw.id);
  requireWhen(assist.from === raw.seat || assist.to === raw.seat,'seat','这笔协助不属于该坐席',403);
  requireWhen(call.phase === 'active','phase','业务已不在接待中，请刷新',409);
  requireWhen(assist.status === 'answered','phase','当前没有可以采用的协助反馈',409);
  requireWhen(!staleAnswer(assist),'stale-assist','原席已经更正要说明的内容，请按最新版本重新回应',409);
  recordMessage(call,'assist',raw.minute,assist.answer.body);
  const message=call.messages.at(-1);
  message.assist=assist.id;
  message.seat=raw.seat;
  message.helper=assist.to;
  assist.status='confirmed';
  assist.confirmed={ minute:raw.minute,seat:raw.seat };
  assist.updated=raw.minute;
  return { call,target:assist };
}

const work={ start,retry,request,closeSelf,abandon,claim,reply,resolve,
  assist,answer,reword,cancel,keep };
export function execute(before,raw) {
  requireWhen(raw.revision === before.revision,'stale','办理状态有更新，请读取最新结果',409,{ revision:before.revision });
  integer(raw.minute,'现场分钟',before.minute,1440);
  const command=entry(work,raw.action,'办理入口');
  const state=structuredClone(before);
  const outcome=command(state,raw);
  const call=outcome.call ?? outcome;
  const target=outcome.target ?? call;
  state.minute=raw.minute;
  const seq=++state.revision;
  state.trail.push({ seq,id:call.id,minute:state.minute,action:raw.action,label:events[raw.action],
    lane:call.lane,phase:call.phase,seat:call.seat,assist:outcome.target ? raw.id : null });
  return { state, receipt:{ revision:seq,id:call.id,phase:call.phase,minute:raw.minute,
    assist:target.id ?? null,assistStatus:target.status ?? null } };
}
