/**
 * 文件写入模块
 * 将转换后的数据写入 Cowork 本地会话目录
 *
 * Cowork 在两个位置存储会话数据:
 *   1. local-agent-mode-sessions/{orgId}/00000000/ — 对话数据和 transcript
 *   2. claude-code-sessions/{accountUuid}/{projectUuid}/ — 会话注册表
 * 两个位置都需要写入，否则无法继续聊天。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { encodeProjectName } = require('./platforms');

/**
 * 获取 claude-code-sessions 目录
 */
function getClaudeCodeSessionsDir() {
    const platform = os.platform();
    let appDataBase;

    if (platform === 'win32') {
        appDataBase = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    } else if (platform === 'darwin') {
        appDataBase = path.join(os.homedir(), 'Library', 'Application Support');
    } else {
        appDataBase = path.join(os.homedir(), '.local', 'share');
    }
    return path.join(appDataBase, 'Claude-3p', 'claude-code-sessions');
}

/**
 * 在 claude-code-sessions 下查找或使用第一个可用的 account/project 目录
 */
function findCCSTargetDir() {
    const base = getClaudeCodeSessionsDir();
    if (!fs.existsSync(base)) return null;

    try {
        const accounts = fs.readdirSync(base, { withFileTypes: true })
            .filter(e => e.isDirectory() && !e.name.startsWith('.'));
        for (const acc of accounts) {
            const accDir = path.join(base, acc.name);
            const projects = fs.readdirSync(accDir, { withFileTypes: true })
                .filter(e => e.isDirectory() && !e.name.startsWith('.'));
            if (projects.length > 0) {
                return {
                    dir: path.join(accDir, projects[0].name),
                    accountUuid: acc.name,
                    projectUuid: projects[0].name,
                };
            }
        }
    } catch (_) {}
    return null;
}

/**
 * 写入会话到 Cowork 目录 (两个位置)
 * @param {object} result - convertConversation 的返回值
 */
function writeSession(result) {
    const { metadata, projectLines, auditLines, auditKey, sessionDir } = result;
    const parentDir = path.dirname(sessionDir);

    const paths = {
        metadataPath: path.join(parentDir, metadata.sessionId + '.json'),
        auditPath: path.join(sessionDir, 'audit.jsonl'),
        auditKeyPath: path.join(sessionDir, '.audit-key'),
        claudeJsonPath: path.join(sessionDir, '.claude', '.claude.json'),
        lastCleanupPath: path.join(sessionDir, '.claude', '.last-cleanup'),
        projectJsonlPath: path.join(
            sessionDir, '.claude', 'projects',
            encodeProjectName(metadata.cwd),
            metadata.cliSessionId + '.jsonl'
        ),
    };

    // 创建所有目录
    for (const p of [
        sessionDir,
        path.join(sessionDir, '.claude', 'projects'),
        path.join(sessionDir, '.claude', 'projects', encodeProjectName(metadata.cwd)),
        path.join(sessionDir, '.claude', 'sessions'),
        path.join(sessionDir, '.claude', 'backups'),
        path.join(sessionDir, 'uploads'),
        path.join(sessionDir, 'outputs'),
    ]) {
        fs.mkdirSync(p, { recursive: true });
    }

    // 1. 会话元数据 (local-agent-mode-sessions)
    fs.writeFileSync(paths.metadataPath, JSON.stringify(metadata, null, 2), 'utf8');

    // 2. 项目 JSONL (Core: Cowork 读取此文件)
    fs.writeFileSync(paths.projectJsonlPath, projectLines.join('\n') + '\n', 'utf8');

    // 3. 审计日志
    fs.writeFileSync(paths.auditPath, auditLines.join('\n') + '\n', 'utf8');

    // 4. 审计密钥
    fs.writeFileSync(paths.auditKeyPath, auditKey);

    // 5. Claude 配置
    fs.writeFileSync(paths.claudeJsonPath, JSON.stringify({
        unpinOpus47LaunchEffort: true,
        unpinOpus48LaunchEffort: true,
        unpinFable5LaunchEffort: true,
        oauthAccount: {
            accountUuid: '00000000-0000-4000-8000-000000000001',
            emailAddress: 'web-import@localhost',
            organizationUuid: '00000000-0000-4000-8000-000000000001',
        },
        firstStartTime: new Date().toISOString(),
        machineID: crypto.randomBytes(32).toString('hex'),
        opusProMigrationComplete: true,
        sonnet1m45MigrationComplete: true,
        seenNotifications: {},
        migrationVersion: 13,
        userID: crypto.randomBytes(32).toString('hex'),
        pluginUsage: {},
    }, null, 2), 'utf8');

    // 6. .last-cleanup
    fs.writeFileSync(paths.lastCleanupPath, Date.now().toString(), 'utf8');

    // 7. claude-code-sessions 注册 (关键! 没有这个就无法继续聊天)
    const ccsTarget = findCCSTargetDir();
    if (ccsTarget) {
        const ccsPath = path.join(ccsTarget.dir, metadata.sessionId + '.json');
        fs.writeFileSync(ccsPath, JSON.stringify({
            sessionId: metadata.sessionId,
            cliSessionId: metadata.cliSessionId,
            cwd: metadata.cwd || 'C:\\Users\\Administrator',
            originCwd: metadata.cwd || 'C:\\Users\\Administrator',
            lastFocusedAt: metadata.lastActivityAt || Date.now(),
            createdAt: metadata.createdAt || Date.now(),
            lastActivityAt: metadata.lastActivityAt || Date.now(),
            model: metadata.model || 'claude-sonnet-4-6',
            effort: 'medium',
            isArchived: false,
            title: metadata.title || '',
            titleSource: 'auto',
            permissionMode: 'acceptEdits',
            enabledMcpTools: {
                'local:mcp-registry:search_mcp_registry': false,
                'local:mcp-registry:suggest_connectors': false,
                'local:plugins:suggest_plugin_install': false,
                'local:plugins:search_plugins': false,
                'local:plugins:list_plugins': false,
            },
            remoteMcpServersConfig: [],
            completedTurns: 1,
            alwaysAllowedReasons: [],
            sessionPermissionUpdates: [],
            classifierSummaryEnabled: false,
            spawnSeed: {},
        }, null, 2), 'utf8');
        paths.ccsPath = ccsPath;
    }

    return { paths, lineCount: projectLines.length };
}

/**
 * 备份会话目录
 */
function backupDirectory(targetDir) {
    if (!fs.existsSync(targetDir)) return null;
    const backupPath = targetDir + '.backup.' + Date.now();
    copyDirRecursive(targetDir, backupPath);
    return backupPath;
}

/**
 * 删除单个会话 (两个位置都清理)
 */
function removeSession(sessionsDir, sessionId) {
    const metaPath = path.join(sessionsDir, sessionId + '.json');
    const sessionDir = path.join(sessionsDir, sessionId);
    const results = [];

    if (fs.existsSync(metaPath)) {
        fs.unlinkSync(metaPath);
        results.push(metaPath);
    }
    if (fs.existsSync(sessionDir)) {
        fs.rmSync(sessionDir, { recursive: true, force: true });
        results.push(sessionDir);
    }

    // 同时清理 claude-code-sessions
    const ccsTarget = findCCSTargetDir();
    if (ccsTarget) {
        const ccsPath = path.join(ccsTarget.dir, sessionId + '.json');
        if (fs.existsSync(ccsPath)) {
            fs.unlinkSync(ccsPath);
            results.push(ccsPath);
        }
    }

    return results;
}

function copyDirRecursive(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, entry.name);
        const d = path.join(dest, entry.name);
        if (entry.isDirectory()) copyDirRecursive(s, d);
        else fs.copyFileSync(s, d);
    }
}

module.exports = { writeSession, backupDirectory, removeSession };
