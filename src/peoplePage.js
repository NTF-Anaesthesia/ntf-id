// The People page: add a colleague, my invites, Baby MO faculty, and (admins) everyone.
// Drawn on the server; every button is a same-origin form POST checked again in src/people.js.

import { esc, page, redirect } from './http.js';
import {
  BOT_ONLY, canGiveTag, everyone, invite, inviteLevels, isTestAddress, memberByEmail, myInvites, removeMember, setAdmin,
  setLevel, setTag, TAG_OFF_WHO, undoInvite, waiting, withTag,
} from './people.js';
import { audit, LEVELS, TAGS } from './store.js';
import { APP_OF_TAG, syncTag } from './firebase.js';

export const LEVEL_LABEL = { none: 'Not yet added', mopex: 'MOPEX', resident: 'Resident', senior: 'Senior resident', consultant: 'Consultant (AC and above)' };
export const TAG_LABEL = {
  journalclub: 'Journal club',
  'babymo-faculty': 'Baby MO faculty',
  'mo-editor': 'MO guide editor',
  'handbook-editor': 'Handbook editor',
};
const GUIDES = 'https://guides.anantf.com';

const OK = {
  undone: 'Invite undone.',
  level: 'Level changed.',
  admin: 'Admin changed.',
  removed: 'Member removed; their sign-ins have ended.',
  tag: 'Tag changed.',
};

export function inviteMessage(actor, member) {
  const from = actor.name || actor.email;
  return `Hi! I have added you to the NTF Anaesthesia members' pages on anantf.com as ${LEVEL_LABEL[member.level] || member.level}. `
    + `Open ${GUIDES} and tap "Sign in with Google", using your Google account ${member.email}. `
    + `Use Chrome or Safari: Google does not allow sign-in inside WhatsApp's own browser. - ${from}`;
}

const who = (m) => (m.name ? `${esc(m.name)} <span class="app-muted">${esc(m.email)}</span>` : esc(m.email));

function form(action, fields, button, cls = 'app-btn app-btn--outline app-btn--small') {
  const hidden = Object.entries({ do: action, ...fields })
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<form method="post" action="/people" class="id-inline">${hidden}<button type="submit" class="${cls}">${button}</button></form>`;
}

function levelOptions(levels, selected) {
  return levels.map((l) => `<option value="${l}"${l === selected ? ' selected' : ''}>${esc(LEVEL_LABEL[l])}</option>`).join('');
}

function badges(m) {
  const b = [`<span class="app-badge app-badge--ink">${esc(LEVEL_LABEL[m.level] || m.level)}</span>`];
  if (m.admin) b.push('<span class="app-badge">Admin</span>');
  for (const t of m.tags) b.push(`<span class="app-badge app-badge--ok">${esc(TAG_LABEL[t] || t)}</span>`);
  return `<span class="id-badges">${b.join(' ')}</span>`;
}

function addSection(actor, typed = {}) {
  const levels = inviteLevels(actor);
  const level = levels.includes(typed.level) ? typed.level : levels[0];
  return `<section class="app-section"><h2 class="app-section-header">Add a colleague</h2>
  <form method="post" action="/people" class="app-card">
    <input type="hidden" name="do" value="invite">
    <label class="app-field"><span class="app-field-label">Their Google account email</span>
      <input class="app-input" type="email" name="email" required autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="email" placeholder="name@gmail.com" value="${esc(typed.email || '')}"></label>
    <label class="app-field"><span class="app-field-label">Level (yours or below)</span>
      <select class="app-input" name="level">${levelOptions(levels, level)}</select></label>
    <button type="submit" class="app-btn app-btn--primary app-btn--block">Add</button>
  </form>
  <p class="app-section-footer">No email is sent: you get a message to paste into WhatsApp. They are in as soon as they sign in with that Google account.
    Someone who signs in without being added sees only the open pages. Tags grant extra access alongside a member's level.</p></section>`;
}

function messageCard(actor, member) {
  const msg = inviteMessage(actor, member);
  return `<section class="app-section"><div class="app-card app-card--accent">
    <h2 class="app-card-title">Added ${esc(member.email)}</h2>
    <p class="app-small">Send them this message:</p>
    <textarea class="app-input id-msg" id="msg" readonly rows="5">${esc(msg)}</textarea>
    <div class="app-card-actions">
      <button type="button" class="app-btn app-btn--primary" data-copy-from="msg">Copy message</button>
      <a class="app-btn app-btn--plain" href="https://wa.me/?text=${esc(encodeURIComponent(msg))}" rel="noopener noreferrer">Open WhatsApp</a>
    </div></div></section>`;
}

function inviteState(m) {
  if (m.used) return 'signed in';
  if (m.changed) return 'changed by an admin';
  return m.raised ? 'had signed in before you added them' : 'waiting for their first sign-in';
}

function invitesSection(list) {
  if (!list.length) return '';
  const rows = list.map((m) => `<li class="app-row id-row"><span class="app-row-body">
      <span class="app-row-title">${who(m)}</span>
      <span class="app-row-sub">${esc(LEVEL_LABEL[m.level])} · ${inviteState(m)}${m.tags.length ? ' · holds a tag' : ''}</span></span>
      ${m.used || m.changed || m.tags.length ? '' : form('undo', { id: m.id }, 'Undo')}</li>`).join('');
  return `<section class="app-section"><h2 class="app-section-header">My invites</h2><ul class="app-list">${rows}</ul>
    <p class="app-section-footer">You can undo an invite until they first sign in. After that, ask an admin. An invite
    that holds a tag cannot be undone: take the tag off first. ${TAG_OFF_WHO}</p></section>`;
}

function babymoSection(list, actor, canInvite) {
  // No Remove on your own row: stepping down is done by another faculty member or an admin, never by a slip. No Remove
  // beside an anantf admin for someone who is not one (it would be refused).
  const rowEnd = (m) => {
    if (m.id === actor.id) return '<span class="app-small app-muted">You</span>';
    if (m.admin && !actor.admin) return '<span class="app-small app-muted">anantf admin</span>';
    return form('tag-off', { id: m.id, tag: 'babymo-faculty' }, 'Remove');
  };
  const rows = list.map((m) => `<li class="app-row id-row"><span class="app-row-body"><span class="app-row-title">${who(m)}</span></span>
      ${rowEnd(m)}</li>`).join('')
    || '<li class="app-row"><span class="app-row-body app-muted">No one yet.</span></li>';
  return `<section class="app-section"><h2 class="app-section-header">Baby MO faculty (${list.length})</h2>
  <ul class="app-list">${rows}</ul>
  <form method="post" action="/people" class="app-card id-gap">
    <input type="hidden" name="do" value="tag-on-email"><input type="hidden" name="tag" value="babymo-faculty">
    <label class="app-field"><span class="app-field-label">Add a member as faculty (their email)</span>
      <input class="app-input" type="email" name="email" required autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="email"></label>
    <button type="submit" class="app-btn app-btn--secondary app-btn--block">Add as faculty</button>
  </form>
  <p class="app-section-footer">Any Baby MO faculty member can add or remove faculty. ${canInvite
    ? 'They must have signed in once, or been added above.'
    : 'They must have signed in once at id.anantf.com.'}</p></section>`;
}

function memberControls(actor, m) {
  if (m.id === actor.id) return '<p class="app-small app-muted">This is you.</p>';
  const tagButtons = TAGS.map((t) => {
    const has = m.tags.includes(t);
    return form(has ? 'tag-off' : 'tag-on', { id: m.id, tag: t }, `${has ? 'Remove' : 'Give'} ${esc(TAG_LABEL[t])}`);
  }).join('');
  return `<form method="post" action="/people" class="id-level">
      <input type="hidden" name="do" value="level"><input type="hidden" name="id" value="${m.id}">
      <label class="app-field"><span class="app-field-label">Level</span>
      <select class="app-input" name="level">${levelOptions(LEVELS, m.level)}</select></label>
      <button type="submit" class="app-btn app-btn--secondary app-btn--small">Save level</button></form>
    <div class="id-buttons">${form('admin', { id: m.id, on: m.admin ? '0' : '1' }, m.admin ? 'Remove admin' : 'Make admin')}${tagButtons}</div>
    <details class="id-remove"><summary>Remove from anantf…</summary>
      <p class="app-small">They lose access at once and are signed out everywhere. The record stays in the log.</p>
      ${form('remove', { id: m.id }, `Remove ${esc(m.name || m.email)}`, 'app-btn app-btn--danger app-btn--small')}</details>`;
}

// One person in an admin list: tap to open their level, admin, tag and remove controls.
function memberRow(actor, m) {
  return `<li class="id-member"><details><summary class="app-row id-row"><span class="app-row-body">
      <span class="app-row-title">${who(m)}</span>
      <span class="app-row-sub">${badges(m)}${m.inviter ? ` · added by ${esc(m.inviter)}` : ''}${m.sub ? '' : ' · not signed in yet'}</span>
      ${m.row_unfinished ? '<span class="app-row-sub id-warn">An app row change (Remove or a tag) did not finish: press the same button again.</span>' : ''}
    </span></summary><div class="id-controls">${memberControls(actor, m)}</div></details></li>`;
}

const countOf = (list) => (list.total > list.length ? `showing ${list.length} of ${list.total}` : String(list.length));

// Colleagues who signed in before anyone added them: the admins' to-do list. Not shown when there is no one.
function waitingSection(actor, list) {
  if (!list.length) return '';
  return `<section class="app-section"><h2 class="app-section-header">Signed in, not yet added (${countOf(list)})</h2>
    <ul class="app-list">${list.map((m) => memberRow(actor, m)).join('')}</ul>
    <p class="app-section-footer">Newest sign-in first. They see only the open pages until someone gives them a level.
    They are in Everyone too.</p></section>`;
}

function everyoneSection(actor, list) {
  return `<section class="app-section"><h2 class="app-section-header">Everyone (${countOf(list)})</h2>
    <ul class="app-list">${list.map((m) => memberRow(actor, m)).join('')}</ul>
    <p class="app-section-footer">Admins only. Tap a person to change their level, admin or tags, or to remove them.</p></section>`;
}

const signInLink = (cfg) => `${cfg.self}/signin?return=${encodeURIComponent(`${cfg.self}/people`)}`;

export async function peoplePage(env, cfg, actor, { notice = '', error = '', added = null, setCookie = null, status = 200, typed = {} } = {}) {
  const cookies = setCookie ? [setCookie] : [];
  if (!actor) {
    return page('People', `<p class="app-text">Sign in to add colleagues.</p>
      <p><a class="app-btn app-btn--primary" href="${esc(signInLink(cfg))}">Sign in with Google</a></p>`, { cookies, status });
  }
  let body = '';
  if (error) body += `<p class="id-note id-note--bad" role="alert">${esc(error)}</p>`;
  if (notice) body += `<p class="id-note id-note--ok" role="status">${esc(notice)}</p>`;
  body += `<p class="app-text app-muted">Signed in as ${esc(actor.name || actor.email)} · ${esc(LEVEL_LABEL[actor.level])}${actor.admin ? ' · admin' : ''}</p>`;
  const member = actor.admin || actor.rank >= 1;
  const faculty = canGiveTag(actor, 'babymo-faculty');
  if (!member && !faculty) {
    body += `<p class="app-text">You are signed in but not yet a member. Ask a colleague who is a member to add
      <b>${esc(actor.email)}</b> on this page.</p>`;
  }
  if (member) {
    if (added) body += messageCard(actor, added);
    body += addSection(actor, typed);
    body += invitesSection(await myInvites(env.DB, actor));
  }
  if (faculty) body += babymoSection(await withTag(env.DB, 'babymo-faculty', actor), actor, member);
  if (actor.admin) {
    body += waitingSection(actor, await waiting(env.DB, actor));
    body += everyoneSection(actor, await everyone(env.DB, actor));
  }
  body += `<p class="app-small id-foot"><a href="/">Sign-in page</a> <a href="${GUIDES}">Guides</a> <a href="https://anantf.com/privacy">Privacy</a></p>`;
  return page('People', body, { cookies, status, wide: !!actor.admin });
}

export async function peoplePost(request, env, cfg, actor) {
  if (!actor) return redirect(signInLink(cfg), { status: 303 });
  const type = request.headers.get('Content-Type') || '';
  const f = type.startsWith('application/x-www-form-urlencoded') || type.startsWith('multipart/form-data')
    ? await request.formData().catch(() => null) : null;
  const get = (k) => (f && typeof f.get(k) === 'string' ? f.get(k) : '');
  const action = get('do');
  let out;
  let ok;
  try {
  switch (action) {
    case 'invite': {
      out = await invite(env.DB, actor, { email: get('email'), level: get('level') });
      if (!out.error) return redirect(`${cfg.self}/people?added=${out.member.id}`, { status: 303 });
      break;
    }
    case 'undo': out = await undoInvite(env.DB, actor, get('id')); ok = 'undone'; break;
    case 'level': out = await setLevel(env.DB, actor, get('id'), get('level')); ok = 'level'; break;
    case 'admin': out = await setAdmin(env.DB, actor, get('id'), get('on') === '1'); ok = 'admin'; break;
    case 'remove':
      out = await removeMember(env.DB, actor, get('id'), Date.now(), {
        before: (m, tags) => firebaseRows(env, actor, m, tags.map((t) => [t, false])),
      });
      ok = 'removed';
      break;
    case 'tag-on': case 'tag-off': case 'tag-on-email': {
      const on = action !== 'tag-off';
      const tag = get('tag');
      let id = get('id');
      if (action === 'tag-on-email') {
        // A test bot gets the same answer for every real address, member or not.
        if (actor.bot && !isTestAddress(get('email').trim())) { out = { error: BOT_ONLY }; break; }
        const m = await memberByEmail(env.DB, get('email'));
        if (!m) {
          const canAdd = actor.admin || actor.rank >= 1;
          out = { error: canAdd ? 'No member with that email: add them first, or ask them to sign in once.'
            : 'No one with that email yet: ask them to sign in once at id.anantf.com, then add them here.' };
          break;
        }
        id = m.id;
      }
      // Giving: the app row is (re)written every time, so giving again repairs it. Taking: only from a holder.
      out = await setTag(env.DB, actor, id, tag, on, Date.now(), {
        before: (m, held) => (on || held ? firebaseRows(env, actor, m, [[tag, on]]) : null),
      });
      ok = 'tag';
      break;
    }
    default: out = { error: 'Unknown action.' };
  }
  } catch (e) {
    // The database failed part-way (the Firebase step, if any, has already run; repeating it is safe).
    console.error('people', action, String((e && e.message) || e));
    return peoplePage(env, cfg, actor, {
      error: 'This could not be saved just now. Some of it may be done already: press the same button again in a minute.',
      status: 503,
    }).catch(() => page('People', '<p>The sign-in database cannot be reached just now. Please press the same button again in a minute.</p>', { status: 503 }));
  }
  if (out.error) {
    const typed = action === 'invite' ? { email: get('email').slice(0, 254), level: get('level') } : {};
    return peoplePage(env, cfg, actor, { error: out.error, status: 400, typed });
  }
  return redirect(`${cfg.self}/people?ok=${ok}`, { status: 303 });
}

// Firebase apps: give or take each app's member row to match a tag change, before the change is written here, so a
// failure leaves both sides as they were and the same button can simply be pressed again. Every outcome is audited.
// On success returns { rows: { <tag>: { pending, key } } } for setTag to keep with the grant (migrations/0003).
// Removals are checked in every app first (an app admin's row is refused, an app that cannot be reached stops it), and
// only then is any row deleted, so a refusal never leaves one app's row already gone.
const REFUSED = {
  'app-admin-jc': 'They are a Journal club admin. Make them a plain member inside Journal club first, then try again here.',
  'app-admin': 'They are a Baby MO admin: only an anantf admin can take Baby MO faculty from them.',
  'account-conflict': 'Nothing changed: the Journal club account for that Google address is already used by another member. Ask the owner to check it by hand.',
};

async function auditRow(env, actor, member, app, on, bad, what) {
  try {
    await audit(env.DB, {
      actor: actor.id, action: bad ? 'firebase-row-failed' : 'firebase-row', target: member.id,
      detail: `${app} ${on ? 'on' : 'off'}: ${what}`,
    });
  } catch (e) {
    console.error('audit', String((e && e.message) || e));
  }
}

async function firebaseRows(env, actor, member, changes) {
  for (const [tag, on] of changes) {
    const app = APP_OF_TAG[tag];
    if (!app || on) continue;
    let res;
    try {
      res = await syncTag(env, app, member, false, { actorAdmin: !!actor.admin, check: true });
    } catch (e) {
      res = { error: String((e && e.message) || e).slice(0, 200) };
    }
    if (res.error || REFUSED[res.skipped]) {
      await auditRow(env, actor, member, app, false, true, res.error || res.skipped);
      return { error: REFUSED[res.skipped] || `Nothing changed: the ${TAG_LABEL[tag]} app could not be reached just now. Try again in a minute.` };
    }
  }
  const failed = [];
  const done = [];
  const rows = {};
  for (const [tag, on] of changes) {
    const app = APP_OF_TAG[tag];
    if (!app) continue;
    const label = TAG_LABEL[tag].replace(' faculty', '');
    let res;
    try {
      res = await syncTag(env, app, member, on, { actorAdmin: !!actor.admin });
    } catch (e) {
      res = { error: String((e && e.message) || e).slice(0, 200), partial: !!(e && e.partial) };
    }
    const refused = REFUSED[res.skipped];
    const bad = res.error || refused;
    if (res.done && res.done !== 'none' && res.done !== 'kept') done.push(`${label} row was ${on ? 'added' : 'removed'}`);
    if (res.partial) done.push(`${label} rows were partly removed`);
    rows[tag] = { pending: !(res.done && res.pending === false), key: res.key || null };
    if (res.done || bad || res.skipped === 'not-signed-in') {
      await auditRow(env, actor, member, app, on, bad, res.done || res.error || res.skipped);
    }
    // Changed in the app between the check and now: refuse the same way.
    if (refused) return { error: refused + (done.length ? ` (The ${done.join(' and the ')} already.)` : '') };
    if (bad) failed.push(TAG_LABEL[tag]);
  }
  if (!failed.length) return { rows };
  const what = `the ${failed.join(' and ')} app could not be updated just now`;
  if (!done.length) return { error: `Nothing changed: ${what}. Try again in a minute.` };
  return { error: `The ${done.join(' and the ')}, but ${what}, so nothing else changed here. Press the same button again in a minute.` };
}

// GET /people: the ?added= card is shown only to the member who made that invite.
export async function peopleGet(env, cfg, actor, url, setCookie) {
  const k = url.searchParams.get('ok');
  const notice = k && Object.hasOwn(OK, k) ? OK[k] : '';
  let added = null;
  const id = Number(url.searchParams.get('added'));
  if (actor && Number.isSafeInteger(id) && id > 0) {
    const row = await env.DB.prepare('SELECT id, email, level FROM members WHERE id = ? AND invited_by = ? AND removed IS NULL')
      .bind(id, actor.id).first();
    if (row) added = row;
  }
  return peoplePage(env, cfg, actor, { notice, added, setCookie });
}
