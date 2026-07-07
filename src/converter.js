/**
 * 格式转换核心
 * 将 Claude 网页端导出的 conversations.json 条目
 * 转换为 Cowork 本地会话格式
 */

const path = require('path');
const {
    uuidv4, generateSessionId, generateAuditKey, isoToMs,
    randomName, guessModel, getInitialMessage,
    estimateInputTokens, estimateOutputTokens,
} = require('./utils');

/**
 * 主转换函数
 * @param {object} conv - 网页端会话对象 (conversations.json 中的一条)
 * @param {object} opts - 选项
 * @param {string} opts.sessionsDir - 目标 sessions 目录
 * @param {string} opts.orgId - 组织 ID
 * @param {string} opts.projectUuid - 项目 UUID
 * @param {string} opts.accountUuid - 账户 UUID
 * @returns {{ metadata: object, projectLines: string[], auditLines: string[], auditKey: Buffer, sessionId: string, cliSessionId: string, sessionDir: string }}
 */
function convertConversation(conv, opts = {}) {
    const {
        sessionsDir,
        orgId = '00000000-0000-4000-8000-000000000001',
        projectUuid = '00000000-0000-4000-8000-000000000001',
        accountUuid = '00000000-0000-4000-8000-000000000001',
    } = opts;

    const sessionId = generateSessionId();
    const cliSessionId = uuidv4();
    const processName = randomName();
    const sessionDir = path.join(sessionsDir, orgId, '00000000', sessionId);
    const cwd = path.join(sessionDir, 'outputs');
    const model = guessModel(conv);
    const auditKey = generateAuditKey();
    const sessionIdShort = sessionId.replace('local_', '');
    const version = '2.1.197';
    const gitBranch = 'main';

    // ---- 会话元数据 ----
    const metadata = {
        sessionId, processName, cliSessionId, cwd,
        userSelectedFolders: [],
        createdAt: isoToMs(conv.created_at),
        lastActivityAt: isoToMs(conv.updated_at),
        model,
        permissionMode: 'auto',
        isArchived: false,
        title: conv.name || '未命名会话',
        vmProcessName: processName,
        hostLoopMode: true,
        initialMessage: getInitialMessage(conv),
        slashCommands: [],
        enabledMcpTools: {},
        remoteMcpServersConfig: [],
        chromePermsBeforeUnsupervised: {},
        egressAllowedDomains: ['*'],
        orgCliExecPolicies: { status: 'not_configured', policies: {} },
        memoryEnabled: true,
        skillsEnabled: true,
        pluginsEnabled: true,
        systemPrompt: '',
        systemPromptRendererAppends: [],
        accountName: 'Claude Web Import',
        emailAddress: 'web-import@localhost',
    };

    // ---- 项目 JSONL (Cowork 读取此文件显示对话) ----
    const projectLines = [];
    let lastUuid = null;

    function addProjectLine(type, extraFields = {}) {
        const line = {
            parentUuid: lastUuid,
            isSidechain: false,
            type,
            uuid: uuidv4(),
            timestamp: extraFields.timestamp || new Date().toISOString(),
            userType: 'external',
            entrypoint: 'local-agent',
            cwd,
            sessionId: cliSessionId,
            version,
            gitBranch,
            ...extraFields,
        };
        lastUuid = line.uuid;
        projectLines.push(JSON.stringify(line));
        return line.uuid;
    }

    // 队列操作
    addProjectLine('queue-operation', { operation: 'enqueue', timestamp: conv.created_at, content: getInitialMessage(conv) });
    addProjectLine('queue-operation', { operation: 'dequeue', timestamp: conv.created_at });

    // 遍历消息
    let firstHuman = true;
    for (const msg of conv.chat_messages || []) {
        const msgTime = msg.created_at || new Date().toISOString();

        if (msg.sender === 'human') {
            const text = msg.text || '';
            const hasToolResults = msg.content && msg.content.some(b => b.type === 'tool_result');

            if (hasToolResults) {
                for (const block of msg.content) {
                    if (block.type === 'tool_result') {
                        const content = normalizeToolResultContent(block.content);
                        addProjectLine('user', {
                            promptId: uuidv4(), timestamp: block.start_timestamp || msgTime,
                            permissionMode: 'auto', origin: { kind: 'human' }, promptSource: 'sdk',
                            toolUseResult: (block.is_error ? 'Error: ' : '') + (content || '').substring(0, 100),
                            sourceToolAssistantUUID: lastUuid,
                            message: { role: 'user', content: [{ type: 'tool_result', content, is_error: !!block.is_error, tool_use_id: block.tool_use_id || '' }] },
                        });
                    }
                }
            } else {
                const userPromptId = uuidv4();
                addProjectLine('user', {
                    promptId: userPromptId, timestamp: msgTime,
                    permissionMode: 'auto', origin: { kind: 'human' }, promptSource: 'sdk',
                    message: { role: 'user', content: text },
                });
                if (firstHuman) {
                    addProjectLine('attachment', { timestamp: msgTime, attachment: { type: 'agent_listing_delta', addedTypes: getAgentTypes(), isInitial: true, showConcurrencyNote: true } });
                    addProjectLine('attachment', { timestamp: msgTime, attachment: { type: 'skill_listing', skillCount: 13, isInitial: true, names: getSkillNames() } });
                }
            }
            firstHuman = false;

        } else if (msg.sender === 'assistant') {
            const blocks = msg.content || [];
            const totalTokens = estimateInputTokens(conv);

            // 最后一个 text 块
            let lastTextIdx = -1;
            for (let i = blocks.length - 1; i >= 0; i--) {
                if (blocks[i].type === 'text') { lastTextIdx = i; break; }
            }

            for (let j = 0; j < blocks.length; j++) {
                const block = blocks[j];
                const blockTime = block.start_timestamp || msgTime;

                // tool_result 在源数据中嵌入在 assistant 消息中，需要提取为独立 user 消息
                if (block.type === 'tool_result') {
                    const content = normalizeToolResultContent(block.content);
                    addProjectLine('user', {
                        promptId: uuidv4(), timestamp: blockTime,
                        permissionMode: 'auto', origin: { kind: 'human' }, promptSource: 'sdk',
                        toolUseResult: (block.is_error ? 'Error: ' : '') + (content || '').substring(0, 100),
                        sourceToolAssistantUUID: lastUuid,
                        message: { role: 'user', content: [{ type: 'tool_result', content, is_error: !!block.is_error, tool_use_id: block.tool_use_id || '' }] },
                    });
                    continue;
                }

                // stop_reason
                let stopReason;
                if (block.type === 'tool_use') stopReason = 'tool_use';
                else if (block.type === 'text' && j === lastTextIdx) stopReason = 'end_turn';

                if (block.type === 'thinking') {
                    addProjectLine('assistant', {
                        timestamp: blockTime,
                        message: msgTemplate(msg, model, [{ type: 'thinking', thinking: block.thinking || '', signature: block.signature || '' }]),
                    });
                } else if (block.type === 'text') {
                    addProjectLine('assistant', {
                        timestamp: blockTime,
                        message: msgTemplate(msg, model, [{ type: 'text', text: block.text || '' }], totalTokens, estimateOutputTokens(block), stopReason),
                    });
                } else if (block.type === 'tool_use') {
                    addProjectLine('assistant', {
                        timestamp: blockTime,
                        message: msgTemplate(msg, model, [{ type: 'tool_use', id: block.id || newToolCallId(), name: block.name || 'unknown', input: block.input || {} }], totalTokens, estimateOutputTokens(block), stopReason),
                    });
                }
            }
        }
    }

    // last-prompt
    addProjectLine('last-prompt', { lastPrompt: getInitialMessage(conv), leafUuid: lastUuid });

    // ---- 审计日志 (audit.jsonl) ----
    const auditLines = [];
    const { computeAuditHmac } = require('./utils');

    function makeAuditLine(fields) {
        const line = { ...fields };
        const hmac = computeAuditHmac(auditKey, JSON.stringify(line));
        line._audit_timestamp = new Date().toISOString();
        line._audit_hmac = hmac;
        return JSON.stringify(line);
    }

    // system init
    auditLines.push(makeAuditLine({
        type: 'system', subtype: 'init', cwd, session_id: cliSessionId,
        tools: getToolList(), mcp_servers: [], model, permissionMode: 'auto',
        slash_commands: [], apiKeySource: 'api_key', claude_code_version: '1.0.0',
        output_style: 'default', agents: [], skills: [], plugins: [],
        analytics_disabled: true, product_feedback_disabled: true,
        uuid: uuidv4(), memory_paths: [], fast_mode_state: 'disabled',
        timestamp: conv.created_at,
    }));
    auditLines.push(makeAuditLine({
        type: 'system', subtype: 'status', status: 'started',
        uuid: uuidv4(), session_id: cliSessionId, timestamp: conv.created_at,
    }));

    // 简化审计
    for (const msg of conv.chat_messages || []) {
        const mt = msg.created_at || new Date().toISOString();
        if (msg.sender === 'human' && msg.text && !(msg.content && msg.content.some(b => b.type === 'tool_result'))) {
            auditLines.push(makeAuditLine({
                type: 'user', uuid: uuidv4(), session_id: sessionIdShort,
                parent_tool_use_id: null, client_platform: 'desktop_app',
                timestamp: mt, message: { role: 'user', content: msg.text },
            }));
        } else if (msg.sender === 'assistant') {
            for (const block of msg.content || []) {
                const bt = block.start_timestamp || mt;
                if (block.type === 'thinking') {
                    auditLines.push(makeAuditLine(astAuditMsg(msg, model, [{ type: 'thinking', thinking: block.thinking || '', signature: block.signature || '' }], sessionIdShort, bt)));
                } else if (block.type === 'text') {
                    auditLines.push(makeAuditLine(astAuditMsg(msg, model, [{ type: 'text', text: block.text || '' }], sessionIdShort, bt)));
                } else if (block.type === 'tool_use') {
                    auditLines.push(makeAuditLine(astAuditMsg(msg, model, [{ type: 'tool_use', id: block.id || '', name: block.name || 'unknown', input: block.input || {} }], sessionIdShort, bt)));
                } else if (block.type === 'tool_result') {
                    const c = normalizeToolResultContent(block.content);
                    auditLines.push(makeAuditLine({
                        type: 'user', uuid: uuidv4(), session_id: sessionIdShort,
                        parent_tool_use_id: block.tool_use_id || null, client_platform: 'desktop_app', timestamp: bt,
                        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: block.tool_use_id || '', content: c, is_error: !!block.is_error }] },
                    }));
                }
            }
        }
    }

    return { metadata, projectLines, auditLines, auditKey, sessionId, cliSessionId, sessionDir };
}

// -- 内部辅助 --

function msgTemplate(msg, model, contentBlocks, inputTokens, outputTokens, stopReason) {
    const base = {
        id: msg.uuid || uuidv4(), type: 'message', role: 'assistant', model,
        usage: { input_tokens: inputTokens || 0, output_tokens: outputTokens || 0 },
        content: contentBlocks,
    };
    if (inputTokens) {
        base.usage = {
            input_tokens: inputTokens,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: outputTokens || 0,
            server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
            service_tier: 'standard',
            cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
        };
    }
    if (stopReason) base.stop_reason = stopReason;
    return base;
}

function astAuditMsg(msg, model, contentBlocks, sid, timestamp) {
    return {
        type: 'assistant', uuid: uuidv4(), session_id: sid,
        parent_tool_use_id: null, timestamp,
        message: { id: msg.uuid || uuidv4(), type: 'message', role: 'assistant', model, usage: { input_tokens: 0, output_tokens: 0 }, content: contentBlocks },
    };
}

function newToolCallId() {
    return 'call_' + uuidv4().substring(0, 8);
}

function normalizeToolResultContent(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(c => (c && c.text) || '').join('\n');
    return JSON.stringify(content);
}

function getToolList() {
    return ['Task', 'AskUserQuestion', 'Edit', 'Glob', 'Grep', 'Read', 'Skill',
        'TaskCreate', 'TaskList', 'Write', 'WebSearch', 'WebFetch', 'Bash'];
}

function getAgentTypes() {
    return ['claude', 'claude-code-guide', 'Explore', 'general-purpose', 'Plan', 'statusline-setup'];
}

function getSkillNames() {
    return ['deep-research', 'anthropic-skills:consolidate-memory', 'anthropic-skills:docx',
        'anthropic-skills:frontend-design', 'anthropic-skills:pdf', 'anthropic-skills:pdf-reading',
        'anthropic-skills:pptx', 'anthropic-skills:schedule', 'anthropic-skills:setup-cowork',
        'anthropic-skills:xlsx', 'init', 'review', 'security-review'];
}

module.exports = { convertConversation };
