/**
 * 跨平台路径检测
 * 自动检测当前操作系统上的 Cowork 会话存储路径
 */

const os = require('os');
const path = require('path');
const fs = require('fs');

/**
 * 获取 Cowork 本地会话存储目录
 * @returns {{ basePath: string, orgId: string|null, sessionsDir: string|null }}
 */
function detectCoworkPaths() {
    const platform = os.platform();
    let appDataBase;

    if (platform === 'win32') {
        // Windows: %LOCALAPPDATA%\Claude-3p\local-agent-mode-sessions\
        const localAppData = process.env.LOCALAPPDATA ||
            path.join(os.homedir(), 'AppData', 'Local');
        appDataBase = path.join(localAppData, 'Claude-3p');

        // 备选路径 (Microsoft Store 版本)
        const packagesBase = path.join(localAppData, 'Packages');
        let storePath = null;
        try {
            if (fs.existsSync(packagesBase)) {
                const dirs = fs.readdirSync(packagesBase);
                const claudeDir = dirs.find(d => d.startsWith('Claude_'));
                if (claudeDir) {
                    storePath = path.join(packagesBase, claudeDir,
                        'LocalCache', 'Roaming', 'Claude', 'local-agent-mode-sessions');
                }
            }
        } catch (_) { /* ignore */ }

        return {
            platform: 'win32',
            appDataBase,
            storePath,
            get sessionsDir() {
                // 优先使用直接安装版本
                const base = fs.existsSync(appDataBase) ? appDataBase :
                    (storePath && fs.existsSync(storePath) ? path.dirname(storePath) : null);
                return base ? path.join(base, 'local-agent-mode-sessions') : null;
            },
        };
    }

    if (platform === 'darwin') {
        // macOS: ~/Library/Application Support/Claude/local-agent-mode-sessions/
        const appSupport = path.join(os.homedir(), 'Library', 'Application Support');
        return {
            platform: 'darwin',
            appDataBase: path.join(appSupport, 'Claude'),
            storePath: null,
            get sessionsDir() {
                const base = path.join(appSupport, 'Claude');
                return fs.existsSync(base) ? path.join(base, 'local-agent-mode-sessions') : null;
            },
        };
    }

    // Linux fallback
    return {
        platform,
        appDataBase: null,
        storePath: null,
        sessionsDir: null,
    };
}

/**
 * 在 sessionsDir 下找到 orgId 和 00000000 子目录
 */
function findTargetDir(sessionsDir) {
    if (!sessionsDir || !fs.existsSync(sessionsDir)) return null;

    try {
        const entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
        // 找第一个可能的 org 目录 (UUID 或短数字 ID)
        for (const entry of entries) {
            if (entry.isDirectory() && entry.name !== 'memory' && entry.name !== 'skills-plugin' && !entry.name.startsWith('.')) {
                const subDir = path.join(sessionsDir, entry.name, '00000000');
                if (fs.existsSync(subDir)) {
                    return {
                        orgId: entry.name,
                        dir: subDir,
                    };
                }
            }
        }
    } catch (_) { /* ignore */ }

    return null;
}

/**
 * 编码 Windows 路径为安全的目录名
 * C:\foo\bar\outputs → C--foo-bar-outputs
 */
function encodeProjectName(cwdPath) {
    return cwdPath
        .replace(/^([A-Za-z]):/, '$1-')
        .replace(/[\\\/:]/g, '-')
        .replace(/-+/g, '-');
}

module.exports = { detectCoworkPaths, findTargetDir, encodeProjectName };
