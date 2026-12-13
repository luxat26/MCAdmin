/**
 * MCAdmin – e-mail relay přes Google Apps Script.
 *
 * Railway (tarif Hobby) blokuje odchozí SMTP, proto aplikace posílá e-maily přes HTTPS
 * sem a skript je odešle z Gmailu účtu, pod kterým je nasazený.
 *
 * Nastavení (jednorázově):
 *  1. script.google.com → Nový projekt → vložit tento soubor místo Code.gs.
 *  2. Nastavení projektu (ozubené kolo) → Vlastnosti skriptu → přidat
 *     RELAY_SECRET = dlouhé náhodné heslo (stejné jako EMAIL_RELAY_SECRET na Railway).
 *  3. Nahoře vybrat funkci `authorize` → Spustit → povolit přístup ke Gmailu.
 *  4. Nasadit → Nové nasazení → Typ: Webová aplikace;
 *     Spustit jako: Já; Kdo má přístup: Kdokoli → Nasadit.
 *  5. URL webové aplikace (končí /exec) dát na Railway do EMAIL_RELAY_URL.
 *
 * Po úpravě skriptu: Nasadit → Spravovat nasazení → upravit → Verze: Nová (URL zůstane).
 *
 * Kanály = nasazení téhož skriptu pod různými Google účty:
 *  - týmová schránka (hromadné rozesílky, testovací e-mail) → EMAIL_RELAY_URL / EMAIL_RELAY_SECRET;
 *  - formuláře (potvrzení registrace, e-maily lektorům) → EMAIL_RELAY_FORMS_URL / EMAIL_RELAY_FORMS_SECRET.
 *    Aplikace u nich posílá replyTo = „E-mail odesílatele“, aby odpovědi šly do týmové schránky.
 *  - lektoři (potvrzení, nový odkaz, upomínka) → EMAIL_RELAY_LECTURERS_URL / EMAIL_RELAY_LECTURERS_SECRET,
 *    nasazené pod Gmailem koordinátorky; bez replyTo, odpovědi jdou jí. Bez nich jdou lektorům přes formuláře.
 */

function doPost(e) {
  try {
    var expected = PropertiesService.getScriptProperties().getProperty('RELAY_SECRET');
    if (!expected) return reply_({ ok: false, error: 'Ve skriptu chybí vlastnost RELAY_SECRET.' });

    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (payload.secret !== expected) return reply_({ ok: false, error: 'Neplatné heslo relay.' });

    if (payload.action === 'ping') {
      return reply_({
        ok: true,
        account: Session.getEffectiveUser().getEmail(),
        remainingQuota: MailApp.getRemainingDailyQuota()
      });
    }

    if (payload.action === 'send') {
      if (!payload.to || !payload.subject) return reply_({ ok: false, error: 'Chybí příjemce nebo předmět.' });
      var options = { name: payload.fromName || 'MC Tým' };
      if (payload.html) options.htmlBody = payload.html;
      var fromEmail = String(payload.fromEmail || '').toLowerCase();
      var account = Session.getEffectiveUser().getEmail().toLowerCase();
      if (fromEmail && fromEmail !== account) {
        var aliases = GmailApp.getAliases().map(function (a) { return a.toLowerCase(); });
        if (aliases.indexOf(fromEmail) !== -1) options.from = fromEmail;
        else options.replyTo = fromEmail;
      }
      if (payload.replyTo) options.replyTo = String(payload.replyTo);
      GmailApp.sendEmail(payload.to, payload.subject, payload.text || '', options);
      return reply_({ ok: true });
    }

    return reply_({ ok: false, error: 'Neznámá akce.' });
  } catch (err) {
    return reply_({ ok: false, error: String(err && err.message || err) });
  }
}

/** Spusť jednou ručně z editoru, aby Google vyžádal oprávnění ke Gmailu. */
function authorize() {
  GmailApp.getAliases();
  Logger.log('Účet: ' + Session.getEffectiveUser().getEmail() + ', zbývá dnes: ' + MailApp.getRemainingDailyQuota());
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
