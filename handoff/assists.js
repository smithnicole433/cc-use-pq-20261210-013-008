import { seats,services } from '../intake/service.js';
import { entry,requireWhen } from './rules.js';

const pending = status => status === 'open' || status === 'answered';

export function seatName(id) {
  return id && seats[id] ? seats[id].name : null;
}
export function staleAnswer(assist) {
  return assist.status === 'open' && Boolean(assist.history?.length);
}
export function usableAnswer(call,assist) {
  return call.phase === 'active' && assist.status === 'answered' && !staleAnswer(assist);
}
export function assistActor(call,assist) {
  if (call.phase !== 'active' || assist.status === 'confirmed' || assist.status === 'closed') return null;
  if (assist.status === 'open') return 'to';
  return staleAnswer(assist) ? 'to' : 'from';
}
function assistHint(call,assist) {
  if (assist.status === 'closed') {
    return assist.closed?.reason === 'resolved'
      ? '业务已办结，这笔待协助不可再用' : '原席已撤回协助，不可再用';
  }
  if (assist.status === 'confirmed') {
    return call.phase === 'active'
      ? '已由'+seatName(assist.confirmed?.seat ?? call.seat)+'作为正式答复，仍可核对'
      : '业务已办结，已作为正式答复的内容仍可核对';
  }
  if (call.phase !== 'active') return '业务已不再接待，这笔协助不可再用';
  if (staleAnswer(assist)) {
    return '原席已更正为第 '+assist.version+' 版；先前反馈已过时，不可作为正式答复';
  }
  if (assist.status === 'open') {
    return '等待'+seatName(assist.to)+'按第 '+assist.version+' 版回应';
  }
  return '等待'+seatName(assist.from)+'核对并采用；当前反馈可用';
}
function answerView(assist) {
  if (!assist.answer) return null;
  return {
    body:assist.answer.body,minute:assist.answer.minute,version:assist.answer.version,
    by:assist.answer.by,byName:seatName(assist.answer.by),stale:false,
  };
}
function supersededView(assist) {
  return (assist.history ?? []).map(row => ({
    body:row.body,minute:row.minute,version:row.version,by:row.by,byName:seatName(row.by),stale:true,
  }));
}

export function locateAssist(state,id) {
  requireWhen(typeof id === 'string' && /^A[0-9]{5}$/.test(id),'assist-id','需要有效的协助编号');
  for (const call of Object.values(state.calls)) {
    const assist=(call.assists ?? []).find(row => row.id === id);
    if (assist) return { call,assist };
  }
  return requireWhen(false,'missing','找不到这笔协助',404);
}

export function assistSummary(call,assist) {
  return {
    id:assist.id,call:call.id,from:assist.from,fromName:seatName(assist.from),
    to:assist.to,toName:seatName(assist.to),version:assist.version,status:assist.status,
    created:assist.created,updated:assist.updated,actor:assistActor(call,assist),
    stale:staleAnswer(assist),usable:usableAnswer(call,assist),formal:assist.status === 'confirmed',
    answer:answerView(assist),hint:assistHint(call,assist),superseded:supersededView(assist),
  };
}

export function assistTask(state,id,seat) {
  const { call,assist }=locateAssist(state,id);
  entry(seats,seat,'坐席');
  requireWhen(seat === assist.from || seat === assist.to,'seat','这笔协助不属于该坐席',403);
  const active=call.phase === 'active';
  const open=pending(assist.status);
  return {
    ...assistSummary(call,assist),revision:state.revision,minute:state.minute,
    category:services[call.category].name,brief:assist.brief,answer:answerView(assist),
    canAnswer:active && open && seat === assist.to,
    canReword:active && open && seat === assist.from,
    canConfirm:active && seat === assist.from && assist.status === 'answered' && !staleAnswer(assist),
  };
}

export function customerGuidance(call) {
  if (call.phase !== 'active') return null;
  const assist=[...(call.assists ?? [])].reverse().find(row => pending(row.status));
  if (!assist) return null;
  return {
    assist:assist.id,body:assist.brief,version:assist.version,
    decision:seatName(assist.from),helper:seatName(assist.to),
  };
}

export function customerExplanation(call) {
  const message=[...call.messages].reverse().find(row => row.actor === 'assist' && !row.withdrawn);
  if (!message) return null;
  return {
    assist:message.assist ?? null,body:message.body,minute:message.minute,
    decision:seatName(message.seat ?? call.seat),helper:seatName(message.helper),
  };
}

export function archiveAssists(call) {
  return (call.assists ?? []).map(assist => ({
    ...assistSummary(call,assist),brief:assist.brief,
    confirmed:assist.confirmed && {
      minute:assist.confirmed.minute,seat:assist.confirmed.seat,
      seatName:seatName(assist.confirmed.seat),
    },
    pending:assist.status === 'open' || assist.status === 'answered',
    closed:assist.closed ?? null,
  }));
}
