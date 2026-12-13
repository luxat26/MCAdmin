/**
 * Relay přes Google Apps Script (HTTPS), když hosting blokuje SMTP; skript je v tools/email-relay.gs.
 * Který relay schránka použije, určuje `resolveRelay()` v `src/domain/mail-channels.js`.
 */

/**
 * Zavolá relay a vrátí jeho JSON odpověď; chybu relay vyhodí jako výjimku.
 * @param {{ url: string, secret: string }} relay
 * @param {object} payload
 */
export async function callRelay(relay, payload) {
  let res;
  try {
    res = await fetch(relay.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: relay.secret, ...payload }),
      redirect: 'follow',
      signal: AbortSignal.timeout(30000)
    });
  } catch (err) {
    throw new Error(`E-mail relay je nedostupný (${err.name === 'TimeoutError' ? 'vypršel časový limit' : 'chyba sítě'}).`);
  }
  const raw = await res.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`E-mail relay nevrátil JSON (HTTP ${res.status}). Zkontrolujte URL a nasazení webové aplikace s přístupem „Kdokoli“.`);
  }
  if (!data || data.ok !== true) {
    throw new Error(`E-mail relay: ${data?.error || 'neznámá chyba'}`);
  }
  return data;
}

/**
 * Ověří relay (nic neodesílá) a vrátí jeho účet a zbývající denní kvótu.
 * @param {{ url: string, secret: string }} relay
 */
export async function pingRelay(relay) {
  const data = await callRelay(relay, { action: 'ping' });
  return { user: data.account || '', remainingQuota: data.remainingQuota };
}

/**
 * Transporter se stejným rozhraním jako nodemailer obal v email.js. Posílá z účtu, pod kterým
 * relay běží (bez cizí adresy odesílatele); odpovědi jdou na `relay.replyTo`, jinak na tento účet.
 * @param {{ url: string, secret: string, replyTo?: string }} relay
 * @param {string} [fromName]
 */
export function createRelayTransport(relay, fromName = '') {
  return {
    isSimulation: false,
    isRelay: true,
    sendMail: async (opts) => {
      await callRelay(relay, {
        action: 'send',
        to: opts.to,
        subject: opts.subject,
        html: opts.html,
        text: opts.text,
        fromName,
        fromEmail: '',
        ...(relay.replyTo ? { replyTo: relay.replyTo } : {})
      });
      return {
        messageId: `relay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        accepted: [opts.to],
        rejected: []
      };
    },
    verify: () => pingRelay(relay)
  };
}
