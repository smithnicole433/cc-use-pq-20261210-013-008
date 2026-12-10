import { button,make,minute,panel,stateText } from './ui.js';
import { get,qs } from './http-client.js';

const states={ open:'等待回应',answered:'已有反馈',queued:'等待领取',confirmed:'已作为正式答复' };

function taskRow(task,seat,signal) {
  const heading=make('h3',{ id:'task-'+task.id },task.id+(task.fromName ? ' · 来自'+task.fromName : ' · 等待领取'));
  const facts=[
    ['服务号',task.call],['类别',task.category],['状态',states[task.status] ?? task.status],
    ['提交',minute(task.created)],['更新',minute(task.updated)],
  ];
  const turn=task.status === 'queued'
    ? '当前应由本席领取'
    : task.status === 'open' ? '当前应由本席回应'
      : task.status === 'answered' && task.stale ? '原席已更正，需要按最新版重新回应'
        : task.status === 'answered' ? '当前应由'+task.fromName+'核对并采用'
          : '已作为正式答复，仍可核对';
  const article=make('article',{ class:'panel task','aria-labelledby':'task-'+task.id },heading,
    make('dl',{ class:'stats' },facts.map(([name,value]) => make('div',{},make('dt',{},name),make('dd',{},value)))),
    make('p',{ class:'latest' },turn));
  if (task.status !== 'queued') {
    const open=button('进入协助');
    open.addEventListener('click',async () => {
      open.disabled=true;
      try {
        const { openAssist }=await import('./assist-view.js');
        if (signal.aborted) return;
        await openAssist(article,{ seat,id:task.id,signal }).load();
      } catch (error) {
        if (!signal.aborted) article.append(stateText(error.message,true));
      } finally { open.disabled=false; }
    });
    article.append(open);
  }
  return article;
}

export function openDesk(place,seat,signal) {
  const heading=make('h2',{},'当前待办');
  const clock=make('p');
  const list=make('div');
  const feedback=make('div',{ 'aria-live':'polite' });
  const refresh=button('刷新当前待办');
  const view=make('div',{ 'data-task-list':'' });
  const recent=make('div');
  async function load() {
    refresh.disabled=true;
    try {
      const data=await get('seat?'+qs({ id:seat }),signal);
      if (signal.aborted) return;
      view.dataset.tasks=data.tasks.length;
      clock.textContent=data.name+' · 第 '+data.revision+' 版 · '+minute(data.minute);
      list.replaceChildren(...(data.tasks.length
        ? data.tasks.map(task => taskRow(task,seat,signal))
        : [stateText('当前没有待办。')]));
      feedback.replaceChildren();
      for (const assist of data.closedAssists) {
        if (recent.querySelector('[data-assist="'+assist.id+'"]')) continue;
        const box=make('article',{ class:'panel task', 'data-assist':assist.id },
          make('h3',{},assist.id+' · '+assist.call),
          make('p',{},assist.hint));
        if (assist.answer) box.append(make('p',{ class:'latest' },assist.answer.body));
        const look=button('核对 '+assist.id);
        look.addEventListener('click',async () => {
          look.disabled=true;
          try {
            const panel=await import('./assist-view.js').then(module =>
              module.openAssist(box,{ seat,id:assist.id,signal }));
            if (!signal.aborted) await panel.load();
          } catch (error) { if (!signal.aborted) box.append(stateText(error.message,true)); }
          finally { look.disabled=false; }
        });
        box.append(look);
        recent.append(box);
      }
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true));
    } finally { refresh.disabled=false; }
  }
  refresh.addEventListener('click',() => load().catch(() => {}));
  place.replaceChildren(panel(heading,clock,refresh,view),feedback,recent);
  view.append(list);
  return load();
}
