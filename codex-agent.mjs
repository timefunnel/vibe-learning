// Codex App Server：保留逐字输出；文件工具由本机服务执行并校验范围。
import readline from 'node:readline';
import { spawn } from 'node:child_process';

import { createFileTools } from './file-tools.mjs';
export { createFileTools } from './file-tools.mjs';
const SYSTEM = '你是学习页面里的中文导师。回答的格式、材料和问题在用户消息里。只在最终回答输出要求的 JSON 或 JSONL，不加 Markdown 代码围栏或进度说明。画图直接输出 SVG。';
const DISABLED_FEATURES = ['shell_tool', 'unified_exec', 'code_mode', 'apps', 'plugins', 'hooks', 'multi_agent', 'multi_agent_v2', 'computer_use', 'browser_use', 'browser_use_external', 'in_app_browser', 'image_generation', 'view_image', 'memories'];
export function startCodexAgent({ prompt, cwd, tools = 'learn', sources = [], readAnywhere = false, onDelta = () => {}, onStatus = () => {} }) {
  let text = '', finalText = '', model = '', stderr = '', over = false, serial = 0, activeItem = null;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  const pending = new Map();
  const items = new Map();
  // 新版 Codex 需要内部工具宿主来分发动态工具；它不向模型开放命令或 JS 执行。
  const args = ['app-server', '--listen', 'stdio://', ...DISABLED_FEATURES.flatMap(name => ['-c', `features.${name}=false`]), '-c', 'features.code_mode_host=true', '-c', 'features.skip_host_skill_discovery=true'];
  const child = spawn(process.env.VIBE_LEARNING_CODEX || 'codex', args, { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const finish = result => {
    if (over) return;
    over = true;
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Codex 调用已结束')); }
    pending.clear();
    resolveDone(result);
    child.stdin.end();
    child.kill('SIGTERM');
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 5000);
    timer.unref();
  };
  const fail = message => finish({ error: codexErrorCode(message), message: String(message).slice(-800), text });
  const send = message => { if (!over) child.stdin.write(JSON.stringify(message) + '\n'); };
  const request = (method, params) => new Promise((resolve, reject) => {
    if (over) return reject(new Error('Codex 调用已结束'));
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Codex ${method} 超过 30 秒未响应`)); }, 30000);
    pending.set(id, { resolve, reject, timer });
    send({ id, method, params });
  });
  let files;
  child.on('error', e => finish({ error: e.code === 'ENOENT' ? 'no_cli' : 'upstream_error', message: e.message, text }));
  child.stdin.on('error', e => { if (!over) fail(e.message); });
  child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-4000); });
  child.on('close', (code, signal) => { if (!over) fail(stderr.trim() || `Codex 在完成回答前退出（${signal || code}）`); });
  const lines = readline.createInterface({ input: child.stdout });
  lines.on('error', e => fail(e.message));
  lines.on('line', line => {
    if (over) return;
    let message;
    try { message = JSON.parse(line); } catch { return fail('Codex App Server 返回了无效 JSON'); }
    if (message.id !== undefined && !message.method) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id); clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else entry.resolve(message.result);
      return;
    }
    const p = message.params || {};
    if (message.id !== undefined) {
      if (message.method === 'item/tool/call') {
        try {
          if (!files) throw new Error('本次调用未授权文件工具');
          onStatus(p.tool === 'write_file' ? `在保存 ${path.basename(p.arguments?.path || '')}` : `在读 ${path.basename(p.arguments?.path || '资料')}`);
          text = '';
          send({ id: message.id, result: { contentItems: files.call(p.tool, p.arguments), success: true } });
        } catch (e) { send({ id: message.id, result: { contentItems: [{ type: 'inputText', text: e.message }], success: false } }); }
      } else send({ id: message.id, error: { code: -32601, message: `学习页面未授权该操作：${message.method}` } });
      return;
    }
    if (message.method === 'item/started') {
      const item = p.item;
      if (item?.type === 'agentMessage') {
        items.set(item.id, item);
        if (item.phase !== 'commentary') { activeItem = item.id; text = ''; onStatus('正在回答'); }
      } else if (item?.type === 'webSearch') {
        text = ''; onStatus('在网上查资料');
      } else if (['commandExecution', 'fileChange', 'mcpToolCall', 'collabAgentToolCall'].includes(item?.type)) {
        fail(`Codex 尝试了学习页面未授权的操作：${item.type}`);
      }
    } else if (message.method === 'item/agentMessage/delta') {
      if (items.get(p.itemId)?.phase !== 'commentary') {
        if (activeItem !== p.itemId) { activeItem = p.itemId; text = ''; onStatus('正在回答'); }
        text += p.delta; onDelta(p.delta);
      }
    } else if (message.method === 'item/completed' && p.item?.type === 'agentMessage' && p.item.phase !== 'commentary') {
      finalText = p.item.text;
      if (text !== finalText) { text = finalText; onStatus('正在回答'); onDelta(text); }
    } else if (message.method === 'turn/completed') {
      const turn = p.turn;
      if (turn?.status !== 'completed') fail(turn?.error?.message || `Codex 回答未完成：${turn?.status}`);
      else if (!finalText.trim()) fail('Codex 已结束，但没有返回最终回答');
      else finish({ text: finalText, model });
    } else if (message.method === 'error' && !p.willRetry) fail(p.error?.message || 'Codex 调用失败');
  });
  (async () => {
    try {
      await request('initialize', { clientInfo: { name: 'vibe_learning', version: '1.0.0' }, capabilities: { experimentalApi: true } });
      send({ method: 'initialized', params: {} });
      const config = (await request('config/read', { includeLayers: false })).config;
      const overrides = { project_doc_max_bytes: 0, web_search: tools === 'none' ? 'disabled' : 'live' };
      // 每个请求单独禁用用户的 MCP，保留已有登录、模型和服务商配置。
      for (const name of Object.keys(config.mcp_servers || {})) overrides[`mcp_servers.${name}.enabled`] = false;
      if (tools !== 'none') files = createFileTools({ cwd, sources, readAnywhere, writable: tools === 'learn' });
      const started = await request('thread/start', {
        cwd, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true,
        allowProviderModelFallback: false,
        ...(process.env.VIBE_LEARNING_MODEL ? { model: process.env.VIBE_LEARNING_MODEL } : {}),
        baseInstructions: SYSTEM,
        developerInstructions: tools === 'none' ? '本次只根据提供的材料回答，不调用工具。' : '学习资料通过 list_files、read_file、search_files 获取；若本次提供 write_file，可用它保存资料。只使用本次提供的工具，不运行命令，不修改项目元数据。',
        config: overrides, dynamicTools: files?.specs || [], experimentalRawEvents: false,
      });
      model = started.model;
      await request('turn/start', { threadId: started.thread.id, effort: 'high', input: [{ type: 'text', text: prompt, text_elements: [] }] });
    } catch (e) { if (!over) fail(e.message); }
  })();
  return { done, kill: () => finish({ error: 'cancelled', message: '已停止回答', text }) };
}

export function codexErrorCode(message) {
  const text = String(message || '');
  if (/not logged in|log ?in|auth|credential|api key|401|未登录/i.test(text)) return 'session_expired';
  if (/rate.?limit|usage limit|limit reached|quota|429|529/i.test(text)) return 'rate_limited';
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|Unable to connect|fetch failed|network|socket hang up|timed? ?out/i.test(text)) return 'network';
  if (/prompt is too long|too long|context length/i.test(text)) return 'prompt_too_large';
  return 'upstream_error';
}
