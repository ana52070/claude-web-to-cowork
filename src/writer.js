/**
 * 文件写入模块
 * 将转换后的数据写入 Cowork 本地会话目录
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { encodeProjectName } = require('./platforms');

/**
 * 写入会话到 Cowork 目录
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

    // 1. 会话元数据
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
 * 删除单个会话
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
