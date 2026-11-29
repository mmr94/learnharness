/** The gateway owns only account screens; learning content remains in LearnHarness.
 * No provider credential, password value, or account registry is rendered here. */
const COPY = {
  fr: {
    pageTitle: 'Connexion — LearnHarness', accountTitle: 'Votre compte — LearnHarness', sourceCode: 'Code source du fork',
    loginHeading: 'Retrouver votre espace', loginIntro: 'Connectez-vous pour reprendre votre apprentissage.',
    username: 'Identifiant', password: 'Mot de passe', showPassword: 'Afficher le mot de passe', hidePassword: 'Masquer le mot de passe', show: 'Afficher', hide: 'Masquer',
    signIn: 'Se connecter', signingIn: 'Connexion…', required: 'Saisissez votre identifiant et votre mot de passe.',
    accountsNote: 'Les comptes sont créés par votre administrateur.',
    accountHeading: 'Votre compte', signedInAs: 'Connecté avec le compte',
    accountNote: 'Vos cours, vos révisions et vos connexions IA appartiennent à cet espace.',
    resume: 'Reprendre mon apprentissage', signOut: 'Se déconnecter', signingOut: 'Déconnexion…',
    signOutNote: 'La déconnexion ferme cet accès sur cet appareil. Les apprentissages enregistrés sont conservés.',
    loggedOut: 'Vous êtes déconnecté', loggedOutNote: 'Vous pouvez maintenant vous connecter à un autre compte.',
    loggedIn: 'Connexion réussie', loggedInNote: 'Ouverture de votre espace…',
    continue: 'Continuer', continuing: 'Ouverture…',
    returnLogin: 'Revenir à la connexion', language: 'Langue', skip: 'Aller au contenu',
  },
  en: {
    pageTitle: 'Sign in — LearnHarness', accountTitle: 'Your account — LearnHarness', sourceCode: 'Fork source code',
    loginHeading: 'Return to your space', loginIntro: 'Sign in to continue learning.',
    username: 'Username', password: 'Password', showPassword: 'Show password', hidePassword: 'Hide password', show: 'Show', hide: 'Hide',
    signIn: 'Sign in', signingIn: 'Signing in…', required: 'Enter your username and password.',
    accountsNote: 'Accounts are created by your administrator.',
    accountHeading: 'Your account', signedInAs: 'Signed in as',
    accountNote: 'Your lessons, reviews and AI connections belong to this space.',
    resume: 'Continue learning', signOut: 'Sign out', signingOut: 'Signing out…',
    signOutNote: 'Signing out closes this access on this device. Your saved learning records are kept.',
    loggedOut: 'You are signed out', loggedOutNote: 'You can now sign in to another account.',
    loggedIn: 'Signed in', loggedInNote: 'Opening your space…',
    continue: 'Continue', continuing: 'Opening…',
    returnLogin: 'Return to sign in', language: 'Language', skip: 'Skip to content',
  },
};

function language(value) { return value === 'en' ? 'en' : 'fr'; }
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}
function jsValue(value) { return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'); }
/** Defense in depth: the HTTP server must validate its redirect independently. */
export function safeInternalNext(value, fallback = '/') {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  return value;
}

const STYLES = `
:root{color-scheme:dark;--background:#141414;--foreground:#e6e6e6;--card:#1c1c1c;--border:#434343;--muted:#a3a3a3;--danger:#f87171;--radius:8px;font-family:"Source Sans 3",ui-sans-serif,system-ui,sans-serif;font-size:16px;line-height:1.5;background:var(--background);color:var(--foreground)}
*{box-sizing:border-box}body{margin:0;min-height:100dvh}button,input{font:inherit}button,a{-webkit-tap-highlight-color:transparent}button:not(:disabled),a{cursor:pointer}a{color:inherit;text-underline-offset:3px}a:hover{text-decoration-thickness:2px}button:focus-visible,a:focus-visible,input:focus-visible{outline:2px solid var(--foreground);outline-offset:3px}button:disabled{cursor:wait;opacity:.72}input{width:100%;min-width:0;min-height:48px;border:1px solid var(--border);border-radius:var(--radius);background:var(--background);color:var(--foreground);padding:10px 12px;line-height:1.5}input[aria-invalid=true]{border-color:var(--danger)}input:-webkit-autofill{-webkit-text-fill-color:var(--foreground);box-shadow:0 0 0 1000px var(--background) inset}label{display:block;margin-bottom:6px;font-weight:600}.page{min-height:100dvh;display:grid;place-items:center;padding:max(24px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}.panel{width:min(100%,420px);border:1px solid var(--border);border-radius:16px;background:var(--card);padding:28px}.brand-row{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:36px}.brand{display:flex;align-items:center;gap:10px;text-decoration:none;font-family:"JetBrains Mono",ui-monospace,SFMono-Regular,monospace;font-size:15px;font-weight:600}.brand img{width:32px;height:32px;display:block}.languages{display:flex;gap:2px;align-items:center;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12px}.languages a{display:grid;place-items:center;min-width:40px;min-height:40px;padding:8px;text-decoration:none;border-radius:6px;color:var(--muted)}.languages a:hover{background:#2a2a2a;color:var(--foreground)}.languages a[aria-current=page]{border:1px solid var(--border);color:var(--foreground)}h1{font-family:"lh-cmu",Georgia,serif;font-size:28px;line-height:1.2;font-weight:700;margin:0 0 12px}p{margin:0}.intro,.note{color:var(--muted)}.intro{margin-bottom:24px}.field{margin-bottom:20px}.password-wrap{position:relative}.password-wrap input{padding-right:100px}.password-toggle{position:absolute;right:4px;top:4px;bottom:4px;max-width:94px;min-height:40px;padding:4px 10px;background:transparent;color:var(--muted);border:0;border-radius:6px;font-size:13px}.password-toggle:hover{background:#2a2a2a;color:var(--foreground)}.error-slot{min-height:48px;margin-bottom:12px}.error{font-size:14px;color:var(--danger);overflow-wrap:anywhere}.action{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:48px;padding:10px 16px;border:1px solid var(--foreground);border-radius:var(--radius);background:var(--foreground);color:var(--background);font-weight:600;text-decoration:none;line-height:1.5}.action:hover{background:#fff;border-color:#fff}.action:active{transform:translateY(1px)}.action.secondary{color:var(--foreground);background:transparent;border-color:var(--border)}.action.secondary:hover{background:#2a2a2a}.note{font-size:13px;margin-top:20px}.account-name{margin:4px 0 20px;overflow-wrap:anywhere;font-family:"JetBrains Mono",ui-monospace,monospace}.account-actions{display:grid;gap:12px;margin-top:24px}.account-actions form{margin:0}.source-link{margin-top:28px;text-align:center;font-size:13px;color:var(--muted)}.skip{position:fixed;left:12px;top:12px;padding:8px 12px;transform:translateY(-200%);background:var(--foreground);color:var(--background);border-radius:6px;z-index:1}.skip:focus{transform:translateY(0)}.spinner{width:15px;height:15px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;display:none;animation:spin .8s linear infinite}button[aria-busy=true] .spinner{display:inline-block}button[aria-busy=false] .spinner{display:none}@keyframes spin{to{transform:rotate(360deg)}}@media(max-width:480px){.page{align-items:start;padding-top:max(24px,env(safe-area-inset-top))}.panel{padding:24px 20px}.brand-row{margin-bottom:32px}h1{font-size:26px}}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}.action:active{transform:none}}@media(forced-colors:active){input,.panel,.action{border:1px solid CanvasText}.error{color:CanvasText}}`;

function languageLinks(locale, pathname, next) {
  const copy = COPY[locale];
  return `<nav class="languages" aria-label="${copy.language}">${['fr', 'en'].map(value => {
    const search = new URLSearchParams({ lang: value });
    if (next) search.set('next', next);
    return `<a href="${pathname}?${escapeHtml(search)}" lang="${value}" hreflang="${value}"${locale === value ? ' aria-current="page"' : ''}>${value === 'fr' ? 'FR' : 'EN'}</a>`;
  }).join('')}</nav>`;
}
function page({ locale, title, nonce, body, script = '' }) {
  const copy = COPY[locale];
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="dark"><title>${escapeHtml(title)}</title><link rel="icon" href="/icons/icon-192.png"><style nonce="${escapeHtml(nonce)}">${STYLES}</style></head><body><a class="skip" href="#main">${copy.skip}</a><div class="page"><main id="main" class="panel">${body}<footer class="source-link"><a href="https://github.com/mmr94/learnharness/tree/dev/personal-learning-setup">${copy.sourceCode}</a></footer></main></div>${script ? `<script nonce="${escapeHtml(nonce)}">${script}</script>` : ''}</body></html>`;
}
function brand(locale, pathname, next) {
  return `<header class="brand-row"><a class="brand" href="/auth/account" aria-label="LearnHarness"><img src="/icons/icon-192.png" alt="" width="32" height="32">LearnHarness</a>${languageLinks(locale, pathname, next)}</header>`;
}

export function renderLogin({ locale: requestedLocale = 'fr', error = '', next: requestedNext = '/', csrfToken = '', username = '', nonce = '' } = {}) {
  const locale = language(requestedLocale), copy = COPY[locale], next = safeInternalNext(requestedNext);
  const errorText = typeof error === 'string' ? error : '';
  const invalid = errorText ? ' aria-invalid="true"' : '';
  const body = `${brand(locale, '/auth/login', next)}<h1>${copy.loginHeading}</h1><p class="intro">${copy.loginIntro}</p><form id="login-form" method="post" action="/auth/login" novalidate><input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}"><input type="hidden" name="next" value="${escapeHtml(next)}"><input type="hidden" name="lang" value="${locale}"><div class="field"><label for="username">${copy.username}</label><input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="128" value="${escapeHtml(username)}" aria-describedby="login-error"${invalid}></div><div class="field"><label for="password">${copy.password}</label><div class="password-wrap"><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="1024" aria-describedby="login-error"${invalid}><button id="password-toggle" class="password-toggle" type="button" aria-controls="password" aria-pressed="false" aria-label="${copy.showPassword}" hidden>${copy.show}</button></div></div><div class="error-slot"><p id="login-error" class="error" role="alert" aria-live="polite">${escapeHtml(errorText)}</p></div><button id="sign-in" class="action" type="submit" aria-busy="false"><span class="spinner" aria-hidden="true"></span><span data-label>${copy.signIn}</span></button></form><p class="note">${copy.accountsNote}</p>`;
  const script = `(()=>{const form=document.getElementById('login-form'),user=document.getElementById('username'),password=document.getElementById('password'),toggle=document.getElementById('password-toggle'),button=document.getElementById('sign-in'),error=document.getElementById('login-error');const text=${jsValue({ show: copy.show, hide: copy.hide, showLabel: copy.showPassword, hideLabel: copy.hidePassword, required: copy.required, signIn: copy.signIn, signingIn: copy.signingIn })};toggle.hidden=false;toggle.addEventListener('click',()=>{const visible=password.type==='password';password.type=visible?'text':'password';toggle.setAttribute('aria-pressed',String(visible));toggle.setAttribute('aria-label',visible?text.hideLabel:text.showLabel);toggle.textContent=visible?text.hide:text.show;});let pending=false;form.addEventListener('submit',event=>{if(pending){event.preventDefault();return;}if(!user.value.trim()||!password.value){event.preventDefault();error.textContent=text.required;user.setAttribute('aria-invalid',String(!user.value.trim()));password.setAttribute('aria-invalid',String(!password.value));(!user.value.trim()?user:password).focus();return;}pending=true;button.disabled=true;button.setAttribute('aria-busy','true');button.querySelector('[data-label]').textContent=text.signingIn;});window.addEventListener('pageshow',event=>{if(event.persisted){pending=false;button.disabled=false;button.setAttribute('aria-busy','false');button.querySelector('[data-label]').textContent=text.signIn;password.value='';password.type='password';toggle.setAttribute('aria-pressed','false');toggle.setAttribute('aria-label',text.showLabel);toggle.textContent=text.show;}});if(error.textContent.trim())user.focus();})();`;
  return page({ locale, title: copy.pageTitle, nonce, body, script });
}

export function renderAccount({ locale: requestedLocale = 'fr', username = '', csrfToken = '', nonce = '' } = {}) {
  const locale = language(requestedLocale), copy = COPY[locale];
  const body = `${brand(locale, '/auth/account')}<h1>${copy.accountHeading}</h1><p class="note">${copy.signedInAs}</p><p class="account-name">${escapeHtml(username)}</p><p class="intro">${copy.accountNote}</p><div class="account-actions"><a class="action" href="/">${copy.resume}</a><form id="logout-form" method="post" action="/auth/logout" novalidate><input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}"><input type="hidden" name="lang" value="${locale}"><button class="action secondary" type="submit" aria-busy="false"><span class="spinner" aria-hidden="true"></span><span data-label>${copy.signOut}</span></button></form></div><p class="note">${copy.signOutNote}</p>`;
  const script = `(()=>{const form=document.getElementById('logout-form'),button=form.querySelector('button');let pending=false;form.addEventListener('submit',event=>{if(pending){event.preventDefault();return;}pending=true;button.disabled=true;button.setAttribute('aria-busy','true');button.querySelector('[data-label]').textContent=${jsValue(copy.signingOut)};});window.addEventListener('pageshow',event=>{if(event.persisted){pending=false;button.disabled=false;button.setAttribute('aria-busy','false');button.querySelector('[data-label]').textContent=${jsValue(copy.signOut)};}});})();`;
  return page({ locale, title: copy.accountTitle, nonce, body, script });
}

function handoffAction(value, baseOrigin) {
  let target, base;
  try { target = new URL(value); base = new URL(baseOrigin); }
  catch { throw new TypeError('Invalid account handoff destination.'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.port || base.pathname !== '/' || base.search || base.hash
    || target.protocol !== 'https:' || target.username || target.password || target.port || target.pathname !== '/auth/handoff' || target.search || target.hash
    || !target.hostname.endsWith('.' + base.hostname)) throw new TypeError('Invalid account handoff destination.');
  const accountLabel = target.hostname.slice(0, -(base.hostname.length + 1));
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(accountLabel)) throw new TypeError('Invalid account handoff destination.');
  return target.href;
}

/** The one-use ticket crosses origins only in a native POST body. The server
 * validates the destination and binds the ticket before calling this renderer.
 * Its CSP must allow this exact destination origin in form-action. */
/** @param {{locale?: string, action?: string, ticket?: string, nonce?: string, baseOrigin?: string}} [options] */
export function renderHandoff({ locale: requestedLocale = 'fr', action, ticket = '', nonce = '', baseOrigin = 'https://learning.mimtech.fr' } = {}) {
  const locale = language(requestedLocale), copy = COPY[locale], destination = handoffAction(action, baseOrigin);
  const body = `<header class="brand-row"><span class="brand"><img src="/icons/icon-192.png" alt="" width="32" height="32">LearnHarness</span></header><h1>${copy.loggedIn}</h1><p class="intro">${copy.loggedInNote}</p><form id="handoff-form" method="post" action="${escapeHtml(destination)}" novalidate><input type="hidden" name="ticket" value="${escapeHtml(ticket)}"><input type="hidden" name="lang" value="${locale}"><button id="handoff-submit" class="action" type="submit" aria-busy="false"><span class="spinner" aria-hidden="true"></span><span data-label>${copy.continue}</span></button></form>`;
  const script = `(()=>{const form=document.getElementById('handoff-form'),button=document.getElementById('handoff-submit');let pending=false;form.addEventListener('submit',event=>{if(pending){event.preventDefault();return;}pending=true;button.disabled=true;button.setAttribute('aria-busy','true');button.querySelector('[data-label]').textContent=${jsValue(copy.continuing)};});window.addEventListener('pageshow',event=>{if(event.persisted){pending=false;button.disabled=false;button.setAttribute('aria-busy','false');button.querySelector('[data-label]').textContent=${jsValue(copy.continue)};}});form.requestSubmit();})();`;
  return page({ locale, title: copy.loggedIn + ' — LearnHarness', nonce, body, script });
}

/** Render only after the server has committed the login or logout transition. */
/** @param {{locale?: string, next?: string, nonce?: string, signedIn?: boolean}} [options] */
export function renderLogoutPage({ locale: requestedLocale = 'fr', next: requestedNext, nonce = '', signedIn = false } = {}) {
  const locale = language(requestedLocale), copy = COPY[locale], next = safeInternalNext(requestedNext, signedIn ? '/' : '/auth/login');
  const heading = signedIn ? copy.loggedIn : copy.loggedOut;
  const body = `<header class="brand-row"><span class="brand"><img src="/icons/icon-192.png" alt="" width="32" height="32">LearnHarness</span></header><h1>${heading}</h1><p class="intro">${signedIn ? copy.loggedInNote : copy.loggedOutNote}</p><a class="action" href="${escapeHtml(next)}">${signedIn ? copy.resume : copy.returnLogin}</a>`;
  const script = `(()=>{for(const name of ['localStorage','sessionStorage']){try{const storage=window[name],keys=[];for(let index=0;index<storage.length;index++){const key=storage.key(index);if(key&&/^lh[:.]/.test(key))keys.push(key);}for(const key of keys)storage.removeItem(key);}catch{}}try{if(typeof window.BroadcastChannel==='function'){const channel=new window.BroadcastChannel('lh-account-session');channel.postMessage({type:'session-changed'});channel.close();}}catch{}try{const key='lh:account-session-event';window.localStorage.setItem(key,Date.now().toString(36)+'.'+Math.random().toString(36).slice(2));window.localStorage.removeItem(key);}catch{}window.location.replace(${jsValue(next)});})();`;
  return page({ locale, title: heading + ' — LearnHarness', nonce, body, script });
}
