import i18n from '../../i18n';
import { CONSENT_PATH, MessagingError, consentChanged, messagingApi } from '../../lib/messaging';
import { NOTICE, updatesSince, type Consent } from '../../lib/messagingNotice';
import { confirmDialog } from '../form/confirm';

/**
 * Before a patient's message goes: make sure they have agreed to the privacy notice for
 * messages, and ask them if not. What a patient writes can be about their health, so
 * the law asks for their express agreement first; the messaging database refuses a
 * patient's message without it, and this is the step where it is given.
 *
 * Resolves true when the message may go (they had agreed, or just did), false when they
 * chose not to. The dialog shows what happens to what they write, links to the full
 * notice, and has a box they must tick themselves: nothing is ticked for them. Someone who
 * agreed to an earlier notice is shown what changed since then instead.
 *
 * `sending`: the button says "Agree and send" (the message follows) or just "Agree".
 */
export async function ensureConsent(opts: { sending?: boolean } = {}): Promise<boolean> {
    let consent: Consent;
    try {
        consent = await messagingApi<Consent>('GET', CONSENT_PATH);
    } catch {
        // Not reachable, or not signed in: the send itself will say what is wrong.
        return true;
    }
    if (consent.state === 'agreed') return true;
    // The words on this page are not the notice in force: agreeing to them would mean nothing.
    if (consent.noticeVersion !== NOTICE.version) {
        await askReload();
        return false;
    }
    const agreed = await consentDialog(opts.sending ?? true, updatesSince(consent.agreedTo));
    if (agreed) consentChanged();
    return agreed;
}

async function askReload(): Promise<void> {
    const ok = await confirmDialog(i18n.t('messaging.consent.ui.changed'), { confirm: i18n.t('messaging.consent.ui.reload') });
    if (ok) window.location.reload();
}

/** `updates`: the changes to show, by the date of each notice; none for someone agreeing for the first time. */
function consentDialog(sending: boolean, updates: string[]): Promise<boolean> {
    const t = (key: string) => i18n.t(`messaging.consent.${key}`);
    const changes = updates.flatMap((date) => i18n.t(`messaging.consent.updates.${date}`, { returnObjects: true }) as string[]);
    const again = changes.length > 0;
    return new Promise((resolve) => {
        const dialog = document.createElement('dialog');
        dialog.className = 'ms-confirm ms-consent';
        const titleId = `ms-consent-${Date.now()}`;
        dialog.setAttribute('aria-labelledby', titleId);

        const title = document.createElement('h2');
        title.id = titleId;
        title.textContent = t(again ? 'ui.updatedTitle' : 'dialog.title');
        const intro = document.createElement('p');
        intro.textContent = t(again ? 'ui.updatedIntro' : 'dialog.intro');
        const points = document.createElement('ul');
        for (const words of again ? changes : ['p1', 'p2', 'p3', 'p4'].map((key) => t(`dialog.${key}`))) {
            const li = document.createElement('li');
            li.textContent = words;
            points.appendChild(li);
        }
        // In a new tab, so the message being written stays where it is.
        const notice = document.createElement('a');
        notice.href = '/messages/privacy';
        notice.target = '_blank';
        notice.rel = 'noopener';
        notice.textContent = t(again ? 'ui.readFull' : 'ui.read');

        const agree = document.createElement('label');
        agree.className = 'ms-consent-agree';
        const box = document.createElement('input');
        box.type = 'checkbox';
        const words = document.createElement('span');
        words.textContent = t('dialog.agree');
        agree.append(box, words);

        const error = document.createElement('p');
        error.className = 'ms-consent-error';
        error.setAttribute('role', 'alert');
        error.hidden = true;

        const row = document.createElement('div');
        const no = document.createElement('button');
        no.type = 'button';
        no.className = 'ms-confirm-no';
        no.textContent = t('ui.notNow');
        no.onclick = () => dialog.close('');
        const yes = document.createElement('button');
        yes.type = 'button';
        yes.className = 'ms-confirm-yes';
        const yesLabel = t(sending ? 'ui.agreeSend' : 'ui.agreeOnly');
        yes.textContent = yesLabel;
        yes.disabled = true;
        box.onchange = () => { yes.disabled = !box.checked; };
        yes.onclick = async () => {
            if (!box.checked) return;
            yes.disabled = true;
            yes.textContent = t('ui.saving');
            error.hidden = true;
            try {
                const language = i18n.language?.startsWith('en') ? 'en' : 'es';
                await messagingApi<Consent>('POST', '/consent', { version: NOTICE.version, language });
                dialog.close('yes');
            } catch (err) {
                // The notice changed while this dialog was open: these are no longer the words in force.
                error.textContent = t(err instanceof MessagingError && err.code === 'notice_outdated' ? 'ui.changed' : 'ui.failed');
                error.hidden = false;
                yes.textContent = yesLabel;
                yes.disabled = !box.checked;
            }
        };
        row.append(no, yes);

        dialog.append(title, intro, points, notice, agree, error, row);
        dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(''); });
        dialog.addEventListener('close', () => { resolve(dialog.returnValue === 'yes'); dialog.remove(); });
        document.body.appendChild(dialog);
        dialog.showModal();
        // Start at the top, on the title: on a phone the dialog is taller than the screen, and
        // focusing a button would open it scrolled past everything there is to read.
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
        dialog.scrollTop = 0;
    });
}
