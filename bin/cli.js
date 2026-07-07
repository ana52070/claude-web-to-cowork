#!/usr/bin/env node
/**
 * claude-web-to-cowork CLI
 * ========================
 * 将 Claude 网页端导出的 conversations.json 导入 Cowork 本地会话
 *
 * 用法:
 *   cwtc list <file.json>             列出所有会话
 *   cwtc search <关键词> <file.json>   搜索会话
 *   cwtc info <序号> <file.json>       查看会话详情
 *   cwtc import <序号> <file.json>     导入单条会话
 *   cwtc import-all <file.json>        批量导入所有会话
 *   cwtc imported                      列出已导入
 *   cwtc remove <sessionId>            删除已导入
 *   cwtc backup                        备份 Cowork 数据
 *   cwtc doctor                        诊断环境
 *   cwtc import-memories <file> <dir>  导入记忆到项目记忆目录
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { detectCoworkPaths, findTargetDir } = require('../src/platforms');
const { convertConversation } = require('../src/converter');
const { writeSession, backupDirectory, removeSession } = require('../src/writer');

// ========== 帮助 ==========

function showHelp() {
    console.log(`
claude-web-to-cowork (cwtc)  v1.0.0
====================================
将 Claude 网页端导出的 conversations.json 导入为 Cowork 本地会话

用法:
  cwtc list <file>              列出所有会话
  cwtc search <kw> <file>       搜索会话
  cwtc info <n|uuid> <file>     查看会话详情
  cwtc import <n|uuid> <file>   导入单条会话
  cwtc import-all <file>        批量导入所有会话
  cwtc imported                 列出已导入
  cwtc remove <id>              删除已导入
  cwtc backup                   备份 Cowork 目录
  cwtc doctor                   诊断环境
  cwtc import-memories <file> <memory-dir>  导入记忆到项目记忆目录

示例:
  cwtc list ./conversations.json
  cwtc search 机器人 ./conversations.json
  cwtc import 0 ./conversations.json
  cwtc import-all ./conversations.json
  cwtc remove local_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx

⚠️  使用前请先备份: cwtc backup
  导入后需完全退出并重启 Claude Desktop
`);
}

// ========== 诊断 ==========

function doctor() {
    console.log('=== claude-web-to-cowork 环境诊断 ===\n');

    const platform = process.platform;
    const nodeVersion = process.version;
    console.log('平台:', platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform);
    console.log('Node.js:', nodeVersion);
    console.log('');

    const cowPaths = detectCoworkPaths();
    console.log('Cowork 路径检测:');
    console.log('  platform:', cowPaths.platform);
    console.log('  sessionsDir:', cowPaths.sessionsDir || '(未找到)');

    if (cowPaths.sessionsDir && fs.existsSync(cowPaths.sessionsDir)) {
        console.log('  ✓ 会话目录存在');
        const target = findTargetDir(cowPaths.sessionsDir);
        if (target) {
            console.log('  ✓ 目标目录:', target.dir);
            const count = fs.readdirSync(target.dir, { withFileTypes: true })
                .filter(e => e.isFile() && e.name.startsWith('local_') && e.name.endsWith('.json')).length;
            console.log('  现有会话数:', count);
        } else {
            console.log('  ⚠ 未找到 orgId/00000000 子目录');
        }
    } else {
        console.log('  ✗ 未找到 Cowork 会话目录');
        console.log('  请确保已安装 Claude Desktop 并至少创建过一个 Cowork 会话');
    }
    console.log('');
}

// ========== 辅助 ==========

function loadConversations(filePath) {
    if (!fs.existsSync(filePath)) {
        console.error('错误: 文件不存在 - ' + filePath);
        process.exit(1);
    }
    const data = fs.readFileSync(filePath, 'utf8');
    try {
        const parsed = JSON.parse(data);
        if (Array.isArray(parsed)) return parsed;
        // 某些导出可能不是数组
        if (parsed.conversations && Array.isArray(parsed.conversations)) return parsed.conversations;
        console.error('错误: JSON 格式不匹配，期望数组或 {conversations: [...]}');
        process.exit(1);
    } catch (e) {
        console.error('错误: JSON 解析失败 - ' + e.message);
        process.exit(1);
    }
}

function getTarget() {
    const cowPaths = detectCoworkPaths();
    if (!cowPaths.sessionsDir || !fs.existsSync(cowPaths.sessionsDir)) {
        console.error('错误: 未找到 Cowork 会话目录。请先安装并运行过 Claude Desktop Cowork');
        console.error('运行 cwtc doctor 查看诊断信息');
        process.exit(1);
    }
    const target = findTargetDir(cowPaths.sessionsDir);
    if (!target) {
        console.error('错误: 未找到 orgId/00000000 子目录');
        process.exit(1);
    }
    return target;
}

function findConv(conversations, selector) {
    const index = parseInt(selector, 10);
    if (!isNaN(index) && index >= 0 && index < conversations.length) {
        return { conv: conversations[index], index };
    }
    const byUuid = conversations.findIndex(c => c.uuid === selector);
    if (byUuid >= 0) return { conv: conversations[byUuid], index: byUuid };
    return null;
}

async function ask(question) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    return new Promise(resolve => rl.question(question, ans => { rl.close(); resolve(ans); }));
}

// ========== 命令 ==========

async function cmdList(filePath) {
    const convs = loadConversations(filePath);
    convs.forEach((c, i) => {
        const name = (c.name || '未命名').substring(0, 60);
        const date = (c.updated_at || c.created_at || '').substring(0, 10);
        console.log(`[${i}] ${date} | ${String((c.chat_messages || []).length).padStart(3)} 条 | ${name}`);
    });
}

async function cmdSearch(keyword, filePath) {
    const convs = loadConversations(filePath);
    const kw = keyword.toLowerCase();
    const results = convs.map((c, i) => ({ c, i }))
        .filter(({ c }) => (c.name || '').toLowerCase().includes(kw) || (c.summary || '').toLowerCase().includes(kw));
    console.log(`找到 ${results.length} 条:\n`);
    results.forEach(({ c, i }) => {
        console.log(`[${i}] ${(c.updated_at || '').substring(0, 10)} | ${(c.chat_messages || []).length} 条 | ${(c.name || '').substring(0, 60)}`);
    });
}

async function cmdInfo(selector, filePath) {
    const convs = loadConversations(filePath);
    const found = findConv(convs, selector);
    if (!found) { console.error('未找到: ' + selector); return; }
    const c = found.conv;
    console.log('序号:', found.index);
    console.log('UUID:', c.uuid);
    console.log('标题:', c.name);
    console.log('创建:', c.created_at);
    console.log('更新:', c.updated_at);
    console.log('消息:', (c.chat_messages || []).length);
    console.log('\n摘要:', (c.summary || '').substring(0, 500));
}

async function cmdImport(selector, filePath) {
    const convs = loadConversations(filePath);
    const found = findConv(convs, selector);
    if (!found) { console.error('未找到: ' + selector); return; }
    const conv = found.conv;
    const target = getTarget();

    console.error(`\n准备导入: "${conv.name}"`);
    console.error(`消息数: ${(conv.chat_messages || []).length}\n`);

    const ok = await ask('确认导入？(y/n): ');
    if (ok.toLowerCase() !== 'y') { console.log('已取消'); return; }

    const result = convertConversation(conv, {
        sessionsDir: path.dirname(path.dirname(target.dir)),
        orgId: target.orgId,
    });
    result.metadata.importedFromUuid = conv.uuid;
    const { lineCount } = writeSession(result);

    console.log(`\n✅ 导入完成! 会话 ID: ${result.sessionId}`);
    console.log(`   ${lineCount} 行对话数据`);
    console.log(`⚠️  请退出并重启 Claude Desktop 查看`);
}

async function cmdImportAll(filePath) {
    const convs = loadConversations(filePath);
    const target = getTarget();

    console.error(`即将导入 ${convs.length} 条会话\n`);
    const ok = await ask('确认全部导入？(y/n): ');
    if (ok.toLowerCase() !== 'y') { console.log('已取消'); return; }

    let success = 0, skipped = 0, failed = 0;
    const start = Date.now();
    const sessionsDir = target.dir;

    for (let i = 0; i < convs.length; i++) {
        const conv = convs[i];
        const name = (conv.name || '').substring(0, 50);

        let dup = false;
        try {
            for (const e of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
                if (e.isFile() && e.name.startsWith('local_') && e.name.endsWith('.json')) {
                    const m = JSON.parse(fs.readFileSync(path.join(sessionsDir, e.name), 'utf8'));
                    if (m.importedFromUuid === conv.uuid) { dup = true; break; }
                }
            }
        } catch (_) {}

        if (dup) { skipped++; continue; }

        try {
            const result = convertConversation(conv, {
                sessionsDir: path.dirname(path.dirname(target.dir)),
                orgId: target.orgId,
            });
            result.metadata.importedFromUuid = conv.uuid;
            writeSession(result);
            success++;
        } catch (err) {
            failed++;
            console.error(`  ✗ [${i}] "${name}" 失败: ${err.message}`);
        }

        if ((success + skipped + failed) % 20 === 0) {
            const e = ((Date.now() - start) / 1000).toFixed(0);
            console.error(`  进度: ${success + skipped}/${convs.length} (${success} 成功, ${skipped} 跳过, ${failed} 失败) - ${e}s`);
        }
    }

    const e = ((Date.now() - start) / 1000).toFixed(0);
    console.log(`\n✅ 批量完成: ${success} 成功, ${skipped} 跳过, ${failed} 失败 (${e}s)`);
    console.log('⚠️  请退出并重启 Claude Desktop 查看');
}

async function cmdImported() {
    const target = getTarget();
    let found = false;
    for (const e of fs.readdirSync(target.dir, { withFileTypes: true })) {
        if (e.isFile() && e.name.startsWith('local_') && e.name.endsWith('.json')) {
            try {
                const m = JSON.parse(fs.readFileSync(path.join(target.dir, e.name), 'utf8'));
                if (m.importedFromUuid) {
                    found = true;
                    let lines = '?';
                    try {
                        const projDir = path.join(target.dir, m.sessionId, '.claude', 'projects');
                        for (const d of fs.readdirSync(projDir, { withFileTypes: true })) {
                            if (d.isDirectory()) {
                                const jf = fs.readdirSync(path.join(projDir, d.name)).find(f => f.endsWith('.jsonl'));
                                if (jf) lines = fs.readFileSync(path.join(projDir, d.name, jf), 'utf8').trim().split('\n').length;
                            }
                        }
                    } catch (_) {}
                    const date = new Date(m.createdAt).toISOString().substring(0, 10);
                    console.log(`${m.sessionId} | ${date} | ${lines} 行 | ${(m.title || '').substring(0, 60)}`);
                }
            } catch (_) {}
        }
    }
    if (!found) console.log('没有已导入的会话');
}

async function cmdRemove(sessionId) {
    const target = getTarget();
    const metaPath = path.join(target.dir, sessionId + '.json');
    if (!fs.existsSync(metaPath)) {
        console.error('未找到: ' + sessionId);
        return;
    }
    const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    console.error(`即将删除: "${m.title}" (${sessionId})\n`);
    const ok = await ask('确认？(y/n): ');
    if (ok.toLowerCase() !== 'y') { console.log('已取消'); return; }
    const removed = removeSession(target.dir, sessionId);
    removed.forEach(p => console.log('  ✓ 已删除: ' + path.basename(p)));
    console.log('\n✅ 已删除');
}

async function cmdBackup() {
    const target = getTarget();
    const bp = backupDirectory(target.dir);
    console.log('✅ 备份完成: ' + bp);
}

async function cmdImportMemories(memFile, memDir) {
    if (!fs.existsSync(memFile)) {
        console.error('错误: 文件不存在 - ' + memFile);
        return;
    }
    if (!fs.existsSync(memDir)) {
        console.error('错误: 目录不存在 - ' + memDir);
        return;
    }

    const raw = fs.readFileSync(memFile, 'utf8');
    let data;
    try { data = JSON.parse(raw); } catch (e) {
        console.error('错误: JSON 解析失败 - ' + e.message);
        return;
    }

    // 提取记忆文本
    let text = '';
    if (Array.isArray(data)) {
        text = data[0]?.conversations_memory || '';
    } else if (data.conversations_memory) {
        text = data.conversations_memory;
    }
    if (!text) { console.error('未找到 memories 数据'); return; }

    // 按章节拆分
    const sections = [
        { key: 'Work context', name: 'work-context', title: '工作上下文', desc: '学业和实验室角色', type: 'user' },
        { key: 'Personal context', name: 'personal-context', title: '个人背景', desc: '个人信息和偏好', type: 'user' },
        { key: 'Top of mind', name: 'top-of-mind', title: '当前重点', desc: '当前项目和任务', type: 'project' },
    ];

    // Brief history 子章节
    const historySubs = [
        { key: 'Recent months', name: 'project-history-recent', title: '近期项目历史', desc: '近期工作' },
        { key: 'Earlier context', name: 'project-history-earlier', title: '早期项目历史', desc: '早期部署和项目' },
        { key: 'Long-term background', name: 'background-profile', title: '长期背景档案', desc: '专长和经历' },
    ];

    const otherSections = [
        { key: 'Other instructions', name: 'important-notes', title: '重要备忘', desc: '关键配置', type: 'reference' },
    ];

    let count = 0;
    const indexEntries = [];

    function writeMemoryEntry(name, title, desc, type, content) {
        const filepath = path.join(memDir, name + '.md');
        if (fs.existsSync(filepath)) {
            console.log('  ⏭ 已存在: ' + name + '.md');
            indexEntries.push({ title, file: name + '.md', desc });
            return;
        }
        const frontmatter = `---
name: ${name}
description: ${desc}
metadata:
  type: ${type}
---

# ${title}

${content.trim()}`;
        fs.writeFileSync(filepath, frontmatter, 'utf8');
        console.log('  ✓ ' + name + '.md');
        indexEntries.push({ title, file: name + '.md', desc });
        count++;
    }

    function extractSection(sectionKey) {
        const pattern = new RegExp(`\\*\\*${sectionKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*\\n\\n([\\s\\S]*?)(?=\\n\\*\\*|$)`, 'i');
        const m = text.match(pattern);
        return m ? m[1].trim() : '';
    }

    function extractSub(fromText, subKey) {
        const p = new RegExp(`\\*${subKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\n\\n([\\s\\S]*?)(?=\\n\\*[A-Z]|$)`, 'i');
        const m = fromText.match(p);
        return m ? m[1].trim() : '';
    }

    // 处理顶级章节
    for (const s of sections) {
        const content = extractSection(s.key);
        if (content) writeMemoryEntry(s.name, s.title, s.desc, s.type, content);
    }

    // 处理 Brief history 子章节
    const historyContent = extractSection('Brief history');
    for (const hs of historySubs) {
        const content = extractSub(historyContent, hs.key);
        if (content) writeMemoryEntry(hs.name, hs.title, hs.desc, 'project', content);
    }

    // Other instructions
    for (const s of otherSections) {
        const content = extractSection(s.key);
        if (content) writeMemoryEntry(s.name, s.title, s.desc, s.type, content);
    }

    // 更新 MEMORY.md
    const indexPath = path.join(memDir, 'MEMORY.md');
    const indexLines = indexEntries.map(e => `- [${e.title}](${e.file}) — ${e.desc}`);
    fs.writeFileSync(indexPath, indexLines.join('\n') + '\n', 'utf8');

    console.log(`\n✅ 记忆导入完成! ${count} 条新建, ${indexEntries.length} 条总计`);
}

// ========== 入口 ==========

async function main() {
    const args = process.argv.slice(2);
    const cmd = args[0];

    if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { showHelp(); return; }
    if (cmd === 'doctor') { doctor(); return; }
    if (cmd === 'backup') { await cmdBackup(); return; }
    if (cmd === 'imported') { await cmdImported(); return; }
    if (cmd === 'import-memories') {
        const memFile = args[1];
        const memDir = args[2];
        if (!memFile || !memDir) { console.error('用法: cwtc import-memories <memories.json> <memory-dir>'); return; }
        await cmdImportMemories(memFile, memDir);
        return;
    }

    // 需要文件参数的命令
    const fileArg = args[args.length - 1];
    const dataArgs = args.slice(1, -1);

    try {
        switch (cmd) {
            case 'list': await cmdList(fileArg); break;
            case 'search': await cmdSearch(dataArgs.join(' '), fileArg); break;
            case 'info': await cmdInfo(dataArgs[0], fileArg); break;
            case 'import': await cmdImport(dataArgs[0], fileArg); break;
            case 'import-all': await cmdImportAll(fileArg); break;
            case 'remove': await cmdRemove(dataArgs[0]); break;
            default:
                console.error('未知命令: ' + cmd + '\n运行 cwtc help 查看帮助');
                process.exit(1);
        }
    } catch (err) {
        console.error('错误:', err.message);
        if (process.env.DEBUG) console.error(err.stack);
        process.exit(1);
    }
}

main();
