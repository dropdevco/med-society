import { useTranslation } from 'react-i18next';
import { IconHeart } from '../icons/Icons';
import { useSaved } from '../../hooks/useSaved';

/**
 * The heart on a provider card. It sits beside the card's link, never inside
 * it: a button inside an <a> is invalid and would also open the profile.
 */
export function SaveButton({ id, name }: { id: string; name: string }) {
    const { t } = useTranslation();
    const [saved, toggle] = useSaved(id);
    return (
        <button
            type="button"
            className={`ms-save press${saved ? ' is-saved' : ''}`}
            onClick={toggle}
            // A toggle keeps one name; aria-pressed carries the state.
            aria-pressed={saved}
            aria-label={t('card.save', { name })}
            title={t(saved ? 'card.unsave' : 'card.save', { name })}
        >
            <IconHeart size={18} weight={1.9} filled={saved} />
        </button>
    );
}
