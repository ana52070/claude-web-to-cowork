/**
 * claude-web-to-cowork — 公共 API
 */
const { detectCoworkPaths, findTargetDir } = require('./platforms');
const { convertConversation } = require('./converter');
const { writeSession, backupDirectory, removeSession } = require('./writer');

module.exports = {
    detectCoworkPaths,
    findTargetDir,
    convertConversation,
    writeSession,
    backupDirectory,
    removeSession,
};
