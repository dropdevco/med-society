import i18n from '../../i18n';

/**
 * Our "are you sure?" in place of window.confirm: a native <dialog> (focus is
 * trapped and Escape cancels) with the site's look. Resolves true only when the
 * confirm button is pressed.
 */
export function confirmDialog(message: string, options: { confirm?: string; cancel?: string; danger?: boolean } = {}): Promise<boolean> {
    return new Promise((resolve) => {
        const dialog = document.createElement('dialog');
        dialog.className = 'ms-confirm';
        dialog.setAttribute('role', 'alertdialog');
        dialog.setAttribute('aria-label', message);

        const text = document.createElement('p');
        text.textContent = message;
        const row = document.createElement('div');

        const button = (label: string, className: string, result: boolean) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = label;
            b.className = className;
            b.onclick = () => dialog.close(result ? 'yes' : '');
            row.appendChild(b);
            return b;
        };
        const no = button(options.cancel ?? i18n.t('form.cancel'), 'ms-confirm-no', false);
        button(options.confirm ?? i18n.t('form.confirm'), `ms-confirm-yes${options.danger ? ' is-danger' : ''}`, true);

        dialog.append(text, row);
        // A click on the backdrop lands on the dialog element itself.
        dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(''); });
        dialog.addEventListener('close', () => { resolve(dialog.returnValue === 'yes'); dialog.remove(); });
        document.body.appendChild(dialog);
        dialog.showModal();
        no.focus();
    });
}

/**
 * The same dialog with a text box under the question, for an optional note. Resolves
 * the text (trimmed, possibly empty) when confirmed, or null when cancelled.
 */
export function promptDialog(message: string, options: { label: string; placeholder?: string; maxLength?: number; confirm?: string; cancel?: string }): Promise<string | null> {
    return new Promise((resolve) => {
        const dialog = document.createElement('dialog');
        dialog.className = 'ms-confirm ms-prompt';
        dialog.setAttribute('aria-label', message);

        const text = document.createElement('p');
        text.textContent = message;
        const id = `ms-prompt-${Date.now()}`;
        const label = document.createElement('label');
        label.htmlFor = id;
        label.textContent = options.label;
        const box = document.createElement('textarea');
        box.id = id;
        box.rows = 3;
        box.maxLength = options.maxLength ?? 1000;
        if (options.placeholder) box.placeholder = options.placeholder;
        const row = document.createElement('div');

        const button = (caption: string, className: string, result: boolean) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = caption;
            b.className = className;
            b.onclick = () => dialog.close(result ? 'yes' : '');
            row.appendChild(b);
            return b;
        };
        button(options.cancel ?? i18n.t('form.cancel'), 'ms-confirm-no', false);
        button(options.confirm ?? i18n.t('form.confirm'), 'ms-confirm-yes', true);

        dialog.append(text, label, box, row);
        dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(''); });
        dialog.addEventListener('close', () => { resolve(dialog.returnValue === 'yes' ? box.value.trim() : null); dialog.remove(); });
        document.body.appendChild(dialog);
        dialog.showModal();
        box.focus();
    });
}
