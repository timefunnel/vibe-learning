// 所有模型共用同一套文件权限边界。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_FILE = 512 * 1024;
const within = (root, file) => file === root || file.startsWith(root + path.sep) || root === path.parse(root).root;
const tool = (name, description, properties, required) => ({ type: 'function', name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });
const filePath = { type: 'string', description: '项目内的相对路径，或已授权资料的绝对路径。' };
const FILE_TOOLS = [
  tool('list_files', '列出授权文件夹中的直接子项。', { path: filePath }, ['path']),
  tool('read_file', '读取授权资料的 UTF-8 文本或图片。文本默认读取前 200 行，可分段读取。', { path: filePath, start_line: { type: 'integer', minimum: 1 }, line_count: { type: 'integer', minimum: 1, maximum: 500 } }, ['path']),
  tool('search_files', '在授权文件夹内递归搜索文本，按字面匹配，最多返回 100 处。', { path: filePath, query: { type: 'string', minLength: 1 } }, ['path', 'query']),
];
const SAVE_TOOL = tool('write_file', '把 UTF-8 资料保存到当前学习项目的 files/ 内；不能写其他位置。', { path: filePath, content: { type: 'string' } }, ['path', 'content']);

export function createFileTools({ cwd, sources = [], readAnywhere = false, writable = false }) {
  const root = fs.realpathSync(cwd);
  const roots = readAnywhere ? [path.parse(root).root] : [root, ...sources.map(p => fs.realpathSync(p))];
  const resolveRead = raw => {
    if (typeof raw !== 'string' || !raw) throw new Error('必须提供资料路径');
    const expanded = raw.replace(/^~(?=\/|$)/, os.homedir());
    const resolved = fs.realpathSync(path.resolve(root, expanded));
    if (!roots.some(r => within(r, resolved))) throw new Error('拒绝读取：路径不在当前学习项目或已授权资料内');
    return resolved;
  };
  const readText = file => {
    if (!fs.statSync(file).isFile()) throw new Error('路径不是文件');
    if (fs.statSync(file).size > MAX_FILE) throw new Error('资料超过 512 KiB，请先拆分文件');
    return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
  };
  const textResult = value => [{ type: 'inputText', text: typeof value === 'string' ? value : JSON.stringify(value) }];
  return {
    specs: [...FILE_TOOLS, ...(writable ? [SAVE_TOOL] : [])],
    call(name, args) {
      if (!args || typeof args !== 'object') throw new Error('文件工具参数必须是对象');
      if (name === 'write_file') {
        if (!writable) throw new Error('本次调用只读，不能保存资料');
        if (typeof args.path !== 'string' || !args.path || typeof args.content !== 'string') throw new Error('保存资料需要 path 和 content');
        if (Buffer.byteLength(args.content, 'utf8') > MAX_FILE) throw new Error('单份资料不能超过 512 KiB');
        const base = path.join(root, 'files');
        const target = path.resolve(root, args.path);
        if (target === base || !within(base, target)) throw new Error('拒绝写入：只能写当前学习项目的 files/');
        // 逐层检查后再创建目录，避免符号链接把写入引到 files/ 外。
        let current = root;
        for (const part of path.relative(root, path.dirname(target)).split(path.sep)) {
          current = path.join(current, part);
          if (!fs.existsSync(current)) fs.mkdirSync(current);
          const stat = fs.lstatSync(current);
          if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('拒绝写入：资料目录不能经过符号链接或普通文件');
        }
        const temporary = `${target}.${randomUUID()}.tmp`;
        // 新建后原子替换，已有硬链接也不能让保存操作改写外部文件。
        fs.writeFileSync(temporary, args.content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        try { fs.renameSync(temporary, target); }
        finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
        return textResult({ saved: path.relative(root, target) });
      }
      const file = resolveRead(args.path);
      if (name === 'list_files') {
        return textResult(fs.readdirSync(file, { withFileTypes: true }).slice(0, 300).map(e => ({ name: e.name, directory: e.isDirectory(), symlink: e.isSymbolicLink() })));
      }
      if (name === 'read_file') {
        const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }[path.extname(file).toLowerCase()];
        if (mime) {
          if (fs.statSync(file).size > MAX_FILE) throw new Error('图片超过 512 KiB，请先缩小图片');
          return [{ type: 'inputImage', imageUrl: `data:${mime};base64,${fs.readFileSync(file).toString('base64')}` }];
        }
        const start = args.start_line ?? 1;
        const count = args.line_count ?? 200;
        if (!Number.isInteger(start) || start < 1 || !Number.isInteger(count) || count < 1 || count > 500) throw new Error('读取行号或行数无效');
        const lines = readText(file).split('\n');
        return textResult({ path: args.path, total_lines: lines.length, text: lines.slice(start - 1, start - 1 + count).map((line, i) => `${start + i}: ${line}`).join('\n') });
      }
      if (name === 'search_files') {
        if (typeof args.query !== 'string' || !args.query) throw new Error('搜索词不能为空');
        const matches = [];
        let scanned = 0;
        const visit = file => {
          if (matches.length >= 100 || scanned >= 1000) return;
          const stat = fs.lstatSync(file);
          if (stat.isSymbolicLink()) return; // 链接可单独读取，搜索不跨链接递归。
          if (stat.isDirectory()) {
            for (const entry of fs.readdirSync(file)) if (!entry.startsWith('.')) visit(path.join(file, entry));
          } else if (stat.isFile() && stat.size <= MAX_FILE) {
            scanned++;
            const bytes = fs.readFileSync(file);
            if (bytes.includes(0)) return; // 二进制资料不做文本搜索。
            let text;
            try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
            catch (e) { if (e.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return; throw e; }
            for (const [i, line] of text.split('\n').entries()) {
              if (matches.length >= 100) break;
              if (line.includes(args.query)) matches.push({ path: path.relative(root, file), line: i + 1, text: line.slice(0, 500) });
            }
          }
        };
        visit(file);
        return textResult({ matches, limit_reached: matches.length >= 100 || scanned >= 1000 });
      }
      throw new Error(`未知文件工具：${name}`);
    },
  };
}

