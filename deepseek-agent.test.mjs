import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runDeepSeekLoop } from './deepseek-loop.mjs';
import { startDeepSeekAgent, resolveEngine } from './deepseek-agent.mjs';

// 确定性协议桩：验证消费者依据最终状态判定，而非文本是否完整。
class Assembler {
  constructor() { this.content = []; }
  push(c) { if (c.block) this.content.push(c.block); if (c.replayState) this.replayState = c.replayState; }
  blocks() { return this.content; }
  message(source) { return { role: 'assistant', content: this.content, source: { kind: 'model', ...source } }; }
}
const text = text => ({ type: 'text-delta', text });
const finish = kind => ({ type: 'finish', reason: { kind } });
function loop(stream, extra = {}) {
  return runDeepSeekLoop({ llm: { stream }, BlockAssembler: Assembler, provider: 'commandcode', model: 'exact-model', reasoningEffort: 'high', prompt: 'test', specs: [], callTool: async () => { throw new Error('不应调用'); }, signal: new AbortController().signal, emit: () => {}, ...extra });
}
test('只接受最终 stop；无终态、截断、失败均不能把完整文本当成功', async () => {
  const result = await loop(async function* () { yield text('完整回答'); yield finish('stop'); });
  assert.equal(result.text, '完整回答');
  for (const kind of [null, 'max-tokens', 'error', 'aborted']) {
    await assert.rejects(loop(async function* () { yield text('完整回答'); if (kind) yield finish(kind); }));
  }
});
test('工具循环保留 replay、传回显式工具错误，清除进度文本并坚持同一通道模型', async () => {
  let calls = 0;
  const events = [];
  const replayState = { native: 'opaque' };
  const result = await loop(async function* (options) {
    assert.equal(options.provider, 'commandcode'); assert.equal(options.model, 'exact-model');
    if (!calls++) {
      yield text('查之前的说明');
      yield { type: 'block-end', block: { type: 'reasoning', text: '不应展示的推理' } };
      yield { type: 'block-end', block: { type: 'tool-call', id: 't1', name: 'read_file', arguments: '{"path":"../private"}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' }, replayState };
    } else {
      assert.deepEqual(options.messages[1].source.replayState, replayState);
      assert.equal(options.messages[2].isError, true);
      assert.match(options.messages[2].content[0].text, /越界/);
      yield text('最终答案'); yield finish('stop');
    }
  }, { specs: [{ name: 'read_file' }], callTool: async () => { throw new Error('路径越界'); }, emit: e => events.push(e) });
  assert.equal(result.text, '最终答案');
  assert(events.some(e => e.reset));
  assert(!JSON.stringify(events).includes('不应展示的推理'));
});
test('截断的工具请求不会执行；未知工具只返回明确错误', async () => {
  let executed = false;
  await assert.rejects(loop(async function* () {
    yield { type: 'block-end', block: { type: 'tool-call', id: 'bad', name: 'shell', arguments: '{}' } };
    yield finish('max-tokens');
  }, { callTool: async () => { executed = true; } }));
  assert.equal(executed, false);
});
test('中途取消不会执行下一步或返回成功', async () => {
  const controller = new AbortController();
  await assert.rejects(loop(async function* () { yield text('部分'); controller.abort(new Error('已取消')); yield finish('stop'); }, { signal: controller.signal }), /已取消/);
});
test('未知通道不会回退到 Codex', async () => {
  await assert.rejects(resolveEngine('unknown'), /未知/);
  const r = await startDeepSeekAgent({ engine: { id: 'unknown', model: 'x' } }).done;
  assert.equal(r.error, 'upstream_error');
});

test('进程桥接拒绝部分退出和通道错配，取消保留部分输出', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-bridge-test-'));
  try {
    const fixture = path.join(cwd, 'fake.mjs');
    fs.writeFileSync(fixture, `import fs from 'node:fs'; import readline from 'node:readline';
const send=m=>fs.writeSync(3,JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);send({delta:'部分回答'});
 if(m.prompt==='exit')process.exit(2);
 if(m.prompt==='mismatch')send({done:true,text:'答案',provider:'deepseek-account',model:m.model});
});`);
    const run = prompt => startDeepSeekAgent({ cwd, engine: { id: 'commandcode', model: 'fixed' }, prompt, tools: 'none', runtimeCommand: [process.execPath, fixture] });
    const exit = await run('exit').done; assert.equal(exit.error, 'upstream_error'); assert.equal(exit.text, '部分回答');
    const mismatch = await run('mismatch').done; assert.equal(mismatch.error, 'upstream_error'); assert.match(mismatch.message, /不一致/);
    let cancel;
    const partial = new Promise(resolve => { cancel = startDeepSeekAgent({ cwd, engine: { id: 'commandcode', model: 'fixed' }, prompt: 'wait', tools: 'none', runtimeCommand: [process.execPath, fixture], onDelta: resolve }); });
    await partial; cancel.kill(); const cancelled = await cancel.done; assert.equal(cancelled.error, 'cancelled'); assert.equal(cancelled.text, '部分回答');
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});
