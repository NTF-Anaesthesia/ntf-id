// The one script and stylesheet the Worker serves (CSP: script-src 'self', no inline script).

export const APP_JS = `document.addEventListener('click', (e) => {
  const b = e.target.closest('#copy');
  if (!b) return;
  navigator.clipboard.writeText(b.dataset.link).then(() => { b.textContent = 'Copied'; },
    () => { b.textContent = b.dataset.link; });
});`;

export const APP_CSS = `body{font:16px/1.5 system-ui,sans-serif;margin:0;color:#1a1a1a;background:#fff}
main{max-width:34rem;margin:0 auto;padding:1.25rem}
h1{font-size:1.4rem}.ok{color:#0a6b2f}.no{color:#a11}
.btn,button{display:inline-block;padding:.7rem 1rem;border:1px solid #888;border-radius:8px;background:#f4f4f4;
color:inherit;text-decoration:none;font:inherit;cursor:pointer}.small{font-size:.85rem;color:#555}`;
