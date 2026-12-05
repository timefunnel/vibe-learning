import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileTools, startCodexAgent } from './codex-agent.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-codex-'));
  const project = path.join(dir, 'project');
  fs.mkdirSync(path.join(project, 'files'), { recursive: true });
  fs.writeFileSync(path.join(project, 'topic.json'), '{"title":"学习"}');
  fs.writeFileSync(path.join(dir, 'private.txt'), 'private-marker');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, project };
}

test('读取限制阻止上级路径和符号链接，明确授权后才能读取', t => {
  const { dir, project } = fixture(t);
  fs.symlinkSync(path.join(dir, 'private.txt'), path.join(project, 'linked.txt'));
  const files = createFileTools({ cwd: project });
  assert.match(files.call('read_file', { path: 'topic.json' })[0].text, /学习/);
  assert.throws(() => files.call('read_file', { path: '../private.txt' }), /拒绝读取/);
  assert.throws(() => files.call('read_file', { path: 'linked.txt' }), /拒绝读取/);
  const authorized = createFileTools({ cwd: project, sources: [path.join(dir, 'private.txt')] });
  assert.match(authorized.call('read_file', { path: '../private.txt' })[0].text, /private-marker/);
});

test('只允许写 files，研究调用只读，扩大读取也不扩大写入', t => {
  const { dir, project } = fixture(t);
  const files = createFileTools({ cwd: project, writable: true, readAnywhere: true });
  files.call('write_file', { path: 'files/笔记/浮力.txt', content: '浮力' });
  assert.equal(fs.readFileSync(path.join(project, 'files/笔记/浮力.txt'), 'utf8'), '浮力');
  assert.throws(() => files.call('write_file', { path: 'topic.json', content: 'bad' }), /拒绝写入/);
  assert.throws(() => files.call('write_file', { path: '../private.txt', content: 'bad' }), /拒绝写入/);
  fs.symlinkSync(dir, path.join(project, 'files/external'));
  assert.throws(() => files.call('write_file', { path: 'files/external/new.txt', content: 'bad' }), /符号链接/);
  assert.equal(fs.existsSync(path.join(dir, 'new.txt')), false);
  const readonly = createFileTools({ cwd: project });
  assert.throws(() => readonly.call('write_file', { path: 'files/no.txt', content: 'bad' }), /只读/);
  assert.equal(readonly.specs.some(s => s.name === 'write_file'), false);
});

test('保存到硬链接路径不会改写外部原文件', t => {
  const { dir, project } = fixture(t);
  fs.linkSync(path.join(dir, 'private.txt'), path.join(project, 'files/hardlink.txt'));
  createFileTools({ cwd: project, writable: true }).call('write_file', { path: 'files/hardlink.txt', content: '学习资料' });
  assert.equal(fs.readFileSync(path.join(dir, 'private.txt'), 'utf8'), 'private-marker');
  assert.equal(fs.readFileSync(path.join(project, 'files/hardlink.txt'), 'utf8'), '学习资料');
});

function fakeServer(t, mode) {
  const fixtureData = fixture(t);
  const executable = path.join(fixtureData.dir, 'codex-test');
  fs.writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline');
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({id:msg.id,result:{}});
  if (msg.method === 'config/read') send({id:msg.id,result:{config:{mcp_servers:{}}}});
  if (msg.method === 'thread/start') send({id:msg.id,result:{thread:{id:'test'},model:'configured-model'}});
  if (msg.method === 'turn/start') {
    send({id:msg.id,result:{turn:{id:'turn'}}});
    send({method:'item/started',params:{item:{type:'agentMessage',id:'answer',phase:'final_answer'}}});
    send({method:'item/agentMessage/delta',params:{itemId:'answer',delta:'{"ok":'}});
    if (${JSON.stringify(mode)} === 'exit') return setTimeout(()=>process.exit(1),10);
    if (${JSON.stringify(mode)} === 'hang') return;
    send({method:'item/agentMessage/delta',params:{itemId:'answer',delta:'true}'}});
    send({method:'item/completed',params:{item:{type:'agentMessage',id:'answer',phase:'final_answer',text:'{"ok":true}'}}});
    send({method:'turn/completed',params:{turn:{status:${JSON.stringify(mode)} === 'failed' ? 'failed' : 'completed',error:${JSON.stringify(mode)} === 'failed' ? {message:'upstream rejected'} : null}}});
  }
});
`, { mode: 0o755 });
  const old = process.env.VIBE_LEARNING_CODEX;
  process.env.VIBE_LEARNING_CODEX = executable;
  t.after(() => { if (old === undefined) delete process.env.VIBE_LEARNING_CODEX; else process.env.VIBE_LEARNING_CODEX = old; });
  return fixtureData;
}

test('逐段输出并且只在最终成功事件后返回成功', async t => {
  const { project } = fakeServer(t, 'success');
  const deltas = [];
  const result = await startCodexAgent({ cwd: project, tools: 'none', prompt: 'test', onDelta: d => deltas.push(d) }).done;
  assert.deepEqual(result, { text: '{"ok":true}', model: 'configured-model' });
  assert.deepEqual(deltas, ['{"ok":', 'true}']);
});

test('部分回答后进程异常退出必须报错，不能伪装成功', async t => {
  const { project } = fakeServer(t, 'exit');
  const result = await startCodexAgent({ cwd: project, tools: 'none', prompt: 'test' }).done;
  assert.equal(result.error, 'upstream_error');
  assert.equal(result.text, '{"ok":');
});

test('停止回答会结束调用并返回 cancelled', async t => {
  const { project } = fakeServer(t, 'hang');
  let run;
  run = startCodexAgent({ cwd: project, tools: 'none', prompt: 'test', onDelta: () => run.kill() });
  const result = await run.done;
  assert.equal(result.error, 'cancelled');
});

test('即使收到完整文本，最终失败状态仍必须报错', async t => {
  const { project } = fakeServer(t, 'failed');
  const result = await startCodexAgent({ cwd: project, tools: 'none', prompt: 'test' }).done;
  assert.equal(result.error, 'upstream_error');
  assert.equal(result.message, 'upstream rejected');
  assert.equal(result.text, '{"ok":true}');
});
