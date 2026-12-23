/**
 * Getting a claim photo into a shape everyone can open, before it is uploaded.
 *
 * iPhones save photos as HEIC. A reviewer on Windows cannot open one (Chrome
 * downloads it, and Windows needs an extra codec), and the AI ID check
 * (api/_claimDocs.ts) cannot read HEIC either, so a HEIC claim always waited
 * for a person. A phone photo can also be over the 5 MB the AI reads.
 *
 * So the claim form turns any HEIC photo, and any photo over 4 MB, into a JPEG
 * of at most 2400 px a side before uploading it, in the browser: Safari (iPhone,
 * iPad, Mac) decodes HEIC itself. A browser that cannot decode the HEIC (Chrome
 * on Windows or Android) stops with `heic_unsupported`, and the form asks for a
 * JPEG, a PDF or a screenshot instead. PDFs and small JPEG, PNG and WebP files
 * go up untouched. Nothing leaves the browser except the file that is uploaded.
 *
 * The decision (`preparation`) is pure, for scripts/claim-image-selftest.ts.
 */

/** A photo larger than this is made smaller: the AI ID check reads images up to 5 MB. */
export const SHRINK_OVER_BYTES = 4 * 1024 * 1024;
/** Longest side of a converted photo: an ID stays sharp, the file stays well under 5 MB. */
export const MAX_SIDE = 2400;

const HEIC_TYPES = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']);
const SHRINKABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function isHeic(f: { name: string; type: string }): boolean {
    return HEIC_TYPES.has(f.type.toLowerCase()) || /\.(heic|heif)$/i.test(f.name);
}

/** What to do with a picked file before upload: convert it from HEIC, shrink it, or leave it. */
export function preparation(f: { name: string; type: string; size: number }): 'heic' | 'shrink' | 'none' {
    if (isHeic(f)) return 'heic';
    if (SHRINKABLE.has(f.type.toLowerCase()) && f.size > SHRINK_OVER_BYTES) return 'shrink';
    return 'none';
}

/** The size to draw at: at most MAX_SIDE on the longer side, never enlarged. */
export function fitWithin(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
    const scale = Math.min(1, max / Math.max(width, height, 1));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** "IMG_0042.HEIC" → "IMG_0042.jpg". */
export function jpegName(name: string): string {
    const base = name.replace(/\.[^./\\]*$/, '') || 'photo';
    return `${base}.jpg`;
}

async function decode(file: File): Promise<HTMLImageElement> {
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
    } finally {
        // decode() has the pixels; the URL is not needed for drawing.
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/**
 * The file to upload for this pick. Throws Error('heic_unsupported') when a HEIC photo cannot be
 * opened in this browser. A photo that only needed shrinking and cannot be shrunk goes up as it is.
 */
export async function prepareClaimFile(file: File): Promise<File> {
    const what = preparation(file);
    if (what === 'none') return file;
    let img: HTMLImageElement;
    try {
        img = await decode(file);
    } catch {
        if (what === 'heic') throw new Error('heic_unsupported');
        return file;
    }
    const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        if (what === 'heic') throw new Error('heic_unsupported');
        return file;
    }
    // White under transparent PNG areas, so the JPEG is not black there.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    let blob = await toJpeg(canvas, 0.86);
    if (blob && blob.size > SHRINK_OVER_BYTES) blob = await toJpeg(canvas, 0.72);
    if (!blob) {
        if (what === 'heic') throw new Error('heic_unsupported');
        return file;
    }
    return new File([blob], jpegName(file.name), { type: 'image/jpeg', lastModified: file.lastModified });
}
