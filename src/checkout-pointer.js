const fs = require('fs');
const path = require('path');

// The stable pointer (stable/mac or stable/windows) an AgentTerm checkout
// follows, read from its .git/HEAD rather than asked of git: on Windows the
// checkout is a \\wsl.localhost path the Windows side can read but has no git
// for. null for main, a detached HEAD, a worktree, or anything unreadable.
function checkoutPointer(root, fsApi = fs) {
  try {
    const head = fsApi.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8');
    const match = head.match(/^ref: refs\/heads\/(stable\/\S+)\s*$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

module.exports = { checkoutPointer };
