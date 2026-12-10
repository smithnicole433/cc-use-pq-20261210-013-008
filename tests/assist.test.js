import assert from 'node:assert/strict';
import test from 'node:test';
import { execute,initial } from '../handoff/actions.js';
import { assistTask,locateAssist } from '../handoff/assists.js';
import { archive,customer,desk,supervision } from '../handoff/projections.js';
import { transcript } from '../handoff/transcript.js';

function bench() {
  let state=initial();
  function run(raw) {
    const result=execute(state,{ minute:state.minute,revision:state.revision,...raw });
    state=result.state;
    return result.receipt;
  }
  function reject(raw,code) {
    const before=state;
    assert.throws(() => run(raw),error => error.code === code);
    assert.equal(state,before);
  }
  return { read:() => state,run,reject };
}

function working(app) {
  const call=app.run({ action:'start',category:'complaint',need:'ordinary',proof:'proof-0001',
    minute:1,summary:'账单差额需要通俗解释' }).id;
  app.run({ action:'claim',id:call,seat:'G1',minute:3 });
  return call;
}

test('协助只交办必要内容，住户不用重新排队且能查见作出决定的岗位',() => {
  const app=bench();
  const call=working(app);
  const start=app.read().revision;
  const assist=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:4,
    brief:'请用通俗表述解释本期账单差额' });
  assert.match(assist.assist,/^A\d{5}$/);
  assert.equal(assist.assistStatus,'open');
  const state=app.read();
  assert.equal(state.revision,start+1);
  assert.equal(state.calls[call].phase,'active');
  assert.equal(state.calls[call].seat,'G1');
  assert.equal(state.calls[call].queued,1);
  assert.equal(desk(state,'G1').next,null);
  const lines=state.calls[call].messages;
  assert.equal(lines.length,1);
  const helper=desk(state,'G2');
  assert.deepEqual(helper.tasks.map(row => [row.id,row.call,row.status]),[[assist.assist,call,'open']]);
  const deed=assistTask(state,assist.assist,'G2');
  assert.equal(deed.brief,'请用通俗表述解释本期账单差额');
  assert.equal(deed.messages,undefined);
  assert.equal(deed.canAnswer,true);
  assert.equal(deed.answer,null);
  const shown=customer(state,call,'proof-0001');
  assert.equal(shown.position,null);
  assert.deepEqual(shown.guidance,{ assist:assist.assist,body:'请用通俗表述解释本期账单差额',
    version:assist.revision,decision:'综合一席',helper:'综合二席' });
  app.reject({ id:call,seat:'G1',action:'assist',to:'G1',minute:5,brief:'自己解释' },'assist-self');
  app.reject({ id:call,seat:'P1',action:'assist',to:'G2',minute:5,brief:'越权交办' },'seat');
  app.reject({ id:call,seat:'G1',action:'assist',to:'P2',minute:5,brief:'没有此席' },'missing');
  app.reject({ id:call,seat:'G1',action:'assist',to:'G2',minute:5,brief:'   ' },'words');
  assert.equal(app.read().assistNext,2);
});

test('协助返回不改变业务归属，只有接待席采用后才成为正式答复',() => {
  const app=bench();
  const call=working(app);
  const { assist }=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:4,
    brief:'请说明差额来源' });
  app.reject({ id:assist,seat:'P1',action:'answer',minute:5,summary:'越权回应' },'seat');
  app.reject({ id:assist,seat:'G2',action:'keep',minute:5 },'phase');
  const answered=app.run({ id:assist,seat:'G2',action:'answer',minute:6,
    summary:'差额来自上月补扣，可按新金额缴费' });
  assert.equal(answered.assistStatus,'answered');
  const state=app.read();
  assert.equal(state.calls[call].messages.length,1);
  assert.equal(state.calls[call].seat,'G1');
  assert.equal(customer(state,call,'proof-0001').explanation,null);
  const deed=assistTask(state,assist,'G1');
  assert.equal(deed.canConfirm,true);
  assert.equal(deed.usable,true);
  assert.equal(deed.hint,'等待综合一席核对并采用；当前反馈可用');
  assert.equal(assistTask(state,assist,'G2').actor,'from');
  app.run({ id:assist,seat:'G1',action:'keep',minute:8 });
  const confirmed=app.read();
  const shown=customer(confirmed,call,'proof-0001');
  assert.equal(shown.latest.actor,'assist');
  assert.equal(shown.latest.body,'差额来自上月补扣，可按新金额缴费');
  assert.deepEqual(shown.explanation,{ assist,body:'差额来自上月补扣，可按新金额缴费',minute:8,
    decision:'综合一席',helper:'综合二席' });
  assert.equal(confirmed.calls[call].phase,'active');
  assert.equal(assistTask(confirmed,assist,'G2').hint,'已由综合一席作为正式答复，仍可核对');
  assert.equal(assistTask(confirmed,assist,'G2').canConfirm,false);
  app.reject({ id:assist,seat:'G2',action:'keep',minute:9 },'phase');
});

test('原席在协助未结束时更正内容，过时反馈会分别告知两位坐席',() => {
  const app=bench();
  const call=working(app);
  const { assist }=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:4,
    brief:'请说明本期差额' });
  app.run({ id:assist,seat:'G2',action:'answer',minute:6,summary:'差额是上月少收' });
  const reworded=app.run({ id:assist,seat:'G1',action:'reword',minute:7,
    summary:'请说明本期差额和下月是否补扣' });
  assert.equal(reworded.assistStatus,'open');
  const state=app.read();
  const helper=assistTask(state,assist,'G2');
  assert.equal(helper.status,'open');
  assert.equal(helper.brief,'请说明本期差额和下月是否补扣');
  assert.equal(helper.version,reworded.revision);
  assert.equal(helper.answer,null);
  assert.deepEqual(helper.superseded.map(row => [row.body,row.version,row.stale]),
    [['差额是上月少收',3,true]]);
  assert.equal(helper.canAnswer,true);
  assert.equal(helper.canReword,false);
  assert.equal(helper.hint,'原席已更正为第 '+reworded.revision+' 版；先前反馈已过时，不可作为正式答复');
  const owner=assistTask(state,assist,'G1');
  assert.equal(owner.canConfirm,false);
  assert.equal(owner.usable,false);
  assert.equal(owner.answer,null);
  assert.equal(owner.superseded.length,1);
  assert.equal(owner.hint,'原席已更正为第 '+reworded.revision+' 版；先前反馈已过时，不可作为正式答复');
  assert.equal(customer(state,call,'proof-0001').guidance.body,'请说明本期差额和下月是否补扣');
  app.reject({ id:assist,seat:'G1',action:'keep',minute:8 },'phase');
  app.reject({ id:assist,seat:'G2',action:'reword',minute:8,summary:'替原席修改' },'seat');
});

test('更正后按新版重答即可采用，住户看到能指导下一步操作的说明',() => {
  const app=bench();
  const call=working(app);
  const { assist }=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:4,brief:'请说明差额' });
  app.run({ id:assist,seat:'G2',action:'answer',minute:5,summary:'先按旧额缴费' });
  const reworded=app.run({ id:assist,seat:'G1',action:'reword',minute:6,summary:'请说明差额和补扣时间' });
  const fresh=app.run({ id:assist,seat:'G2',action:'answer',minute:7,summary:'差额下月补扣，本期按新额缴费' });
  assert.equal(fresh.assistStatus,'answered');
  const state=app.read();
  const helper=assistTask(state,assist,'G2');
  assert.equal(helper.answer.stale,false);
  assert.equal(helper.actor,'from');
  assert.equal(helper.answer.version,reworded.revision);
  app.run({ id:assist,seat:'G1',action:'keep',minute:9 });
  const shown=customer(app.read(),call,'proof-0001').explanation;
  assert.equal(shown.body,'差额下月补扣，本期按新额缴费');
  assert.deepEqual(archive(app.read(),call).assists.map(row => [row.status,row.version,row.answer.version]),
    [['confirmed',reworded.revision,reworded.revision]]);
  assert.deepEqual(archive(app.read(),call).assists[0].superseded.map(row => row.version),[3]);
  const evidence=archive(app.read(),call);
  assert.equal(evidence.trail.filter(row => row.assist).length,5);
  assert.deepEqual(evidence.trail.filter(row => row.assist).map(row => row.action),
    ['assist','answer','reword','answer','keep']);
  const page=transcript(app.read(),call,{ proof:'proof-0001',size:10 });
  assert.deepEqual(page.rows.map(row => row.actor),['visitor','assist']);
  assert.equal(page.rows.at(-1).body,'差额下月补扣，本期按新额缴费');
});

test('办结时待协助与已采用的答复分开留痕，刷新后仍能接着办',() => {
  const app=bench();
  const call=working(app);
  const first=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:4,brief:'请先说明差额' });
  app.run({ id:first.assist,seat:'G2',action:'answer',minute:5,summary:'差额来自补扣' });
  app.run({ id:first.assist,seat:'G1',action:'keep',minute:6 });
  const second=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:7,brief:'请再确认办理窗口' });
  app.run({ id:call,seat:'G1',action:'reply',minute:8,summary:'已按协助说明答复住户' });
  const closed=app.run({ id:call,seat:'G1',action:'resolve',minute:9,summary:'差额核对完成' });
  assert.equal(closed.assistStatus,null);
  const state=app.read();
  const evidence=archive(state,call);
  assert.deepEqual(evidence.assists.map(row => [row.id,row.status,row.usable,row.formal]),
    [[first.assist,'confirmed',false,true],[second.assist,'closed',false,false]]);
  assert.equal(evidence.assists[1].closed.reason,'resolved');
  assert.equal(evidence.assists[0].answer.body,'差额来自补扣');
  assert.equal(evidence.assists[1].answer,null);
  const helper=desk(state,'G2');
  assert.deepEqual(helper.tasks,[]);
  assert.equal(assistTask(state,second.assist,'G2').canAnswer,false);
  assert.equal(assistTask(state,second.assist,'G2').hint,'业务已办结，这笔待协助不可再用');
  assert.equal(supervision(state).summary.resolved,1);
  app.reject({ id:second.assist,seat:'G2',action:'answer',minute:10,summary:'办结后补答' },'phase');
  app.reject({ id:call,seat:'G2',action:'reply',minute:10,summary:'另一席应答' },'phase');});

test('原席撤回协助后待协助不可再用，反馈也不能被采用',() => {
  const app=bench();
  const call=working(app);
  const { assist }=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:4,brief:'请说明差额' });
  app.run({ id:assist,seat:'G2',action:'answer',minute:5,summary:'差额来自补扣' });
  app.reject({ id:assist,seat:'G2',action:'cancel',minute:6 },'seat');
  const cancelled=app.run({ id:assist,seat:'G1',action:'cancel',minute:6 });
  assert.equal(cancelled.assistStatus,'closed');
  app.reject({ id:assist,seat:'G1',action:'keep',minute:7 },'phase');
  const state=app.read();
  assert.equal(assistTask(state,assist,'G2').canAnswer,false);
  assert.equal(assistTask(state,assist,'G1').hint,'原席已撤回协助，不可再用');
  assert.equal(desk(state,'G2').tasks.length,0);
  assert.deepEqual(archive(state,call).assists.map(row => [row.status,row.formal]),[['closed',false]]);
});

test('协助编号与业务编号分开查，非当事席看不到交办正文', () => {
  const app=bench();
  const call=working(app);
  const { assist }=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:4,brief:'请说明差额' });
  const state=app.read();
  assert.deepEqual(locateAssist(state,assist).call.id,call);
  assert.throws(() => locateAssist(state,'R00001'),{ code:'assist-id' });
  assert.throws(() => locateAssist(state,'A99999'),{ code:'missing' });
  assert.equal(assistTask(state,assist,'G1').brief,'请说明差额');
  assert.throws(() => assistTask(state,assist,'P1'),{ code:'seat' });
  assert.throws(() => assistTask(state,assist,'G3'),{ code:'missing' });
});

test('同一服务同时只允许一笔待协助，撤回或采用后可再发起',() => {
  const app=bench();
  const call=working(app);
  const first=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:4,brief:'请说明差额' });
  app.reject({ id:call,seat:'G1',action:'assist',to:'G2',minute:5,brief:'重复交办' },'pending-assist');
  app.run({ id:first.assist,seat:'G1',action:'cancel',minute:6 });
  const second=app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:7,brief:'请说明办理窗口' });
  assert.notEqual(second.assist,first.assist);
  assert.equal(app.read().calls[call].assists.length,2);
  assert.throws(() => app.run({ id:call,seat:'G1',action:'assist',to:'G2',minute:8,
    brief:'又一份' }),{ code:'pending-assist' });
});
