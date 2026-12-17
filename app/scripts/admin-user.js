/**
 * 命令行用户/VIP/管理员管理工具（直接按单行更新 SQLite 存储，不覆盖并发积分）
 * 用法：
 *   node app/scripts/admin-user.js list
 *   node app/scripts/admin-user.js set-role <用户名> superadmin|admin|user
 *   node app/scripts/admin-user.js set-vip <用户名> on|off
 *   node app/scripts/admin-user.js set-score <用户名> <分数>
 *   node app/scripts/admin-user.js ban <用户名>
 *   node app/scripts/admin-user.js unban <用户名>
 */
const { users } = require('../shared');

function usage() {
  console.log(`用法:
  node app/scripts/admin-user.js list
  node app/scripts/admin-user.js set-role <用户名> superadmin|admin|user
  node app/scripts/admin-user.js set-vip <用户名> on|off
  node app/scripts/admin-user.js set-score <用户名> <分数>
  node app/scripts/admin-user.js ban <用户名>
  node app/scripts/admin-user.js unban <用户名>`);
}

function main() {
  const [cmd, username, arg] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') return usage();

  if (cmd === 'list') {
    const list = users.readUsers();
    console.table(list.map(u => ({
      username: u.username,
      role: users.normalizeRole(u.role),
      score: u.score || 0,
      vip: !!u.vip,
      banned: !!u.banned
    })));
    return;
  }

  if (!username) {
    console.error('缺少用户名');
    process.exit(1);
  }
  const found = users.findUserByName(username);
  if (!found.user) {
    console.error(`用户不存在: ${username}`);
    process.exit(1);
  }

  const patch = {};
  if (cmd === 'set-role') {
    if (arg !== 'superadmin' && arg !== 'admin' && arg !== 'user') {
      console.error('无效角色（仅支持 superadmin、admin 或 user）:', arg);
      process.exit(1);
    }
    patch.role = arg;
  } else if (cmd === 'set-vip') {
    patch.vip = arg === 'on' || arg === 'true' || arg === '1';
  } else if (cmd === 'set-score') {
    const n = parseInt(arg, 10);
    if (!Number.isFinite(n)) {
      console.error('无效分数:', arg);
      process.exit(1);
    }
    patch.score = n;
  } else if (cmd === 'ban') {
    patch.banned = true;
  } else if (cmd === 'unban') {
    patch.banned = false;
  } else {
    console.error('未知命令:', cmd);
    usage();
    process.exit(1);
  }

  if (!users.updateUserFields(found.user.username, patch)) {
    console.error('更新失败');
    process.exit(1);
  }
  if (patch.banned === true && typeof users.deleteSessionsByUsername === 'function') {
    users.deleteSessionsByUsername(found.user.username);
  }
  const latest = users.findUserByName(found.user.username).user;
  console.log('更新成功:', users.publicUserPayload(latest));
}

main();
