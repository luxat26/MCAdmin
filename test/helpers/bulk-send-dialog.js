import { answerBulkSend } from '../../public/js/admin/windows/bulk-send-confirm.js';

/**
 * Answers the bulk-send confirmation in tests with a stubbed document. Every opening is recorded in `dialogs`.
 * @param {(id: string) => { style: object, textContent: string }} el element of the stubbed document
 * @param {() => boolean|null|Promise<boolean|null>} [answer] true = „Odeslat“, false = „Zrušit“, null = leave it open
 */
export function autoAnswerBulkSend(el, answer = () => true) {
  const dialogs = [];
  let display = 'none';
  Object.defineProperty(el('bulkSendConfirmBackdrop').style, 'display', {
    get: () => display,
    set(value) {
      display = value;
      if (value !== 'flex') return;
      const text = (key) => String(el(`bulkSendConfirm${key}`).textContent);
      dialogs.push({
        title: text('Title'), count: Number(text('Count')), template: text('Template'), subject: text('Subject'),
        badge: el('bulkSendConfirmSimulation').style.display === 'none' ? '' : text('Simulation'),
      });
      queueMicrotask(async () => {
        const reply = await answer();
        if (reply !== null) answerBulkSend(reply);
      });
    },
  });
  return dialogs;
}
