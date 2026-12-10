import { box,button,field,form,make,minute,stateText } from './ui.js';
import { get,qs,write } from './http-client.js';

const names={ open:'等待回应',answered:'已有反馈',confirmed:'已作为正式答复',
  closed:'已结束',queued:'等待领取' };
function turnText(view) {
  if (view.actor === 'to') {
    if (view.status === 'open' && !view.superseded.length) {
      return '当前应由'+view.toName+'按第 '+view.version+' 版回应。';
    }
    const old=view.superseded.at(-1);
    return '原席已更正为第 '+view.version+' 版；你先前按第 '+old.version+' 版提交的说明已过时，不能作为正式答复。';
  }
  if (view.actor === 'from') return '当前应由'+view.fromName+'核对并采用这条反馈。';
  return view.hint;
}

export function openAssist(place,{ seat,id,signal }) {
  const area=make('div',{ class:'assist-body' });
  const feedback=make('div',{ 'aria-live':'polite' });
  const refresh=button('刷新协助');
  let busy=false;
  place.replaceChildren(area,feedback,refresh);
  refresh.addEventListener('click',() => load().catch(() => {}));

  async function commit(body) {
    if (busy) return;
    busy=true;
    try {
      const result=await write(body);
      if (signal.aborted) return;
      feedback.replaceChildren(stateText('第 '+result.revision+' 版已确认 · '+result.assist));
      await load();
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true));
    } finally { busy=false; }
  }
  function act(label,note,timeName,build) {
    const summary=box('summary','',{ required:true,maxlength:240 });
    const time=box('minute','',{ type:'number',min:0,max:1440,step:1,required:true });
    return form(button(label,'submit'),[field(note,summary),field(timeName,time)],
      data => commit({ ...build(Number(data.minute),data.summary),revision:current.revision }));
  }
  async function load() {
    refresh.disabled=true;
    try {
      const view=await get('assist?'+qs({ id,seat }),signal);
      if (signal.aborted) return;
      current=view;
      area.replaceChildren(body(view));
      feedback.replaceChildren();
      place.dataset.assistStatus=view.status;
      place.dataset.assistVersion=view.version;
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true));
    } finally { refresh.disabled=false; }
  }
  function body(view) {
    const head=make('h3',{},'协助 '+view.id+' · '+view.call+'（'+view.category+'）');
    const facts=[['交办坐席',view.fromName],['协助坐席',view.toName],['状态',names[view.status] ?? view.status],
      ['提交',minute(view.created)],['说明版本','第 '+view.version+' 版']];
    const nodes=[head,
      make('dl',{ class:'stats' },facts.map(([name,value]) =>
        make('div',{},make('dt',{},name),make('dd',{},value)))),
      make('p',{ class:'latest' },'交办说明：'+view.brief),
      make('p',{ class:'feedback' },turnText(view))];
    if (view.answer) {
      nodes.push(make('h4',{},'协助反馈 · 第 '+view.answer.version+' 版'),
        make('p',{},view.answer.body),
        make('p',{},view.answer.byName+' · '+minute(view.answer.minute)));
    }
    for (const old of view.superseded ?? []) {
      nodes.push(make('h4',{},'先前反馈 · 第 '+old.version+' 版（已过时）'),
        make('p',{},old.body),
        stateText('这条反馈基于第 '+old.version+' 版，原席已更正为第 '+view.version+' 版，不可作为正式答复。',true));
    }
    const actions=[];
    if (view.canAnswer) {
      actions.push(act('提交协助说明','给住户的说明','回应分钟',(minute,summary) =>
        ({ action:'answer',id:view.id,seat,minute,summary })));
    }
    if (view.canReword) {
      actions.push(act('更正需说明的内容','更正后的说明','更正分钟',(minute,summary) =>
        ({ action:'reword',id:view.id,seat,minute,summary })));
    }
    if (view.canConfirm) {
      const keep=button('采用为正式答复');
      keep.addEventListener('click',() => commit({ action:'keep',id:view.id,seat,minute:view.minute,
        revision:view.revision }));
      actions.push(keep);
    }
    if (view.canReword) {
      const cancel=button('撤回协助');
      cancel.addEventListener('click',() => commit({ action:'cancel',id:view.id,seat,minute:view.minute,
        revision:view.revision }));
      actions.push(cancel);
    }
    if (actions.length) nodes.push(make('div',{ class:'actions' },actions));
    return make('section',{ class:'panel assist' },nodes);
  }
  let current=null;
  return {
    load,
    now:() => current,
  };
}
