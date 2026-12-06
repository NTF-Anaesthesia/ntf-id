// ntf-id Worker entry. The public web routes go through fetch(); session() and sessionAndCookie() are RPC
// methods reachable only by other Workers through a service binding (never from the internet).
// Binding contract: README.md.

import { WorkerEntrypoint } from 'cloudflare:workers';
import { handle, session, sessionAndCookie } from './app.js';
import { firebaseToken } from './firebase.js';

export default class NtfId extends WorkerEntrypoint {
  fetch(request) {
    return handle(request, this.env);
  }

  // Who is signed in: pass the incoming request's Cookie header (or the Request itself).
  // Returns { id, name, email, level, rank, tags, admin } or null.
  session(cookie) {
    return session(this.env, cookie);
  }

  // Same, plus a Set-Cookie value to pass on when the session was renewed: { who, setCookie }.
  sessionAndCookie(cookie) {
    return sessionAndCookie(this.env, cookie);
  }

  // Firebase bridge for Baby MO faculty ('babymo') and Journal club ('journalclub'): for a signed-in member holding
  // the app's tag, a one-hour Firebase custom token for their existing Firebase user (found by email; made if
  // none). Returns { token, uid, email, expiresIn, setCookie } or { error, setCookie }.
  async firebaseToken(cookie, app) {
    const { who, setCookie } = await sessionAndCookie(this.env, cookie);
    try {
      return { ...(await firebaseToken(this.env, who, app)), setCookie };
    } catch (e) {
      console.error('firebaseToken', app, String(e && e.message || e));
      return { error: 'firebase-unavailable', setCookie };
    }
  }
}
