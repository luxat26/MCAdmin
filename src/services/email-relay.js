/**
 * Relay přes Google Apps Script (HTTPS), když hosting blokuje SMTP. Zapíná se env proměnnými
 * EMAIL_RELAY_URL a EMAIL_RELAY_SECRET; skript je v tools/email-relay.gs.
 * @returns {{ url: string, secret: string } | null}
 */
export function getRelayConfig() {
  const url = (process.env.EMAIL_RELAY_URL || '').trim();
  const secret = (process.env.EMAIL_RELAY_SECRET || '').trim();
  return url && secret ? { url, secret } : null;
}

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
 * Rozdělí hlavičku From ve tvaru `"Jméno" <email>` na jméno a adresu.
 * @param {string} from
 */
function parseFromHeader(from) {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from || '');
  return match ? { fromName: match[1], fromEmail: match[2] } : { fromName: '', fromEmail: from || '' };
}

/**
 * Transporter se stejným rozhraním jako nodemailer obal v email.js.
 * @param {{ url: string, secret: string }} relay
 */
export function createRelayTransport(relay) {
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
        ...parseFromHeader(opts.from)
      });
      return {
        messageId: `relay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        accepted: [opts.to],
        rejected: []
      };
    },
    verify: () => callRelay(relay, { action: 'ping' })
  };
}
