/**
 * Checks for src/lib/claimImage.ts: which claim uploads are turned into a JPEG
 * before upload (iPhone HEIC photos, and photos over 4 MB), at what size, and
 * under what name. The decoding itself needs a browser; this checks the rules.
 *
 *   npx tsx scripts/claim-image-selftest.ts
 */
import { readFileSync } from 'node:fs';
import { MAX_SIDE, SHRINK_OVER_BYTES, fitWithin, isHeic, jpegName, preparation } from '../src/lib/claimImage';

let failures = 0;
const check = (label: string, ok: boolean, detail?: unknown) => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
};
const MB = 1024 * 1024;
// src/lib/claims.ts loads the Supabase client, which needs Vite; read its two constants as text instead.
const claimsSrc = readFileSync(new URL('../src/lib/claims.ts', import.meta.url), 'utf8');
const DOC_ACCEPT = /export const DOC_ACCEPT = '([^']*)'/.exec(claimsSrc)?.[1] ?? '';
const MAX_DOC_BYTES = /export const MAX_DOC_BYTES = ([^;]+);/.exec(claimsSrc)?.[1]?.replace(/\s/g, '') ?? '';

check('an iPhone photo (image/heic) is converted', preparation({ name: 'IMG_0042.HEIC', type: 'image/heic', size: 2 * MB }) === 'heic');
check('a HEIF photo is converted', preparation({ name: 'x.heif', type: 'image/heif', size: MB }) === 'heic');
check('a .heic file with no type (Windows) is converted', preparation({ name: 'IMG_1.heic', type: '', size: MB }) === 'heic');
check('a small JPEG goes up untouched', preparation({ name: 'ine.jpg', type: 'image/jpeg', size: 2 * MB }) === 'none');
check('a JPEG over 4 MB is made smaller', preparation({ name: 'ine.jpg', type: 'image/jpeg', size: 7 * MB }) === 'shrink');
check('a PNG over 4 MB is made smaller', preparation({ name: 'scan.png', type: 'image/png', size: 5 * MB }) === 'shrink');
check('a PDF is never touched, whatever its size', preparation({ name: 'cedula.pdf', type: 'application/pdf', size: 9 * MB }) === 'none');
check('isHeic reads the type case-insensitively', isHeic({ name: 'a', type: 'IMAGE/HEIC' }));
check('the shrink threshold stays under the AI reader\'s 5 MB image limit', SHRINK_OVER_BYTES < 5 * MB);

const big = fitWithin(4032, 3024);
check('a 12 MP photo is drawn at most 2400 px on its long side', big.width === MAX_SIDE && big.height === 1800, big);
const tall = fitWithin(3024, 4032);
check('a portrait photo keeps its shape', tall.height === MAX_SIDE && tall.width === 1800, tall);
check('a small photo is never enlarged', JSON.stringify(fitWithin(800, 600)) === JSON.stringify({ width: 800, height: 600 }));

check('IMG_0042.HEIC becomes IMG_0042.jpg', jpegName('IMG_0042.HEIC') === 'IMG_0042.jpg');
check('a name without an extension gets .jpg', jpegName('foto') === 'foto.jpg');
check('a name that is only an extension becomes photo.jpg', jpegName('.heic') === 'photo.jpg');

// The picker: iPhones hand over a JPEG when the page does not ask for HEIC.
check('the file picker does not ask for HEIC', !/heic|heif/i.test(DOC_ACCEPT), DOC_ACCEPT);
check('DOC_ACCEPT was found', DOC_ACCEPT.length > 0);
check('the picker still takes JPEG, PNG, WebP and PDF', ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].every((t) => DOC_ACCEPT.includes(t)));
check('the upload limit is unchanged (10 MB, the bucket\'s)', MAX_DOC_BYTES === '10*1024*1024', MAX_DOC_BYTES);

if (failures) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log('\nclaim-image: all passing');
