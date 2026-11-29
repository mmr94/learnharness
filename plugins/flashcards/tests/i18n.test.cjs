const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { fixture, createDocument, flush, deferred } = require('./ui-fixture.cjs');
const source = buildSync({ entryPoints: [path.join(__dirname, '../src/main.js')], bundle: true, platform: 'browser', format: 'esm', write: false }).outputFiles[0].text;
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
async function setup(language = 'en') {
  const document = createDocument(); document.documentElement.lang = language;
  const h = fixture(document); h.document = document; const { activate } = await import(moduleUrl);
  activate(h.ctx); h.mount(); await flush(); return h;
}
function changeLanguage(document, language) {
  document.documentElement.lang = language;
  document.defaultView.dispatchEvent(new document.defaultView.Event('lh:locale-changed'));
}
function button(root, label) {
  const node = [...root.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') || item.textContent) === label);
  assert.ok(node, `Missing button ${label}`); return node;
}
function dialog(h) { return h.handles.findLast(handle => handle.kind === 'dialog' && !handle.disposed).container; }
function expandDeck(h, id = 'd1') {
  const tree = h.handles.find(handle => handle.kind === 'tree' && !handle.disposed);
  tree.props.rows.find(row => row.key === `deck:${id}`).disclosure?.onChange(true);
}

test('French library, settings and live language switches preserve learner names and unsent input', async () => {
  const h = await setup('fr');
  try {
    assert.ok(h.app.textContent.includes('Répétition espacée'));
    assert.equal(h.app.querySelector('input[type=search]').getAttribute('placeholder'), 'Rechercher des paquets, notions et questions');
    assert.ok(button(h.app, 'Créer un paquet'));
    const search = h.app.querySelector('input[type=search]'); search.value = 'unsent search';
    changeLanguage(h.document, 'en');
    assert.equal(search.value, 'unsent search');
    assert.ok(button(h.app, 'Create deck'));
    assert.ok(h.app.textContent.includes('Spaced repetition'));
    changeLanguage(h.document, 'fr');
    assert.ok(button(h.app, 'Créer un paquet'));
    const tree = h.handles.find(handle => handle.kind === 'tree' && !handle.disposed);
    assert.equal(tree.props.header, 'Nom');
    assert.ok(h.app.textContent.includes('Notes'), 'learner-authored deck name is preserved');
    assert.equal(h.calls.filter(([operation]) => operation === 'start-generation').length, 0, 'changing language never starts paid model work');
    h.mountSettings(); await flush();
    const rowHandle = h.handles.find(handle => handle.kind === 'rows' && handle.props.rows.some(row => row.key === 'retention'));
    assert.equal(rowHandle.props.rows.find(row => row.key === 'retention').label, 'Rétention souhaitée (%)');
    changeLanguage(h.document, 'en');
    assert.equal(rowHandle.props.rows.find(row => row.key === 'retention').label, 'Desired retention (%)');
  } finally { h.dispose(); }
});

test('create-card fields translate in place while draft content and pending-save disabling survive language changes', async () => {
  const h = await setup();
  try {
    const deck = [...h.app.querySelectorAll('[data-fixture-row]')].find(row => row.dataset.fixtureRow === 'deck:d2');
    button(deck, 'Create card').click();
    const root = dialog(h), fields = [...root.querySelectorAll('.fc-field input, .fc-field textarea')];
    assert.equal(fields.length, 3);
    const originals = ['Review', 'Save', 'New'];
    fields.forEach((field, index) => { field.value = originals[index]; field.dispatchEvent(new h.document.defaultView.Event('input')); });
    changeLanguage(h.document, 'fr');
    assert.deepEqual([...root.querySelectorAll('.fc-label')].map(node => node.textContent), ['Nom', 'Question (Markdown)', 'Réponse (Markdown)']);
    assert.deepEqual(fields.map(field => field.value), originals, 'strings matching UI messages remain literal learner content');
    assert.ok(!root.textContent.includes('[object Object]'));
    const save = deferred(); h.overrides['create-card'] = () => save.promise;
    const confirm = button(root, 'Enregistrer'); confirm.click(); await flush();
    assert.equal(confirm.disabled, true);
    changeLanguage(h.document, 'en');
    assert.equal(button(root, 'Save').disabled, true, 'locale refresh cannot re-enable admitted save');
    assert.deepEqual(fields.map(field => field.value), originals);
    assert.equal(h.calls.filter(([operation]) => operation === 'create-card').length, 1);
    h.dispose(); save.resolve({ state: h.state, propositionId: 'never-presented', cueId: 'unused' }); await flush();
  } finally { h.dispose(); }
});

test('review labels change without revealing or replacing learner material and without rating calls', async () => {
  const h = await setup();
  try {
    button(h.app, 'Review all').click(); await flush();
    const surface = h.handles.findLast(handle => handle.kind === 'surface' && !handle.disposed).container;
    const question = surface.querySelector('.fc-markdown');
    assert.ok(question.textContent.includes('Question **one**?'));
    assert.ok(!surface.textContent.includes('SECRET ANSWER'));
    changeLanguage(h.document, 'fr');
    assert.ok(button(surface, 'Afficher la réponse'));
    assert.equal(surface.querySelector('.fc-markdown'), question, 'live review is not remounted');
    assert.equal(surface.querySelector('.fc-review-stage').getAttribute('aria-label'), 'Révision des fiches');
    assert.ok(!surface.textContent.includes('SECRET ANSWER'));
    assert.equal(h.calls.filter(([operation]) => operation === 'rate-review').length, 0);
    button(surface, 'Afficher la réponse').click(); await flush();
    assert.ok(surface.textContent.includes('SECRET ANSWER'));
    assert.ok([...surface.querySelectorAll('button')].some(node => node.textContent.startsWith('À revoir ·')));
    changeLanguage(h.document, 'en');
    assert.ok([...surface.querySelectorAll('button')].some(node => node.textContent.startsWith('Again ·')));
    assert.ok(surface.textContent.includes('SECRET ANSWER'));
  } finally { h.dispose(); }
});

test('only explicitly marked UI messages translate; later direct clears do not restore stale errors', async () => {
  const document = createDocument();
  const { msg, resolve, bindText } = await import('../src/i18n.js');
  const authored = document.createElement('span'), learner = document.createElement('span'); document.body.append(authored, learner);
  bindText(authored, msg(msg('Save'))); bindText(learner, 'Save');
  changeLanguage(document, 'fr');
  assert.equal(authored.textContent, 'Enregistrer'); assert.equal(learner.textContent, 'Save');
  assert.equal(resolve(msg('The library changed. Reload and confirm the deletion again.')), 'La bibliothèque a changé. Rechargez-la et confirmez à nouveau la suppression.');
  authored.textContent = '';
  changeLanguage(document, 'en');
  assert.equal(authored.textContent, '', 'a resolved/error-cleared label does not reappear on locale switch');
});

 test('static message subscriptions are released with plugin activation even when nodes remain referenced', async () => {
  const document = createDocument();
  const { msg, bindText, setLocaleLifetime } = await import('../src/i18n.js');
  const scope = new AbortController(); setLocaleLifetime(scope.signal);
  const label = document.createElement('span'); document.body.append(label); bindText(label, msg('Save'));
  changeLanguage(document, 'fr'); assert.equal(label.textContent, 'Enregistrer');
  scope.abort(); changeLanguage(document, 'en');
  assert.equal(label.textContent, 'Enregistrer', 'disabled activation has no live locale subscription');
});

test('file-generation summary preserves a filename equal to an interface message', async () => {
  const h = await setup('fr');
  try {
    const { File } = require('node:buffer');
    const input = h.app.querySelector('input[type=file]');
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['text'], 'Review', { type: 'text/plain' })] });
    input.dispatchEvent(new h.document.defaultView.Event('change')); await flush(); await flush();
    const root = dialog(h);
    assert.ok(root.querySelector('.fc-file-name').textContent.startsWith('Review ('), 'user filename stays literal in French');
    changeLanguage(h.document, 'en');
    assert.ok(root.querySelector('.fc-file-name').textContent.startsWith('Review ('), 'the same filename survives a locale switch');
  } finally { h.dispose(); }
});
