// Prints the SQL that adds (or re-levels) one member, until the People page exists.
// Usage: npx wrangler@4 d1 execute ntf-id --remote --command "$(node tools/seed-member.mjs <email> <level> [--admin|--no-admin])"
// Levels: none, resident, senior, consultant. Admin is left as it is unless --admin or --no-admin is given.
// Run it from a maintainer's machine; never commit real emails.
const [email, level, flag] = process.argv.slice(2);
const LEVELS = ['none', 'resident', 'senior', 'consultant'];
if (!email || !/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email) || !LEVELS.includes(level) || (flag && flag !== '--admin' && flag !== '--no-admin')) {
  console.error('usage: node tools/seed-member.mjs <email> <none|resident|senior|consultant> [--admin|--no-admin]');
  process.exit(2);
}
const e = email.trim().toLowerCase();
const admin = flag === '--admin' ? 1 : 0;
const setAdmin = flag ? `, admin = ${admin}` : '';
const now = Date.now();
console.log(
  `INSERT INTO members (email, level, admin, created) SELECT '${e}', '${level}', ${admin}, ${now} ` +
  `WHERE NOT EXISTS (SELECT 1 FROM members WHERE email = '${e}' AND removed IS NULL); ` +
  `UPDATE members SET level = '${level}'${setAdmin} WHERE email = '${e}' AND removed IS NULL; ` +
  `INSERT INTO audit (actor, action, target, detail, at) SELECT NULL, 'seed', id, '${level}${flag ? ` ${flag.slice(2)}` : ''}', ${now} ` +
  `FROM members WHERE email = '${e}' AND removed IS NULL;`,
);
