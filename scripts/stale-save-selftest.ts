/**
 * Two people editing one profile: a save from an out-of-date copy is refused, not
 * allowed to undo the other person's work (src/utils/staleSave.ts and its callers).
 *
 *   npx tsx scripts/stale-save-selftest.ts
 *
 * No network and no database: a tiny stand-in for the `providers` row applies the
 * same compare-and-set the form sends (`.eq('updated_at', version)`).
 */
import { readFileSync } from 'node:fs';
import { changedKeys, classifyMiss, mergeOnReload, onNewerCopy, orderChanges, type Same } from '../src/utils/staleSave';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};

interface Draft { name: string; description: string; languages: string[]; socials: Record<string, string>; hours: string }
const SAME: Same<Draft> = { languages: (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort()) };
const base: Draft = { name: 'Clínica Sol', description: 'Old text', languages: ['es'], socials: { instagram: '', facebook: '' }, hours: 'mon 9-5' };

// ── 1. The rules ────────────────────────────────────────────────────────────
console.log('\nrules');
check('changedKeys: nothing changed', changedKeys(base, { ...base }, SAME).length === 0);
check('changedKeys: languages in another order are the same', changedKeys(base, { ...base, languages: ['es'] }, SAME).length === 0
    && changedKeys({ ...base, languages: ['en', 'es'] }, { ...base, languages: ['es', 'en'] }, SAME).length === 0);
check('changedKeys: names the field', changedKeys(base, { ...base, description: 'New' }, SAME).join() === 'description');

check('classifyMiss: the row is gone for this user → not_yours', classifyMiss(null, base, SAME) === 'not_yours');
check('classifyMiss: saved meanwhile, nothing this form edits → adopt', classifyMiss({ ...base }, base, SAME) === 'adopt');
check('classifyMiss: someone changed a field here → conflict', classifyMiss({ ...base, hours: 'mon 8-4' }, base, SAME) === 'conflict');

check('onNewerCopy: not editing → show the new copy', onNewerCopy(false, { ...base, name: 'X' }, base, SAME) === 'reset');
check('onNewerCopy: editing, nothing here changed (a new picture) → adopt the version', onNewerCopy(true, { ...base }, base, SAME) === 'adopt');
check('onNewerCopy: editing, a field here changed → keep (the save will offer the choice)', onNewerCopy(true, { ...base, name: 'X' }, base, SAME) === 'keep');

{
    const mine: Draft = { ...base, description: 'Mine', socials: { instagram: 'https://instagram.com/sol', facebook: '' } };
    const theirs: Draft = { ...base, hours: 'mon 8-4', socials: { instagram: '', facebook: 'https://facebook.com/sol' } };
    const m = mergeOnReload(mine, base, theirs, SAME, ['socials']);
    check('merge: my description is kept', m.draft.description === 'Mine', m.draft);
    check('merge: their hours are taken', m.draft.hours === 'mon 8-4', m.draft);
    check('merge: social links merge one network at a time (both kept)', m.draft.socials.instagram === 'https://instagram.com/sol' && m.draft.socials.facebook === 'https://facebook.com/sol', m.draft.socials);
    check('merge: different fields → no clashes', m.clashes.length === 0, m.clashes);

    const both = mergeOnReload({ ...base, description: 'Mine' }, base, { ...base, description: 'Theirs' }, SAME);
    check('merge: both changed one field → mine kept, named as a clash', both.draft.description === 'Mine' && both.clashes.join() === 'description', both);
    const sameEdit = mergeOnReload({ ...base, description: 'Same' }, base, { ...base, description: 'Same' }, SAME);
    check('merge: both typed the same thing → not a clash', sameEdit.clashes.length === 0);
    const socialClash = mergeOnReload({ ...base, socials: { instagram: 'a', facebook: '' } }, base, { ...base, socials: { instagram: 'b', facebook: '' } }, SAME, ['socials']);
    check('merge: both changed the same network → "socials" is a clash', socialClash.clashes.join() === 'socials' && socialClash.draft.socials.instagram === 'a', socialClash);
    check('merge: does not change its inputs', mine.description === 'Mine' && theirs.description === 'Old text' && base.hours === 'mon 9-5');
}

check('orderChanges: only rows that moved, with where they were', JSON.stringify(orderChanges(
    [{ id: 'a', sort: 0 }, { id: 'b', sort: 1 }, { id: 'c', sort: 2 }],
    [{ id: 'b', sort: 1 }, { id: 'a', sort: 0 }, { id: 'c', sort: 2 }],
)) === JSON.stringify([{ id: 'b', from: 1, to: 0 }, { id: 'a', from: 0, to: 1 }]));

// ── 2. Two people, one row: the stand-in database ───────────────────────────
console.log('\ntwo people');
{
    // The row, and the compare-and-set the form sends: update only where updated_at = version.
    const row: Draft & { updated_at: string } = { ...base, socials: { ...base.socials }, updated_at: '2026-12-23T10:00:00.000Z' };
    let tick = 0;
    const save = (patch: Partial<Draft>, version: string): { changed: number; version: string } => {
        if (row.updated_at !== version) return { changed: 0, version: row.updated_at };
        Object.assign(row, patch, { updated_at: `2026-12-23T10:0${++tick}:00.000Z` });
        return { changed: 1, version: row.updated_at };
    };
    const read = (): Draft => ({ name: row.name, description: row.description, languages: [...row.languages], socials: { ...row.socials }, hours: row.hours });

    // The doctor and the receptionist open the form at the same version.
    const doctorBase = read(), doctorVersion = row.updated_at;
    const deskBase = read(), deskVersion = row.updated_at;

    const doctor = save({ description: 'Written by the doctor' }, doctorVersion);
    check('first save goes through', doctor.changed === 1 && row.description === 'Written by the doctor');

    const desk = save({ ...deskBase, hours: 'mon 8-4' }, deskVersion);
    check('second save from the old copy changes nothing (before: it undid the first)', desk.changed === 0 && row.description === 'Written by the doctor', row);

    const deskMine: Draft = { ...deskBase, hours: 'mon 8-4' };
    const miss = classifyMiss(read(), deskBase, SAME);
    check('…and is a conflict, not "no longer yours"', miss === 'conflict', miss);
    const merged = mergeOnReload(deskMine, deskBase, read(), SAME, ['socials']);
    check('"keep my changes": the desk keeps its hours and gets the doctor’s text', merged.draft.hours === 'mon 8-4' && merged.draft.description === 'Written by the doctor' && merged.clashes.length === 0, merged);
    const again = save(merged.draft, desk.version);
    check('saving again on the new version keeps both people’s work', again.changed === 1 && row.hours === 'mon 8-4' && row.description === 'Written by the doctor', row);

    // A new profile picture (not a field of this form) moves the version: adopt it, no conflict.
    const beforePicture = read(), versionBeforePicture = row.updated_at;
    row.updated_at = '2026-12-23T11:00:00.000Z'; // the avatar uploader writes imageUrl + updated_at
    const stale = save({ ...beforePicture, name: 'Clínica Sol Centro' }, versionBeforePicture);
    check('after a picture change the old version is refused…', stale.changed === 0);
    check('…but nothing this form edits changed, so it is adopted, not a conflict', classifyMiss(read(), beforePicture, SAME) === 'adopt');
    check('…and the retry goes through', save({ name: 'Clínica Sol Centro' }, stale.version).changed === 1 && row.name === 'Clínica Sol Centro');
    void doctorBase;
}

// ── 3. The callers do it ────────────────────────────────────────────────────
console.log('\nwiring');
{
    const form = readFileSync('src/components/account/ClinicProfileForm.tsx', 'utf8');
    check('profile form: the main save is a compare-and-set on updated_at', /update\(patch\)\.eq\('id', clinic\.id\)/.test(form) && /q\.eq\('updated_at', version\)/.test(form));
    check('profile form: the social links save on the version just written', /\.eq\('updated_at', version\)\s*\n\s*\.select\('updated_at'\)/.test(form));
    check('profile form: a save that changed nothing reads the listing again (my_providers)', /fetchMyProviderRows\(\[clinic\.id\]\)/.test(form) && /classifyMiss\(/.test(form));
    check('profile form: the choice offers "keep my changes" and "drop", with confirmDialog', /keepMine/.test(form) && /confirmDialog\(t\('account\.stale\.dropConfirm'\)/.test(form));
    check('profile form: services, hours, insurers and description go through the same save', ['patch.insurances', 'patch.hours', 'servicesPatch(', 'description:'].every((s) => form.includes(s)));
    const photos = readFileSync('src/components/account/ClinicPhotoManager.tsx', 'utf8');
    check('photos: each row moves only from where this copy showed it', /\.eq\('sort', c\.from\)/.test(photos) && /orderChanges\(/.test(photos));
    for (const f of ['src/components/account/ClinicProfileForm.tsx', 'src/components/account/ClinicPhotoManager.tsx', 'src/utils/staleSave.ts']) {
        check(`${f}: no window.confirm`, !/window\.confirm|\bconfirm\(/.test(readFileSync(f, 'utf8').replace(/confirmDialog\(/g, '')));
    }
    // Every other dashboard write to the listing moves updated_at, so the version means something.
    const avatar = readFileSync('src/components/account/ClinicAvatarUploader.tsx', 'utf8');
    check('profile picture writes updated_at', (avatar.match(/updated_at: new Date\(\)\.toISOString\(\)/g) ?? []).length >= 2);
    const kind = readFileSync('supabase/migrations/0078_clinic_link_owner_only.sql', 'utf8');
    check('listing kind (set_listing_kind, 0078) writes updated_at', /set kind = p_kind, updated_at = now\(\)/.test(kind));
    const corr = readFileSync('supabase/migrations/0098_listing_corrections.sql', 'utf8');
    check('Admin corrections (0098) write updated_at', /updated_at\s*=\s*now\(\)/.test(corr));

    const en = JSON.parse(readFileSync('src/i18n/locales/en.json', 'utf8')).account.stale as Record<string, string>;
    const es = JSON.parse(readFileSync('src/i18n/locales/es.json', 'utf8')).account.stale as Record<string, string>;
    check('the message exists in English and Spanish, same keys', !!en && !!es && Object.keys(en).sort().join() === Object.keys(es).sort().join(), { en: Object.keys(en ?? {}), es: Object.keys(es ?? {}) });
    const used = [...form.matchAll(/account\.stale\.(\w+)/g), ...photos.matchAll(/account\.stale\.(\w+)/g)].map((m) => m[1]);
    check('every key the code uses is there', used.every((k) => en[k] && es[k]), used.filter((k) => !en[k] || !es[k]));
    check('it says the typed changes are still there (EN/ES)', /still in the boxes/.test(en.body) && /siguen en los campos/.test(es.body));
    check('the time placeholder is in both', /\{\{time\}\}/.test(en.bodyAt) && /\{\{time\}\}/.test(es.bodyAt));
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall stale-save checks passing');
process.exit(failures ? 1 : 0);
