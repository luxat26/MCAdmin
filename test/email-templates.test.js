import test from 'node:test';
import assert from 'node:assert/strict';
import { compileEmail, sendBulkEmails } from '../src/email.js';
import { interpolateTemplate } from '../src/domain/template-vars.js';
import { compileLiveMessage } from '../src/services/live-mail.service.js';
import { getEmailCampaignDetail, deleteEmailCampaign } from '../src/db/repos/email-history.repo.js';
import { getEmailConfig, saveEmailConfig, insertRegistration, deleteRegistration } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const EVIL = '<img src=x onerror=alert(1)> {{qr_code}}';
const EVIL_HTML = '&lt;img src=x onerror=alert(1)&gt; {{qr_code}}';
const QR_TEXT = '[Platební QR kód]';
const CONFIG = { bankAccount: '123456789/0100', ticketPricing: { Standard: 800 }, defaultAmount: 800, senderEmail: 'org@test.local' };
const REG = { id: 990365, seq_id: 365, form_id: 1, first_name: 'Jan', last_name: 'Test', email: 'jan365@test.local' };

const compile = (body, reg = {}, subject = 'S') => compileEmail({
  template: { subject, body }, registration: { ...REG, ...reg }, config: CONFIG,
});
const imgTags = (html) => html.match(/<img[^>]*>/gi) || [];

test('interpolateTemplate(): jeden průchod, hodnoty se znovu nerozvíjejí (#365)', async (t) => {
  await t.test('hodnota s jinou proměnnou zůstane doslova bez ohledu na pořadí klíčů', () => {
    const reg = { a: '{{b}} {{ B }}', b: '{{a}}' };
    assert.equal(interpolateTemplate('{{a}}|{{b}}', reg), '{{b}} {{ B }}|{{a}}');
    assert.equal(interpolateTemplate('{{a}}', { a: '{{x}}' }, { extraVars: { x: 'TAJNÉ' } }), '{{x}}');
  });

  await t.test('hodnoty složené ze dvou částí nevytvoří novou proměnnou', () => {
    assert.equal(interpolateTemplate('{{a}}{{b}}', { a: '{{amo', b: 'unt}}' }, { extraVars: { amount: '800' } }), '{{amount}}');
  });

  await t.test('velikost písmen, mezery, neznámé a zděděné názvy, speciální vzory nahrazení', () => {
    const reg = { first_name: 'Jan', Custom_Key: 'K', note: '$& $1 $$ $`' };
    assert.equal(interpolateTemplate('{{ FIRST_name }} {{custom_key}} {{\nnote }}', reg), 'Jan K $& $1 $$ $`');
    const unknown = '{{neznama}} {{constructor}} {{__proto__}} {{toString}} {{}} {{ }} { {first_name} }';
    assert.equal(interpolateTemplate(unknown, reg), unknown);
    assert.equal(interpolateTemplate('{{{first_name}}}', reg), '{Jan}');
  });

  await t.test('null, číslo, nula a seznam', () => {
    const reg = { n: null, u: undefined, z: 0, c: 5, l: ['a', 'b'] };
    assert.equal(interpolateTemplate('[{{n}}][{{u}}][{{z}}][{{c}}][{{l}}]', reg), '[][][0][5][a,b]');
    assert.equal(interpolateTemplate(null, reg), '');
  });

  await t.test('Live Mail nerozvine proměnnou zadanou účastníkem', () => {
    const out = compileLiveMessage({ template: { subject: '{{first_name}}', body: '{{first_name}}' }, registration: { ...REG, first_name: '{{event_name}}' } });
    assert.equal(out.subject, '{{event_name}}');
    assert.equal(out.body, '{{event_name}}');
  });
});

test('compileEmail(): text účastníka se nestane HTML ani proměnnou (#365)', async (t) => {
  await t.test('značky v hodnotě jsou v HTML escapované, v textové verzi doslova', async () => {
    const out = await compile('Vzkaz: {{feedback_note}}', { feedback_note: EVIL });
    assert.ok(out.html.includes(`Vzkaz: ${EVIL_HTML}`));
    assert.deepEqual(imgTags(out.html), []);
    assert.equal(out.text, `Vzkaz: ${EVIL}`);
  });

  await t.test('vlastní otázka, seznam a rozdělený tag', async () => {
    const out = await compile('{{custom_q}} {{list}} {{a}}{{b}} <im{{c}}', {
      custom_q: '</div><script>x</script>', list: ['<img src=x>', '<b>'], a: '<img ', b: 'src=x>', c: 'g src=x>',
    });
    assert.deepEqual(imgTags(out.html), []);
    assert.ok(!/<script|<b>/.test(out.html));
  });

  await t.test('QR kód: jeden i dva výskyty, text podobný zástupnému řetězci', async () => {
    const one = await compile('{{qr_code}}');
    assert.equal(imgTags(one.html).length, 1);
    assert.ok(imgTags(one.html)[0].startsWith(`<img src="${one.qrDataUrl}"`));
    assert.equal(one.text, QR_TEXT);

    const two = await compile('{{qr_code}} {{ QR_Code }} {{note}} [[__QR_1__]]', { note: `${QR_TEXT} [[__QR_1__]] {{qr_code}}` });
    assert.equal(imgTags(two.html).length, 2);
    assert.equal(two.text, `${QR_TEXT} ${QR_TEXT} ${QR_TEXT} [[__QR_1__]] {{qr_code}} [[__QR_1__]]`);
  });

  await t.test('bez částky k úhradě QR chybí v HTML i textu', async () => {
    const out = await compile('A{{qr_code}}B {{note}}', { total_price: '0', note: EVIL });
    assert.deepEqual(imgTags(out.html), []);
    assert.ok(out.html.includes(`AB ${EVIL_HTML}`));
    assert.equal(out.text, `AB ${EVIL}`);
  });

  await t.test('obrázek organizátora v šabloně zůstává, ostatní značky jsou text jako dosud', async () => {
    const logo = '<img src="https://example.test/logo.png" alt="Logo" width=100>';
    const out = await compile(`${logo} <b>x</b> <br> {{qr_code}}`);
    assert.ok(out.html.includes(`${logo} &lt;b&gt;x&lt;/b&gt; &lt;br&gt; <img src="data:`));
    assert.equal(out.text, `${QR_TEXT} <b>x</b> <br> ${QR_TEXT}`);
  });

  await t.test('hodnota uvnitř obrázku šablony nepřidá atribut ani neuzavře tag', async () => {
    const note = '"\' onerror=alert(1) src=//evil.test/ >';
    const out = await compile('<img alt="{{note}}" title={{note}} {{note}} src="https://example.test/{{seq_id}}.png">', { note });
    const [tag] = imgTags(out.html);
    assert.equal(imgTags(out.html).length, 1);
    assert.ok(tag.endsWith('src="https://example.test/365.png">'));
    const enc = '&quot;&#39;&#32;onerror&#61;alert(1)&#32;src&#61;//evil.test/&#32;&gt;';
    assert.ok(tag.startsWith(`<img alt="${enc}" title=${enc} ${enc} src=`), tag);
  });

  await t.test('obrázek šablony s obsluhou události se vypíše jako text', async () => {
    for (const tag of ['<img src=x onerror=alert(1)>', '<img/src=x/ONERROR\n=alert(1)>', '<img src="x"onload="a">', '<img src=x on{{note}}=alert(1)>']) {
      const out = await compile(tag, { note: 'error' });
      assert.deepEqual(imgTags(out.html), [], tag);
      assert.ok(out.html.includes('&lt;img'));
    }
  });

  await t.test('předmět: jeden řádek, bez rozvinutí proměnných, v HTML escapovaný', async () => {
    const out = await compile('x', { note: `A\r\nBcc: x@test.local\n${EVIL}` }, 'Pro {{note}} {{qr_code}}');
    assert.equal(out.subject, `Pro A Bcc: x@test.local ${EVIL} ${QR_TEXT}`);
    assert.ok(out.html.includes(`<title>Pro A Bcc: x@test.local ${EVIL_HTML} ${QR_TEXT}</title>`));
  });
});

test('Náhled a historie e-mailu s textem účastníka (#365)', async () => {
  const prevConfig = getEmailConfig();
  let regId = null;
  let campaignId = null;
  try {
    saveEmailConfig({ simulationMode: true });
    regId = insertRegistration({ form_id: 1, first_name: 'Jan', last_name: 'Test', email: 'nahled365@test.local', feedback_note: EVIL });
    const login = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'superadmin@test.local' }),
    });
    const res = await fetch(`${BASE}/api/admin/email/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: login.headers.get('set-cookie') },
      body: JSON.stringify({ registrationId: regId, customSubject: 'N', customBody: 'Vzkaz: {{feedback_note}}' }),
    });
    assert.equal(res.status, 200);
    const { preview } = await res.json();
    assert.ok(preview.html.includes(`Vzkaz: ${EVIL_HTML}`));
    assert.deepEqual(imgTags(preview.html), []);

    const sent = await sendBulkEmails({
      recipients: [{ ...REG, id: regId, feedback_note: EVIL }], customSubject: 'N', customBody: '{{feedback_note}}', actor: 'test-365',
    });
    campaignId = sent.campaignId;
    assert.equal(sent.simulated, true);
    assert.ok(JSON.stringify(getEmailCampaignDetail(campaignId)).includes(EVIL));
  } finally {
    if (campaignId) deleteEmailCampaign(campaignId, 'test-365');
    if (regId) deleteRegistration(regId);
    saveEmailConfig(prevConfig);
  }
});
