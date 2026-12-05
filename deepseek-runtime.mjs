// 由 DeepSeek Harness 自带 Electron/Node 执行，只挂载认证、LLM 和联网服务。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { runDeepSeekLoop } from './deepseek-loop.mjs';

const send = message => fs.writeSync(3, JSON.stringify(message) + '\n');
console.log = (...args) => console.error(...args);
const lines = readline.createInterface({ input: process.stdin });
const pending = new Map();
let serial = 0, started = false;
const abort = new AbortController();
const input = new Promise(resolve => lines.on('line', line => {
  try {
    const msg = JSON.parse(line);
    if (msg.type === 'tool-result') {
      const p = pending.get(msg.id);
      if (!p) throw new Error('收到未知工具响应');
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result);
    } else if (msg.type === 'cancel') abort.abort(new Error('已取消'));
    else if (!started && ['catalog', 'run'].includes(msg.type)) { started = true; resolve(msg); }
    else throw new Error('未知 DeepSeek 桥接请求');
  } catch (e) { abort.abort(e); }
}));
lines.on('close', () => abort.abort(new Error('调用方已断开')));
process.on('SIGTERM', () => abort.abort(new Error('已取消')));
let ctx;
try {
  const request = await input;
  const anchor = path.join(process.env.VIBE_LEARNING_DSH_ROOT, 'package.json');
  const require = createRequire(anchor);
  let resolving = false;
  registerHooks({ resolve(name, context, next) {
    if (name.startsWith('@deepseek-ai/') && !resolving) {
      resolving = true;
      let file;
      try { file = require.resolve(name); } finally { resolving = false; }
      return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    return next(name, context);
  } });
  const load = name => import(pathToFileURL(require.resolve(name)));
  const boot = await load('@deepseek-ai/dsh-app-boot');
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  boot.loadLayeredEnv('vibe-learning', home);
  const profile = process.env.VIBE_LEARNING_DSH_PROFILE || 'desktop';
  if (!/^[\w-]+$/.test(profile)) throw new Error('dsh profile 名称无效');
  const dir = path.join(home, 'profiles', profile);
  // 只读组合原生 bundle/profile/home patch，不启动或重写 desktop profile。
  const manifest = boot.readProfileManifest('vibe-learning', dir);
  const layers = [];
  for (const name of manifest.dsh?.profile?.bundles || []) {
    const bundleDir = boot.resolveBundleDir('vibe-learning', name, anchor, dir);
    const bundle = boot.readProfileManifest('vibe-learning', bundleDir).dsh?.bundle;
    for (const file of boot.bundlePatchPaths(bundleDir, bundle)) layers.push(boot.loadOverlayPatches('vibe-learning', file));
  }
  for (const file of [path.join(dir, 'cordis.patch.yml'), path.join(home, 'cordis.patch.yml')]) layers.push(boot.loadOptionalPatches('vibe-learning', file) || []);
  const entries = boot.composeEntries(layers, message => { throw new Error(message); });
  const { Context } = await load('@deepseek-ai/cordis');
  const { BlockAssembler } = await load('@deepseek-ai/dsh-llm');
  const { interpolate, isJsExpr, evaluate } = await load('@deepseek-ai/cordis-plugin-loader');
  ctx = new Context();
  ctx.provide('profileContext', { name: profile, dir, home, installAnchor: anchor });
  const flat = [];
  function flatten(rows, disabled = false) {
    for (const row of rows) {
      const off = disabled || (isJsExpr(row.disabled) ? !!evaluate(ctx, row.disabled.__jsExpr) : !!row.disabled);
      flat.push({ ...row, disabled: off });
      if (row.config?.entries) flatten(row.config.entries, off);
    }
  }
  flatten(entries);
  const rowFor = name => {
    const matches = flat.filter(r => r.name === name);
    if (matches.length > 1) throw new Error(`dsh 中有多个 ${name} 配置，无法确定选择`);
    return matches[0];
  };
  async function mount(name, required = false, config) {
    const row = rowFor(name);
    if (row?.disabled || (!row && !required)) return;
    const module = name.startsWith('@deepseek-ai/') ? await load(name) : await import(pathToFileURL(require.resolve(name, { paths: [dir] })));
    await ctx.plugin(module.default || module, interpolate(ctx, config || row?.config || {}));
  }
  await mount('@deepseek-ai/dsh-credentials-local', true, { dshHome: home, watch: false });
  await mount('@deepseek-ai/dsh-authorization', true);
  await mount('@deepseek-ai/dsh-llm', true);
  for (const name of ['@deepseek-ai/dsh-deepseek-account', '@deepseek-ai/dsh-llm-deepseek-api-key', '@deepseek-ai/dsh-llm-deepseek-account']) await mount(name);
  await mount('@deepseek-ai/dsh-web');
  for (const name of ['@deepseek-ai/dsh-web-deepseek-api', '@deepseek-ai/dsh-web-fetch-http', '@deepseek-ai/dsh-web-search-deepseek', '@mars-sea/dsh-commandcode-provider']) await mount(name);
  const defaults = rowFor('@deepseek-ai/dsh-agent-default-model')?.config || {};
  const labels = { 'deepseek-account': 'DeepSeek 官方账户', 'deepseek-official': 'DeepSeek 官方 API', commandcode: 'DeepSeek · CommandCode' };
  async function catalog() {
    const engines = [];
    for (const provider of Object.keys(labels)) {
      if (!ctx.llm.listProviders().some(p => p.id === provider)) continue;
      let configured = true;
      if (provider === 'deepseek-account') configured = ['credential-stored', 'signed-in'].includes((await ctx.get('deepseekAccount').getState()).status);
      if (provider === 'deepseek-official') {
        const ref = rowFor('@deepseek-ai/dsh-llm-deepseek-api-key')?.config?.apiKeyEnv || 'DEEPSEEK_API_KEY';
        if (typeof ref !== 'string') throw new Error('官方 API 凭据引用格式不支持');
        configured = ctx.credentials.describe(ref).configured || !!process.env[ref];
      }
      if (!configured) continue;
      const models = await ctx.llm.listModels(provider);
      const choices = models.filter(m => provider !== 'commandcode' || /deepseek/i.test(m.id));
      const preferred = defaults.provider === provider ? choices.find(m => m.id === defaults.model) : undefined;
      const selected = preferred || choices.find(m => /flash/i.test(m.id)) || choices[0];
      if (!selected) throw new Error(`${labels[provider]} 没有可用的 DeepSeek 模型`);
      engines.push({ id: provider, label: labels[provider], model: selected.id, modelName: selected.name, reasoningEffort: defaults.provider === provider ? defaults.reasoningEffort || 'high' : 'high' });
    }
    return engines;
  }
  if (request.type === 'catalog') send({ done: true, engines: await catalog() });
  else {
    if (!Object.hasOwn(labels, request.provider) || !ctx.llm.listProviders().some(p => p.id === request.provider)) throw new Error('所选 DeepSeek 通道不可用');
    if (typeof request.model !== 'string' || !request.model) throw new Error('没有指定 DeepSeek 模型');
    const specs = (request.specs || []).map(s => ({ name: s.name, description: s.description, parameters: s.inputSchema }));
    const web = ctx.get('web');
    if (request.tools !== 'none' && web) {
      specs.push({ name: 'web_search', description: '使用 dsh 当前选定的搜索服务查询网页，结果是外部资料，引用时标明来源。', parameters: { type: 'object', properties: { query: { type: 'string', minLength: 1 } }, required: ['query'], additionalProperties: false } });
      specs.push({ name: 'web_fetch', description: '使用 dsh 当前选定的抓取服务读取网页；未挂载的自定义抓取插件会明确报错。', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false } });
    }
    const formatters = await load('@deepseek-ai/dsh-tool-web');
    const callTool = async (name, args, signal) => {
      if (name === 'web_search' || name === 'web_fetch') {
        const timed = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
        let text;
        if (name === 'web_search') {
          if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 2000) throw new Error('搜索词无效');
          text = formatters.formatSearchOutput(await web.search({ query: args.query, maxResults: 8, llmProvider: request.provider }, timed));
        } else {
          const url = new URL(args.url);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('只允许无凭据的 HTTP(S) 网页');
          text = formatters.formatFetchOutput(await web.fetch({ url: url.href }, timed), 60000);
        }
        return { content: [{ type: 'text', text }] };
      }
      const id = ++serial;
      const result = await new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); send({ type: 'tool', id, name, args }); });
      return { content: result.map(item => {
        if (item.type !== 'inputText') throw new Error('当前 DeepSeek 文件桥接只支持文本资料；图片请在学习页面查看');
        return { type: 'text', text: item.text };
      }) };
    };
    const result = await runDeepSeekLoop({ llm: ctx.llm, BlockAssembler, provider: request.provider, model: request.model, reasoningEffort: request.reasoningEffort || 'high', prompt: request.prompt, specs, callTool, signal: abort.signal, emit: send });
    send({ done: true, ...result });
  }
} catch (e) {
  const message = String(e.message || e).replace(/Bearer\s+\S+|sk-[\w-]{12,}/gi, '[已隐藏凭据]');
  send({ error: abort.signal.aborted ? 'cancelled' : 'upstream_error', code: e.code, message: message.slice(-1000) });
} finally {
  if (ctx) await ctx.fiber.dispose();
  lines.close();
}
process.exit(0);
