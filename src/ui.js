// The one script and stylesheet the Worker serves (CSP: script-src 'self', no inline script).
// Looks come from the NTF design kit (https://design.anantf.com/v1/app.css); this sheet only adds what the kit lacks.

// Copy buttons: the clipboard is used only where it exists and agrees (checked, and its call wrapped in try/catch);
// in an app's built-in browser it is often missing or refused, so the text is then selected and the button says
// "Press and hold to copy". A read-only box marked data-select selects itself when tapped. Buttons marked
// data-needs-script start hidden, so a page with script blocked shows only what works there.
export const APP_JS = `(() => {
  const selectAll = (el) => {
    el.focus();
    el.select();
    try { el.setSelectionRange(0, el.value.length); } catch (err) { /* not a text box */ }
  };
  document.addEventListener('focusin', (e) => {
    if (e.target.matches && e.target.matches('[data-select]')) selectAll(e.target);
  });
  document.addEventListener('click', (e) => {
    const sel = e.target.closest('[data-select]');
    if (sel) { selectAll(sel); return; }
    const b = e.target.closest('#copy, [data-copy-from]');
    if (!b) return;
    const from = b.dataset.copyFrom && document.getElementById(b.dataset.copyFrom);
    const text = from ? from.value : b.dataset.link;
    if (!b.dataset.label) b.dataset.label = b.textContent;
    const fallback = () => {
      if (from) selectAll(from);
      b.textContent = 'Press and hold to copy';
    };
    let copying = null;
    try {
      const cb = navigator.clipboard;
      if (cb && typeof cb.writeText === 'function') copying = cb.writeText(text);
    } catch (err) {
      copying = null;
    }
    if (!copying || typeof copying.then !== 'function') { fallback(); return; }
    copying.then(() => {
      b.textContent = 'Copied';
      setTimeout(() => { b.textContent = b.dataset.label; }, 2000);
    }, fallback);
  });
  for (const el of document.querySelectorAll('[data-needs-script]')) el.hidden = false;
})();`;

export const APP_CSS = `[hidden]{display:none!important}
.app-main{max-width:36rem;margin:0 auto}
.app-main.id-wide{max-width:48rem}
.ok{color:var(--app-ok)}.no{color:var(--app-bad)}
.small{font-size:var(--app-t-footnote);color:var(--app-muted)}
main>p,main>form{padding:0 var(--app-s1)}
.id-note{margin:0 0 var(--app-s4);padding:var(--app-s3) var(--app-s4);border-radius:var(--app-r-md)}
.id-note--ok{background:var(--app-ok-bg);color:var(--app-ok)}
.id-note--bad{background:var(--app-bad-bg);color:var(--app-bad)}
.id-warn{color:var(--app-bad)}
.id-inline{display:inline;margin:0}
.id-row{gap:var(--app-s3)}
.id-row .id-inline{flex:none}
.id-badges{display:inline-flex;flex-wrap:wrap;gap:4px;vertical-align:middle}
.id-gap{margin-top:var(--app-s3)}
.id-msg{min-height:8rem;margin:var(--app-s2) 0 0}
.id-member>details>summary{list-style:none;cursor:pointer}
.id-member>details>summary::-webkit-details-marker{display:none}
.id-member+.id-member{border-top:1px solid var(--app-line)}
.id-controls{padding:0 var(--app-s4) var(--app-s4)}
.id-level{display:flex;flex-wrap:wrap;align-items:flex-end;gap:var(--app-s2);margin:0 0 var(--app-s3)}
.id-level .app-field{flex:1 1 12rem;margin:0}
.id-buttons{display:flex;flex-wrap:wrap;gap:var(--app-s2);margin:0 0 var(--app-s3)}
.id-foot{display:flex;flex-wrap:wrap;gap:0 var(--app-s4)}
.id-foot a,.id-tap{display:inline-flex;align-items:center;min-height:44px}
.id-remove summary{cursor:pointer;color:var(--app-bad);font-size:var(--app-t-subhead);padding:var(--app-s2) 0}`;
