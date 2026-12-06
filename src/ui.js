// The one script and stylesheet the Worker serves (CSP: script-src 'self', no inline script).
// Looks come from the NTF design kit (https://design.anantf.com/v1/app.css); this sheet only adds what the kit lacks.

export const APP_JS = `document.addEventListener('click', (e) => {
  const b = e.target.closest('#copy, [data-copy-from]');
  if (!b) return;
  const from = b.dataset.copyFrom && document.getElementById(b.dataset.copyFrom);
  const text = from ? from.value : b.dataset.link;
  const label = b.textContent;
  navigator.clipboard.writeText(text).then(() => {
    b.textContent = 'Copied';
    setTimeout(() => { b.textContent = label; }, 2000);
  }, () => {
    if (from) { from.focus(); from.select(); } else { b.textContent = text; }
  });
});`;

export const APP_CSS = `.app-main{max-width:36rem;margin:0 auto}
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
