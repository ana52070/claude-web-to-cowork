const crypto = require('crypto');

/**
 * 生成 UUID v4
 */
function uuidv4() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
}

/**
 * 生成 Cowork session ID
 */
function generateSessionId() {
    return 'local_' + uuidv4();
}

/**
 * 生成审计密钥 (75 bytes: "v10" + 72 random)
 */
function generateAuditKey() {
    const prefix = Buffer.from('v10');
    const random = crypto.randomBytes(72);
    return Buffer.concat([prefix, random]);
}

/**
 * 计算审计日志 HMAC (best-effort: 确切算法未公开)
 */
function computeAuditHmac(key, jsonStr) {
    return crypto.createHmac('sha256', key).update(jsonStr).digest('hex');
}

/**
 * ISO 时间戳 → Unix 毫秒
 */
function isoToMs(isoStr) {
    if (!isoStr) return Date.now();
    return new Date(isoStr).getTime();
}

// -- 随机名称生成器 (用于 processName / vmProcessName) --

const ADJECTIVES = [
    'epic', 'swift', 'calm', 'bold', 'cool', 'warm', 'keen', 'rare', 'pure', 'fine',
    'deep', 'fast', 'loud', 'neat', 'wild', 'wise', 'damp', 'flat', 'gold', 'huge',
    'late', 'mild', 'nice', 'pink', 'rich', 'safe', 'tall', 'vast', 'zeal', 'azure',
    'brave', 'crisp', 'eager', 'fresh', 'grand', 'happy', 'icy', 'jolly', 'kind',
    'lunar', 'misty', 'noble', 'polar', 'quiet', 'rapid', 'sunny', 'tough', 'urban',
];

const NOUNS = [
    'cannon', 'fervent', 'falcon', 'titan', 'dragon', 'eagle', 'hawk', 'wolf', 'bear',
    'lion', 'shark', 'viper', 'cobra', 'raven', 'phoenix', 'comet', 'nova', 'storm',
    'blaze', 'frost', 'thunder', 'laser', 'pixel', 'byte', 'spark', 'glitch', 'orbit',
    'summit', 'beacon', 'anchor', 'badger', 'castle', 'dagger', 'ember', 'forest',
    'garden', 'harbor', 'island', 'jungle', 'kernel', 'lantern', 'meadow', 'nebula',
    'oasis', 'planet', 'quasar', 'reef', 'shelter', 'torch', 'valley', 'whisper',
];

function randomName() {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
    return adj + '-' + noun + '-' + Math.random().toString(36).substring(2, 6);
}

// -- 内容分析工具 --

/**
 * 从会话数据推断使用的模型
 */
function guessModel(conv) {
    for (const msg of conv.chat_messages || []) {
        if (msg.sender === 'assistant' && msg.content) {
            for (const block of msg.content) {
                if (block.model) return block.model;
            }
        }
    }
    return 'claude-sonnet-4-6';
}

/**
 * 获取会话的首条用户消息
 */
function getInitialMessage(conv) {
    for (const msg of conv.chat_messages || []) {
        if (msg.sender === 'human' && msg.text && msg.text.trim()) {
            return msg.text.trim();
        }
    }
    return '';
}

/**
 * 估算输入 token 数
 */
function estimateInputTokens(conv) {
    let totalChars = 0;
    for (const m of conv.chat_messages || []) {
        totalChars += (m.text || '').length;
    }
    return Math.max(100, Math.round(totalChars * 0.25));
}

/**
 * 估算输出 token 数
 */
function estimateOutputTokens(block) {
    if (block.type === 'text') return Math.max(10, Math.round((block.text || '').length * 0.25));
    if (block.type === 'tool_use') return Math.max(20, Math.round(JSON.stringify(block.input || {}).length * 0.3));
    return 10;
}

module.exports = {
    uuidv4, generateSessionId, generateAuditKey, computeAuditHmac, isoToMs,
    randomName, guessModel, getInitialMessage, estimateInputTokens, estimateOutputTokens,
};
