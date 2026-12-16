const MAX_SIDE = 1280;
const QUALITY = 0.7;

const toBlob = (c: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((ok) => c.toBlob(ok, type, QUALITY));

/** Redimensiona a 1280 px en el lado mayor y codifica a WebP, o a JPEG si el navegador no codifica WebP (Safari). */
export async function compressPhoto(file: Blob): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode(); // <img> respeta la orientación EXIF
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const webp = await toBlob(canvas, 'image/webp');
    if (webp?.type === 'image/webp') return webp;
    const jpeg = await toBlob(canvas, 'image/jpeg');
    if (!jpeg) throw new Error('No se pudo procesar la foto');
    return jpeg;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ponytail: OCR fuera de alcance. Aquí entra Tesseract.js cargado bajo demanda (import()) cuando se implemente.
export async function suggestExercisesFromPhoto(_photo: Blob): Promise<string[]> {
  return [];
}
