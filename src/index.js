// ntf-id Worker entry. The public web routes go through fetch(); session() and sessionAndCookie() are RPC
// methods reachable only by other Workers through a service binding (never from the internet).
// Binding contract: README.md.

import { WorkerEntrypoint } from 'cloudflare:workers';
import { handle, session, sessionAndCookie } from './app.js';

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
}
