import { box,button,field,form,make,minute,panel,select,stateText,stats,table } from './ui.js';
import { get,qs,write } from './http-client.js';
import { seats } from '../intake/service.js';

const origins={ visitor:'访客',guide:'自助指引',agent:'人工接待',assist:'协助说明（需核对）' };
function conversation(rows) {
  return table('咨询上下文',['时点','来源','说明'],rows.map(row =>
    [minute(row.minute),origins[row.actor],row.body]));
}

function current(view,commit,refresh,signal) {
  const item=view.active;
  if (!item) return panel(make('h2',{},'当前接待'),stateText('本坐席暂未接待。'));
  const base={ id:item.id,seat:view.seat,revision:view.revision };
  const clock=() => box('minute',view.minute,{ type:'number',min:view.minute,max:1440,step:1,required:true });
  const response=form(button('记录人工答复','submit'),[
    field('人工回复',box('summary','',{ required:true,maxlength:160 })),
    field('答复分钟',clock()),
  ],data => commit({ ...base,action:'reply',minute:Number(data.minute),summary:data.summary }));
  const finish=form(button('确认办结','submit'),[
    field('办理结果',box('summary','',{ required:true,maxlength:160 })),
    field('办结分钟',clock()),
  ],data => commit({ ...base,action:'resolve',minute:Number(data.minute),summary:data.summary }));
  return panel(make('h2',{},'正在接待 '+item.id),make('p',{},item.category+' · '+item.reason),
    stats([['首次办理',minute(item.claimed)],['排队时间',item.waited+' 分钟']]),conversation(item.messages),
    assistRequest(view,commit),assistBoard(item,commit,view,refresh,signal),make('div',{ class:'fields' },response,finish));
}
function assistRequest(view,commit) {
  const to=select('to',Object.entries(seats).filter(([id]) => id !== view.seat).map(([id,item]) => [id,item.name]));
  const brief=box('brief','',{ required:true,maxlength:240,placeholder:'只写本次需要协助说明的内容' });
  const time=box('minute',view.minute,{ type:'number',min:view.minute,max:1440,step:1,required:true });
  return form(button('请另一席协助说明','submit'),[
    make('div',{ class:'fields' },field('协助坐席',to),field('办理分钟',time)),
    field('需要说明的内容',brief),
  ],data => commit({ id:view.active.id,seat:view.seat,revision:view.revision,action:'assist',
    to:data.to,minute:Number(data.minute),brief:data.brief }));
}
function assistBoard(item,commit,view,refresh,signal) {
  const rows=(item.assists ?? []).map(row => [
    row.id,row.toName,row.stale ? '原席已更正' : row.status === 'open' ? '等待回应'
      : row.status === 'answered' ? '反馈可用' : row.status === 'confirmed' ? '已作为正式答复' : '不可再用',
    minute(row.created),row.brief,
    row.answer ? row.answer.body+(row.answer.stale ? '（已过时）':'') : '—',
  ]);
  const body=rows.length
    ? table('本席发出的协助',['协助号','协助坐席','状态','发起','交办说明','协助反馈'],rows)
    : stateText('本席还没有发出协助。');
  const actions=(item.assists ?? []).filter(row => row.usable).map(row => {
    const use=button('采用 '+row.id+' 的反馈');
    use.addEventListener('click',async () => {
      use.disabled=true;
      try {
        const fresh=await get('seat?'+qs({ id:view.seat }),signal);
        if (signal.aborted) return;
        await commit({ id:row.id,seat:view.seat,action:'keep',
          revision:fresh.revision,minute:fresh.minute });
      } catch (error) {
        if (!signal.aborted) use.after(stateText(error.message,true));
      } finally { use.disabled=false; }
    });
    return use;
  });
  const detail=make('div',{ class:'assist-detail' });
  const open=(item.assists ?? []).map(row => {
    const go=button('查看 '+row.id);
    go.addEventListener('click',async () => {
      go.disabled=true;
      try {
        const panel=await import('./assist-view.js').then(module =>
          module.openAssist(detail,{ seat:view.seat,id:row.id,signal }));
        if (!signal.aborted) await panel.load();
      } catch (error) { detail.replaceChildren(stateText(error.message,true)); }
      finally { go.disabled=false; }
    });
    return go;
  });
  return panel(make('h3',{},'协助往来'),body,
    actions.length || open.length ? make('div',{ class:'actions' },actions,open) : null,detail);
}
function waiting(view,commit) {
  const pick=button('领取队首');
  pick.disabled=Boolean(view.active || !view.next);
  pick.addEventListener('click',async () => {
    if (pick.disabled) return;
    pick.disabled=true;
    try { await commit({ id:view.next,action:'claim',revision:view.revision,minute:view.minute,seat:view.seat }); }
    finally { pick.disabled=false; }
  });
  const rows=view.waiting.map(row => [row.id,row.category,row.priority ? '优先':'普通',
    minute(row.queued),row.waited+' 分钟']);
  return panel(make('h2',{},'等待接待'),
    rows.length ? table('待接待队列',['服务号','类别','顺序','入队','已等待'],rows) : stateText('没有待接咨询。'),pick);
}
export async function show(main,seat,signal) {
  const feedback=make('div',{ 'aria-live':'polite' });
  const content=make('div');
  const refresh=button('更新坐席');
  main.replaceChildren(content,feedback,refresh);
  async function update() {
    const view=await get('seat?'+qs({ id:seat }),signal);
    if (signal.aborted) return;
    content.dataset.seatRevision=view.revision;
    content.replaceChildren(make('h1',{},view.name),make('p',{},'演练时钟 '+minute(view.minute)),
      current(view,commit,update,signal),waiting(view,commit));
    try {
      const { openDesk }=await import('./task-list.js');
      if (signal.aborted) return;
      const tasks=document.createElement('div');
      content.append(tasks);
      await openDesk(tasks,seat,signal);
    } catch { /* 待办读取失败不遮挡原接待 */ }
  }
  let busy=false;
  async function commit(body) {
    if (busy) return;
    busy=true;
    try {
      const result=await write(body);
      if (signal.aborted) return;
      feedback.replaceChildren(stateText('第 '+result.revision+' 版已确认 · '+(result.assist ?? result.id)));
      await update();
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true));
    } finally { busy=false; }
  }
  refresh.addEventListener('click',async () => {
    refresh.disabled=true;
    try { await update(); }
    catch (error) { if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true)); }
    finally { refresh.disabled=false; }
  });
  await update();
}
