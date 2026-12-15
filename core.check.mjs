import assert from 'node:assert/strict';
import { createSession, restoreSession, SESSION_FORMAT_VERSION } from './.test-session.mjs';
import { branchAsAssistant, locate, summarizeTools } from './core.js';

function fixture() {
  const events = [];
  const add = (type, data, surfaceOp) => events.push({type,seq:events.length,time:1,data,...(surfaceOp ? {surfaceOp}:{})});
  add('turn/start',{turn:1});
  add('step/start',{turn:1,step:1});
  add('request/header',{header:{config:{provider:'p',model:'m'}},reason:'initial'});
  add('user/message',{id:'u',role:'user',source:{kind:'user'},content:[{type:'text',text:'原始任务'}]},'append');
  add('assistant/message',{turn:1,step:1,stream:[],usage:{inputTokens:2,outputTokens:3},message:{id:'a',role:'assistant',source:{kind:'model',provider:'p',model:'m',replayState:{old:true}},content:[{type:'reasoning',text:'旧思考'},{type:'text',text:'旧回答'},{type:'text',text:'第二段'}]}},'append');
  add('step/end',{turn:1,step:1});
  add('turn/end',{turn:1,reason:{kind:'completed'}});
  add('turn/start',{turn:2});
  return {events,session:{id:'source',cwd:'C:\\tmp'}};
}

const snapshot = fixture();
const original = structuredClone(snapshot);
const calls = [];
let request, persisted, uid=0;
const deps = {
  readSession: async () => snapshot,
  uuid: () => `test-${++uid}`,
  create: async value => {
    calls.push('create');
    request = value;
    const header={version:SESSION_FORMAT_VERSION,id:value.sessionId,createdAt:1,...value.meta};
    return {agent:{session:createSession(value.sessionId,value.seed,header,value.inheritedEventCount)},dispose:async()=>{calls.push('dispose');}};
  },
  flush: async session => {
    calls.push('flush');
    persisted = JSON.parse(JSON.stringify({header:session.header,events:session.snapshotEvents(),count:session.inheritedEventCount}));
    return true;
  },
  attach: async () => { calls.push('attach'); },
};
const text='你好\n\n第二行';
const expected=locate(snapshot.events,'a').text;
const result=await branchAsAssistant(deps,'source','a',text,expected);
assert.equal(result.ok,true);
assert.deepEqual(calls,['create','flush','attach']);
assert.equal(request.inheritedEventCount,4);
assert.deepEqual(request.seed.slice(0,4),original.events.slice(0,4));
assert.deepEqual(snapshot,original);
const restored=restoreSession(result.sessionId,persisted.events,persisted.header,persisted.count);
const messages=restored.deriveMessages();
assert.deepEqual(messages.map(m=>[m.role,m.content.map(b=>b.text)]),[['user',['原始任务']],['assistant',[text]]]);
assert.equal(messages.at(-1).source.replayState,undefined);
assert.equal(restored.requestHeader().config.model,'m');
assert.equal(restored.snapshotEvents().findLast(e=>e.type==='turn/end').data.turn,1);
assert.equal(restored.snapshotEvents().filter(e=>e.type==='turn/start').length,1);

calls.length=0;
await assert.rejects(()=>branchAsAssistant(deps,'source','a','新文本','过期原文'),/原文已变化/);
const incomplete=fixture(); incomplete.events=incomplete.events.slice(0,6);
await assert.rejects(()=>branchAsAssistant({...deps,readSession:async()=>incomplete},'source','a',text,expected),/尚未正常结束/);
const complex=fixture(); complex.events[4].data.message.content.push({type:'tool-call',id:'t',name:'tool',arguments:'{}'});
await assert.rejects(()=>branchAsAssistant({...deps,readSession:async()=>complex},'source','a',text,expected),/不支持工具调用/);
assert.deepEqual(calls,[]);
const failed=await branchAsAssistant({...deps,flush:async()=>false},'source','a',text,expected);
assert.equal(failed.ok,false);
assert.deepEqual(calls,['create','dispose']);
// Real-log shape: seq numbers have gaps and ignorable events sit between the
// settled final reply and its closers — the reply must remain editable.
const gappy = { events: [], session: { id: 'gappy', cwd: 'C:\\tmp' } };
{
  let s = 10;
  const add = (type, data, surfaceOp) => gappy.events.push({ type, seq: (s += 3), time: 1, data, ...(surfaceOp ? { surfaceOp } : {}) });
  add('turn/start', { turn: 1 });
  add('step/start', { turn: 1, step: 1 });
  add('request/header', { header: { config: { provider: 'p', model: 'm' } }, reason: 'initial' });
  add('user/message', { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '任务' }] }, 'append');
  add('assistant/message', { turn: 1, step: 1, stream: [], message: { id: 'a2', role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: '最终回复' }] } }, 'append');
  add('session/compaction-note', { ignored: true });
  add('step/end', { turn: 1, step: 1 });
  add('session/compaction-note', { ignored: true });
  add('turn/end', { turn: 1, reason: { kind: 'completed' } });
}
const gappyExpected = locate(gappy.events, 'a2').text;
const gappyResult = await branchAsAssistant({ ...deps, readSession: async () => gappy }, 'gappy', 'a2', '替换后', gappyExpected);
assert.equal(gappyResult.ok, true);
const gappySeedSeqs = request.seed.map(e => e.seq);
assert.ok(gappySeedSeqs.every((v, i) => i === 0 || v > gappySeedSeqs[i - 1]), 'seed seq must stay strictly increasing');
assert.ok(request.seed.some(e => e.type === 'turn/end'), 'seed carries the turn closer');

// A non-final reply in the same turn must still be refused.
const twoReplies = { events: [], session: { id: 'two', cwd: 'C:\\tmp' } };
{
  let s = 0;
  const add = (type, data, surfaceOp) => twoReplies.events.push({ type, seq: s++, time: 1, data, ...(surfaceOp ? { surfaceOp } : {}) });
  add('turn/start', { turn: 1 });
  add('assistant/message', { turn: 1, step: 1, stream: [], message: { id: 'first', role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: '第一段' }] } }, 'append');
  add('step/end', { turn: 1, step: 1 });
  add('assistant/message', { turn: 1, step: 2, stream: [], message: { id: 'last', role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'text', text: '第二段' }] } }, 'append');
  add('step/end', { turn: 1, step: 2 });
  add('turn/end', { turn: 1, reason: { kind: 'completed' } });
}
await assert.rejects(() => branchAsAssistant({ ...deps, readSession: async () => twoReplies }, 'two', 'first', '改第一段', '第一段'), /回合末尾/);
const toolSummary = summarizeTools([
  { type: 'turn/start', seq: 0 },
  { type: 'tool/call', seq: 1, data: { name: 'read' } },
  { type: 'tool/call', seq: 2, data: { name: 'write' } },
  { type: 'tool/call', seq: 3, data: { name: 'write' } },
  { type: 'turn/end', seq: 4 },
], 0, 4);
assert.deepEqual(toolSummary.tools, [{ name: 'read', count: 1 }, { name: 'write', count: 2 }]);
assert.deepEqual(toolSummary.mutating, ['write']);
console.log('Assistant branch checks passed: canonical creation and restore, exact text, no extra user message, stale/complex rejection, failure disposal, gappy real-log editing, non-final rejection, rerun tool summary.');
