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
