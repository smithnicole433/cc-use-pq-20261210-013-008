import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { listen } from '../handoff/http.js';
import { browserView } from './capture.js';

const action=(page,name) => page.getByRole('button',{ name,exact:true });
const title=(page,name) => page.getByRole('heading',{ name,exact:true });
const dataAvailable=(page,revision) => page.locator('.customer-body[data-revision="'+revision+'"]').waitFor();
const seatAvailable=(page,revision) => page.locator('[data-seat-revision="'+revision+'"]').waitFor();

async function visit(page,category,need,minute,summary) {
  await page.getByLabel('咨询类别').selectOption(category);
  await page.getByLabel('办理情形').selectOption(need);
  await page.getByLabel('现场分钟').fill(String(minute));
  await page.getByLabel('咨询说明').fill(summary);
  await action(page,'开始咨询').click();
}
async function showOrigin(app) {
  await new Promise((ready,fail) => {
    app.once('error',fail);
    app.listen(0,'127.0.0.1',ready);
  });
  return 'http://127.0.0.1:'+app.address().port;
}
async function query(origin,path,options) {
  const response=await fetch(origin+'/api/'+path,options);
  assert.equal(response.status,200,path);
  return response.json();
}
async function begin(mobile,origin) {
  await mobile.step('低速手机冷开',async page => {
    await page.goto(origin);
    await dataAvailable(page,0);
    await title(page,'描述服务问题').waitFor();
  },{ navigation:true });
  await mobile.step('账单自助内容和人工入口',async page => {
    await visit(page,'account','ordinary',0,'本地样例账单需要核看');
    await dataAvailable(page,1);
    await title(page,'自助中').waitFor();
    await page.getByText('查月账单',{ exact:true }).waitFor();
  });
  await mobile.step('确认丢失后重试原转人工',async page => {
    let first;
    await page.route('**/api/work',async route => {
      first=route.request().headers()['x-operation-id'];
      const response=await route.fetch();
      assert.equal(response.status(),201);
      await route.abort('connectionreset');
    },{ times:1 });
    await page.getByLabel('办理分钟').fill('3');
    await action(page,'转人工').click();
    await action(page,'重试上次提交').waitFor();
    const accepted=page.waitForResponse(response => response.url().endsWith('/api/work'));
    await action(page,'重试上次提交').click();
    const response=await accepted;
    assert.equal(response.status(),200);
    assert.equal(response.request().headers()['x-operation-id'],first);
    await dataAvailable(page,2);
    await page.getByText('顾客选择人工。当前第 1 位。',{ exact:true }).waitFor();
  });
}
async function reception(urgent,seat,helper,visitor,origin) {
  await urgent.step('争议优先直达人工',async page => {
    await page.goto(origin);
    await dataAvailable(page,2);
    await visit(page,'account','dispute',12,'本地样例发生账务争议');
    await dataAvailable(page,3);
    await page.getByText('业务争议需要人工。当前第 1 位。',{ exact:true }).waitFor();
  },{ navigation:true });
  await visitor.step('普通用户读取新的顺位',async page => {
    await action(page,'读取最新服务状态').click();
    await dataAvailable(page,3);
    await page.getByText('顾客选择人工。当前第 2 位。',{ exact:true }).waitFor();
  });
  await seat.step('账务席领取并办结争议来件',async page => {
    await page.goto(origin+'/seat/P1');
    await seatAvailable(page,3);
    assert.equal((await query(origin,'seat?id=G1')).next,null);
    await action(page,'领取队首').click();
    await seatAvailable(page,4);
    await title(page,'正在接待 R00002').waitFor();
    await page.getByLabel('人工回复').fill('已复核账务争议');
    await page.getByLabel('答复分钟').fill('15');
    await action(page,'记录人工答复').click();
    await seatAvailable(page,5);
    await page.getByLabel('办理结果').fill('争议单核对完成');
    await page.getByLabel('办结分钟').fill('18');
    await action(page,'确认办结').click();
    await seatAvailable(page,6);
  },{ navigation:true });
  await seat.step('账务席领取普通来件',async page => {
    await action(page,'领取队首').click();
    await seatAvailable(page,7);
    await title(page,'正在接待 R00001').waitFor();
  });
  const assist=makeAssist(seat,helper,origin);
  await assist.originate();
  const firstScreen=await assist.helperOpens();
  const thread=await assist.helperAnswers();
  await assist.correct();
  const guidance=await visitor.step('住户按更正后的说明继续',async page => {
    await action(page,'读取最新服务状态').click();
    const latest=(await query(origin,'supervision')).revision;
    await dataAvailable(page,latest);
    const text=await page.locator('.customer-body').innerText();
    assert.ok(text.includes('下一步：请按账务席的说明继续操作；综合二席正在协助解释。'));
    assert.equal(text.includes('差额来自上月补扣；本期按新金额缴费，下月不再补扣'),false,
      '协助尚未采用时不应把交办原文当作答复');
    return { text };
  });
  const stale=await assist.helperCorrected();
  const staleView=await assist.helperRefresh();
  await assist.helperRereads();
  await seat.step('原席采用新说明并办结',async page => {
    const latest=(await query(origin,'seat?id=P1')).revision;
    await action(page,'更新坐席').click();
    await seatAvailable(page,latest);
    await action(page,'查看 A00001').click();
    await page.getByText('当前应由账务席核对并采用这条反馈。',{ exact:true }).waitFor();
    await action(page,'采用 A00001 的反馈').click();
    await seatAvailable(page,latest+1);
    await page.getByLabel('人工回复').fill('普通账单已经人工核验');
    await page.getByLabel('答复分钟').fill('26');
    await action(page,'记录人工答复').click();
    await seatAvailable(page,latest+2);
    await page.getByLabel('办理结果').fill('同一服务号下确认核验');
    await page.getByLabel('办结分钟').fill('27');
    await action(page,'确认办结').click();
    await seatAvailable(page,latest+3);
  });
  await assist.helperAfterClose();
  const history=await visitor.step('刷新后按需查原对话',async page => {
    const final=(await query(origin,'supervision')).revision;
    await page.reload();
    await dataAvailable(page,final);
    await title(page,'已办结').waitFor();
    const decision=await page.getByText(/由账务席作出业务决定 · 综合二席协助说明/).innerText();
    await action(page,'查看本次咨询记录').click();
    const table=page.getByRole('table',{ name:'咨询上下文' });
    await table.getByText('普通账单已经人工核验').waitFor();
    await table.getByText('本期按新金额缴费，下月不再补扣，可照此操作').waitFor();
    return { decision,log:await table.innerText() };
  },{ navigation:true });
  return { history,firstScreen,thread,staleView,stale,guidance };
}
function makeAssist(seat,helper,origin) {
  const result={};
  result.originate=() => seat.step('原席在接待中请另一席协助',async page => {
    await page.getByLabel('协助坐席').selectOption('G2');
    await page.getByLabel('需要说明的内容').fill('请用通俗表述说明本期账单差额');
    await page.getByLabel('办理分钟').fill('21');
    await action(page,'请另一席协助说明').click();
    await seatAvailable(page,8);
    await page.getByRole('table',{ name:'本席发出的协助' }).getByText('等待回应').waitFor();
    assert.equal((await query(origin,'seat?id=P1')).active.id,'R00001');
    assert.equal((await query(origin,'seat?id=P1')).next,null);
  });
  result.helperOpens=() => helper.step('打开另一席当前待办',async page => {
    await page.goto(origin+'/seat/G2');
    await title(page,'当前待办').waitFor();
    const task=page.locator('[data-task-list]');
    await task.getByRole('heading',{ name:/A00001 · 来自账务席/ }).waitFor();
    await task.getByText('当前应由本席回应',{ exact:true }).waitFor();
    const body=await page.locator('main').innerText();
    assert.equal(body.includes('请用通俗表述说明本期账单差额'),false,'未进入协助就显示了交办正文');
    assert.equal(body.includes('账单差额需要通俗解释'),false);
    assert.equal((await query(origin,'seat?id=G2')).active,undefined);
    return { text:body };
  },{ navigation:true });
  result.helperAnswers=() => helper.step('进入协助正文并回应',async page => {
    await action(page,'进入协助').click();
    await page.getByRole('heading',{ name:/协助 A00001/ }).waitFor();
    await page.getByText('交办说明：请用通俗表述说明本期账单差额',{ exact:true }).waitFor();
    await page.getByLabel('给住户的说明').fill('差额来自上月补扣，可以按新金额缴费');
    await page.getByLabel('回应分钟').fill('23');
    await action(page,'提交协助说明').click();
    await page.getByText('已有反馈',{ exact:true }).waitFor();
    await page.getByText('差额来自上月补扣，可以按新金额缴费',{ exact:true }).waitFor();
    return { text:await page.locator('.assist-body').innerText() };
  });
  result.correct=() => seat.step('原席更正要解释的内容',async page => {
    await action(page,'查看 A00001').click();
    await page.getByText('交办说明：请用通俗表述说明本期账单差额',{ exact:true }).waitFor();
    await page.getByLabel('更正后的说明').fill('差额来自上月补扣；本期按新金额缴费，下月不再补扣');
    await page.getByLabel('更正分钟').fill('24');
    await action(page,'更正需说明的内容').click();
    await page.getByText('先前反馈 · 第 8 版（已过时）',{ exact:true }).waitFor();
    await page.getByText('差额来自上月补扣，可以按新金额缴费',{ exact:true }).waitFor();
    await action(page,'更新坐席').click();
    await seatAvailable(page,10);
    await page.getByRole('table',{ name:'本席发出的协助' }).getByText('原席已更正').waitFor();
  });
  result.helperCorrected=() => helper.step('协助席刷新看到过时反馈',async page => {
    await action(page,'刷新协助').click();
    await page.getByText('原席已更正为第 10 版；你先前按第 8 版提交的说明已过时，不能作为正式答复。',{ exact:true }).waitFor();
    await page.getByText('先前反馈 · 第 8 版（已过时）',{ exact:true }).waitFor();
    await page.getByText('这条反馈基于第 8 版，原席已更正为第 10 版，不可作为正式答复。',{ exact:true }).waitFor();
    assert.equal(await page.getByRole('button',{ name:'采用为正式答复' }).count(),0);
    return { text:await page.locator('.assist-body').innerText() };
  });
  result.helperRefresh=() => helper.step('按新版本重新回应',async page => {
    await page.getByLabel('给住户的说明').fill('本期按新金额缴费，下月不再补扣，可照此操作');
    await page.getByLabel('回应分钟').fill('25');
    await action(page,'提交协助说明').click();
    await page.locator('.assist-body').getByText('本期按新金额缴费，下月不再补扣，可照此操作').waitFor();
    await page.getByText('已有反馈',{ exact:true }).waitFor();
    assert.equal(await page.getByText('先前反馈 · 第 8 版（已过时）').count(),1);
    assert.equal(await page.getByText(/这条反馈基于第 8 版/).count(),1);
    return { text:await page.locator('.assist-body').innerText() };
  });
  result.helperRereads=() => helper.step('刷新后仍看到该由谁操作',async page => {
    await action(page,'刷新协助').click();
    await page.getByText('当前应由账务席核对并采用这条反馈。',{ exact:true }).waitFor();
    assert.equal(await page.getByRole('button',{ name:'采用为正式答复' }).count(),0,
      '协助席不应替原席采用答复');
    assert.equal(await page.getByText('给住户的说明',{ exact:true }).count(),1,
      '协助席仍可按新版重答');
  });
  result.helperAfterClose=() => helper.step('办结后待协助与正式答复分开',async page => {
    await action(page,'刷新协助').click();
    await page.getByText('业务已办结，已作为正式答复的内容仍可核对',{ exact:true }).waitFor();
    assert.equal(await page.getByRole('button',{ name:'提交协助说明' }).count(),0);
    await action(page,'刷新当前待办').click();
    await page.getByText('当前没有待办。',{ exact:true }).waitFor();
    const closed=page.locator('[data-assist="A00001"]');
    await closed.getByText('业务已办结，已作为正式答复的内容仍可核对',{ exact:true }).waitFor();
    await closed.getByRole('button',{ name:'核对 A00001' }).click();
    await closed.getByText('协助反馈 · 第 10 版',{ exact:true }).waitFor();
    await closed.getByText('本期按新金额缴费，下月不再补扣，可照此操作',{ exact:true }).waitFor();
    await closed.getByText('先前反馈 · 第 8 版（已过时）',{ exact:true }).waitFor();
    assert.equal(await closed.getByRole('button',{ name:'采用为正式答复' }).count(),0);
  });
  return result;
}
async function reports(audit,origin) {
  await audit.step('复盘先显示摘要',async page => {
    await page.goto(origin+'/report');
    await title(page,'班次复盘').waitFor();
    assert.equal(await page.getByRole('table',{ name:'冻结后的查证范围' }).count(),0);
  },{ navigation:true });
  await audit.step('查询时段和绘制趋势',async page => {
    await action(page,'查看各时段').click();
    await action(page,'绘制接待走势').click();
    await page.locator('canvas').waitFor();
  });
  const csv=await audit.step('下载复盘口径的 CSV',async page => {
    const response=page.waitForEvent('download');
    await page.getByRole('link',{ name:'下载此范围 CSV' }).click();
    const artifact=await response;
    const parts=[];
    for await (const piece of await artifact.createReadStream()) parts.push(piece);
    return Buffer.concat(parts).toString();
  });
  const pulse=await query(origin,'pulse?version=14');
  assert.deepEqual(pulse.bins.map(row => [row.requests,row.claims,row.resolved,row.waitingAfter]),
    [[2,1,0,1],[0,1,2,0]]);
  const initialWait=await query(origin,'wait-marks?version=3');
  assert.deepEqual(initialWait.queue.map(row => [row.id,row.waited]),[['R00001',9],['R00002',0]]);
  const assists=await query(origin,'archive?id=R00001');
  return { csv,pulse,initialWait,assists:assists.assists.map(row => [row.id,row.from,row.to,
    row.status,row.version,row.answer && row.answer.version,row.superseded.length,
    row.hint]),final:await query(origin,'supervision') };
}
async function track(browser,mode) {
  const server=listen(resolve('dist',mode));
  const origin=await showOrigin(server);
  const clients=[];
  try {
    for (const mobile of [true,true,false,false]) clients.push(await browserView(browser,{ mobile }));
    const [visitor,urgent,seat,helper]=clients;
    await begin(visitor,origin);
    const assist=await reception(urgent,seat,helper,visitor,origin);
    const result=await reports(clients[3],origin);
    const captures=await Promise.all(clients.map(client => client.finish()));
    for (const report of captures) {
      assert.deepEqual(report.faults,[]);
      assert.equal(report.steps.some(row => row.overflow),false);
      assert.ok(report.execution.length);
    }
    return { outcome:{ assist,...result },captures };
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await new Promise(done => server.close(done));
  }
}
const assistSteps=['打开另一席当前待办','进入协助正文并回应'];
function assistStep(measured,title) {
  const helper=measured.captures[3];
  const row=helper.steps.find(step => step.title === title);
  assert.ok(row,'缺少步骤 '+title);
  return row;
}
function firstScreenBytes(row) {
  return row.scripts.body;
}
function checkAssistBudget(measured) {
  const firstScreen=assistStep(measured,assistSteps[0]);
  const thread=assistStep(measured,assistSteps[1]);
  assert.ok(firstScreenBytes(firstScreen) <= 18*1024,
    '未进入协助的普通席首屏脚本正文 '+firstScreenBytes(firstScreen)+' 字节');
  assert.ok(firstScreen.data.paths.includes('/api/seat'),'待办首屏应读取坐席待办');
  assert.equal(firstScreen.data.paths.includes('/api/assist'),false,'未点协助却提前读取协助正文');
  assert.equal(firstScreen.scripts.paths.some(path => /assist-view/.test(path)),false);
  assert.ok(thread.scripts.paths.some(path => /\/assist-view-/.test(path)),
    '进入协助正文时没有读取协助脚本');
  assert.ok(thread.data.paths.includes('/api/assist'),'进入协助正文时应读取该笔协助');
  const helper=measured.captures[3];
  const index=helper.steps.indexOf(thread);
  assert.equal(helper.steps.slice(0,index).some(step =>
    step.data.paths.some(path => /\/api\/assist/.test(path))),false);
  const seat=measured.captures[2];
  const seatFirst=seat.steps.find(step => step.title === '账务席领取并办结争议来件');
  assert.ok(seatFirst,'缺少坐席首屏步骤');
  assert.equal(seatFirst.scripts.paths.some(path => /assist-view/.test(path)),false,
    '未点协助的坐席首屏不应读取协助正文脚本');
  assert.equal(seatFirst.data.paths.some(path => /\/api\/assist/.test(path)),false,
    '未点协助的坐席首屏不应读取协助正文');
  const deskFirst=seatFirst;
  assert.ok(deskFirst && firstScreenBytes(deskFirst) <= 18*1024,
    '普通席首屏脚本正文 '+firstScreenBytes(deskFirst)+' 字节');
  return { first:{ scripts:firstScreen.scripts,data:firstScreen.data,paints:firstScreen.paints },
    thread:{ scripts:thread.scripts,data:thread.data,paints:thread.paints } };
}
function checkBudget(manifest,measured) {
  const [visitor]=measured.captures;
  const first=visitor.steps[0];
  const loaded=manifest.chunks.filter(row => first.scripts.paths.includes(row.file));
  assert.ok(loaded.length > 0);
  const blocked=/\/(?:seat|report|pulse-view|wait-review|series|event-trace|transcript|task-list|assist-view)\.js$/;
  assert.equal(loaded.some(row => row.modules.some(file => blocked.test(file))),false);
  const trend=measured.captures[3].steps.find(row => row.title === '查询时段和绘制趋势');
  assert.ok(trend.scripts.paths.some(path => path.includes('/series-')));
  assert.ok(trend.data.paths.includes('/api/pulse'));
  assert.ok(first.scripts.body > 0);
}

const browser=await chromium.launch({ args:['--no-sandbox','--disable-dev-shm-usage'] });
try {
  const manifest=JSON.parse(await readFile('dist/split/manifest.json','utf8'));
  const split=await track(browser,'split');
  const single=await track(browser,'single');
  assert.deepEqual(split.outcome,single.outcome);
  checkBudget(manifest,split);
  const assist=checkAssistBudget(split);
  const compact=split.captures[0].steps[0].scripts.body;
  const full=single.captures[0].steps[0].scripts.body;
  assert.ok(compact < full*.72,`首屏脚本正文：拆包 ${compact}，整包 ${full}`);
  console.log(JSON.stringify({ chromium:browser.version(),coldScriptBytes:{ split:compact,single:full },
    assist,split:split.captures,single:single.captures,business:split.outcome },null,2));
} finally {
  await browser.close();
}
