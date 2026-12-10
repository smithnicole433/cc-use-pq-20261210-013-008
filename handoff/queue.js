import { lanes, seats, services } from '../intake/service.js';
import { staleAnswer } from './assists.js';
import { entry, requireWhen } from './rules.js';

export function ordered(state,lane) {
  entry(lanes,lane,'接待队列');
  return Object.values(state.calls).filter(row => row.lane === lane && row.phase === 'queued')
    .sort((a,b) => a.rank-b.rank || a.queued-b.queued || a.serial-b.serial);
}
export function taskLane(state,id) {
  const who=entry(seats,id,'坐席');
  const active=Object.values(state.calls).find(row => row.seat === id && row.phase === 'active');
  const waiting=who.lanes.flatMap(lane => ordered(state,lane));
  const assists=Object.values(state.calls).flatMap(call => (call.assists ?? [])
    .filter(row => row.to === id && (row.status === 'open' || row.status === 'answered'))
    .map(row => ({ call,assist:row })));
  const closed=Object.values(state.calls).flatMap(call => (call.assists ?? [])
    .filter(row => row.to === id && ['closed','confirmed'].includes(row.status))
    .map(row => ({ call,assist:row })))
    .sort((a,b) => b.assist.updated-a.assist.updated).slice(0,3);
  const tasks=[
    ...assists.filter(row => row.call.phase === 'active').map(({ call,assist }) => ({
      id:assist.id,call:call.id,category:services[call.category].name,from:assist.from,
      fromName:seats[assist.from].name,status:assist.status,created:assist.created,
      updated:assist.updated,stale:staleAnswer(assist),
    })),
    ...waiting.map(call => ({
      id:call.id,call:call.id,category:services[call.category].name,from:null,fromName:null,
      status:'queued',created:call.queued,updated:call.queued,stale:false,priority:call.rank === 0,
      waited:state.minute-call.queued,
    })),
  ];
  return { active,waiting,who,tasks,closed };
}
export function selectable(state,seat) {
  const view=taskLane(state,seat);
  requireWhen(!view.active,'busy','当前接待尚未办结',409,{ id:view.active?.id });
  requireWhen(view.waiting.length > 0,'empty','当前技能队列没有待办',409);
  return view.waiting[0];
}
export function placement(state,call) {
  if (call.phase !== 'queued') return null;
  return 1+ordered(state,call.lane).findIndex(item => item.id === call.id);
}
