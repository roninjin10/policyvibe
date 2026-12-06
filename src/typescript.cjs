// TypeScript ships as CommonJS. A named bridge lets Node load it directly
// without scanning the entire compiler for synthetic ESM named exports.
exports.ts = require("typescript");
