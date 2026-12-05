// Node 主服务与 dsh 原生 LLM 进程之间的独立管道；不启动 dsh coding agent。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createFileTools } from './file-tools.mjs';
import { codexErrorCode } from './codex-agent.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEEPSEEK_IDS = ['deepseek-account', 'deepseek-official', 'commandcode'];
export function dshInstallation() {
  const app = process.env.VIBE_LEARNING_DSH_APP || ['/Applications/DeepSeek Harness.app', path.join(os.homedir(), 'Applications/DeepSeek Harness.app')].find(p => fs.existsSync(p));
  if (!app) throw new Error('找不到 DeepSeek Harness.app，请先安装并在 dsh 中配置通道');
  const executable = path.join(app, 'Contents/MacOS/DeepSeek Harness');
  const root = path.join(app, 'Contents/Resources/app.asar/dsh');
  if (!fs.existsSync(executable)) throw new Error('DeepSeek Harness 安装不完整');
  return { executable, root };
}

export function startDeepSeekAgent({ prompt, cwd, engine, tools = 'learn', sources = [], readAnywhere = false, onDelta = () => {}, onStatus = () => {}, catalog = false, runtimeCommand }) {
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  let child, over = false, text = '', timer;
  const finish = result => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    resolveDone(result);
    if (!child) return;
    child.stdin.end();
    child.kill('SIGTERM');
    const stop = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 3000);
    stop.unref();
  };
  try {
    if (!catalog && (!engine || !DEEPSEEK_IDS.includes(engine.id) || !engine.model)) throw new Error('DeepSeek 通道或模型无效');
    const install = runtimeCommand ? { executable: runtimeCommand[0], root: '' } : dshInstallation();
    const args = runtimeCommand ? runtimeCommand.slice(1) : ['--expose-internals', path.join(HERE, 'deepseek-runtime.mjs')];
    const files = catalog || tools === 'none' ? null : createFileTools({ cwd, sources, readAnywhere, writable: tools === 'learn' });
    child = spawn(install.executable, args, { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VIBE_LEARNING_DSH_ROOT: install.root }, stdio: ['pipe', 'ignore', 'ignore', 'pipe'] });
    const send = msg => { if (!over && !child.stdin.destroyed) child.stdin.write(JSON.stringify(msg) + '\n'); };
    child.on('error', e => finish({ error: 'upstream_error', message: e.message, text }));
    child.stdin.on('error', e => { if (!over) finish({ error: 'upstream_error', message: e.message, text }); });
    child.on('close', (code, signal) => { if (!over) finish({ error: 'upstream_error', message: `DeepSeek 在完成回答前退出（${signal || code}）`, text }); });
    readline.createInterface({ input: child.stdio[3] }).on('line', line => {
      if (over) return;
      try {
        const msg = JSON.parse(line);
        if (typeof msg.delta === 'string') { text += msg.delta; onDelta(msg.delta); }
        else if (msg.status) { if (msg.reset) text = ''; onStatus(msg.status); }
        else if (msg.type === 'tool') {
          try {
            if (!files || !files.specs.some(s => s.name === msg.name)) throw new Error('本次调用未授权该文件工具');
            send({ type: 'tool-result', id: msg.id, result: files.call(msg.name, msg.args) });
          } catch (e) { send({ type: 'tool-result', id: msg.id, error: e.message }); }
        } else if (msg.error) finish({ error: msg.error === 'cancelled' ? 'cancelled' : codexErrorCode(msg.code + ' ' + msg.message), message: msg.message, text });
        else if (msg.done === true) {
          if (catalog) {
            if (!Array.isArray(msg.engines) || msg.engines.some(e => !DEEPSEEK_IDS.includes(e.id) || !e.model || !e.label)) throw new Error('DeepSeek 通道目录格式错误');
            finish({ engines: msg.engines });
          } else {
            if (typeof msg.text !== 'string' || !msg.text.trim()) throw new Error('DeepSeek 返回空回答');
            if (msg.provider !== engine.id || msg.model !== engine.model) throw new Error('DeepSeek 返回的通道或模型与选择不一致');
            finish({ text: msg.text, model: msg.model, provider: msg.provider });
          }
        } else throw new Error('DeepSeek 桥接返回未知消息');
      } catch (e) { finish({ error: 'upstream_error', message: e.message, text }); }
    });
    timer = setTimeout(() => finish({ error: 'network', message: catalog ? '读取 dsh 通道超过 45 秒未完成' : 'DeepSeek 调用超过 10 分钟，已停止', text }), catalog ? 45000 : 600000);
    send(catalog ? { type: 'catalog' } : { type: 'run', prompt, provider: engine.id, model: engine.model, reasoningEffort: engine.reasoningEffort || 'high', tools, specs: files?.specs || [] });
  } catch (e) { finish({ error: 'upstream_error', message: e.message, text }); }
  return { done, kill: () => finish({ error: 'cancelled', message: '已停止回答', text }) };
}

let cached, loading;
export async function engineCatalog() {
  if (cached && Date.now() - cached.at < 15000) return cached.value;
  if (loading) return loading;
  loading = (async () => {
    const r = await startDeepSeekAgent({ catalog: true, cwd: HERE }).done;
    const value = { default: 'codex', engines: [{ id: 'codex', label: 'Codex', model: process.env.VIBE_LEARNING_MODEL || '', modelName: '本机 Codex 模型' }, ...(r.engines || [])], ...(r.error ? { deepseekError: r.message } : {}) };
    cached = { at: Date.now(), value };
    return value;
  })();
  try { return await loading; } finally { loading = null; }
}

export async function resolveEngine(id = 'codex') {
  if (id === 'codex') return { id: 'codex' };
  if (!DEEPSEEK_IDS.includes(id)) throw new Error('未知 AI 通道');
  const cat = await engineCatalog();
  const engine = cat.engines.find(e => e.id === id);
  if (!engine) throw new Error(cat.deepseekError || '所选 DeepSeek 通道尚未配置或已停用，请在 dsh 中检查');
  return { id: engine.id, model: engine.model, reasoningEffort: engine.reasoningEffort };
}
