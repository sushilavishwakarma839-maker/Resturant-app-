export type ImageFitMode = 'cover' | 'contain';

export interface ScaledImageResult {
  dataUrl: string;
  width: number;
  height: number;
  sizeKb: number;
  mimeType: string;
}

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);

const MAX_RAW_FILE_BYTES = 15 * 1024 * 1024; // 15 MB raw camera photo limit

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the selected image file.'));
    img.src = src;
  });
}

/**
 * Auto-scales and optimizes any restaurant dish photo to a crisp, uniform
 * website-ready square (800x800px) so portrait, landscape, or high-res camera
 * photos fit the menu cards without stretching, distortion, or slow loads.
 */
export async function scaleDishImage(
  file: File,
  options: {
    targetSize?: number;
    fit?: ImageFitMode;
    quality?: number;
  } = {},
): Promise<ScaledImageResult> {
  const { targetSize = 800, fit = 'cover', quality = 0.84 } = options;

  if (!file.type || !ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
    throw new Error('Please upload a JPG, PNG, or WebP photo.');
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('Photo is too large. Please pick an image under 15 MB.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      throw new Error('Invalid image dimensions.');
    }

    // Never upscale tiny images aggressively — cap output to targetSize
    const outSize = Math.min(targetSize, Math.max(480, Math.min(srcW, srcH) >= targetSize ? targetSize : Math.max(srcW, srcH)));
    const canvas = document.createElement('canvas');
    canvas.width = outSize;
    canvas.height = outSize;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Unable to process image in this browser.');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Warm neutral backdrop matching website surface for transparent PNGs or 'contain' mode
    ctx.fillStyle = '#F8F7F5';
    ctx.fillRect(0, 0, outSize, outSize);

    if (fit === 'cover') {
      // Center-crop square from source, then scale smoothly to outSize x outSize
      const cropSide = Math.min(srcW, srcH);
      const sx = (srcW - cropSide) / 2;
      const sy = (srcH - cropSide) / 2;
      ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, outSize, outSize);
    } else {
      // Fit full photo inside outSize x outSize without cropping
      const scale = Math.min(outSize / srcW, outSize / srcH);
      const drawW = Math.round(srcW * scale);
      const drawH = Math.round(srcH * scale);
      const dx = Math.round((outSize - drawW) / 2);
      const dy = Math.round((outSize - drawH) / 2);
      ctx.drawImage(img, 0, 0, srcW, srcH, dx, dy, drawW, drawH);
    }

    // Prefer WebP for crisp small files; fall back to JPEG if browser lacks WebP encode
    let mimeType = 'image/webp';
    let dataUrl = canvas.toDataURL('image/webp', quality);
    if (!dataUrl.startsWith('data:image/webp')) {
      mimeType = 'image/jpeg';
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    }

    // If still unexpectedly large (> 450 KB), compress one step further
    const estimateBytes = (url: string) => Math.ceil(((url.split(',')[1]?.length || 0) * 3) / 4);
    if (estimateBytes(dataUrl) > 450 * 1024) {
      dataUrl = canvas.toDataURL(mimeType, 0.72);
    }

    const sizeKb = Math.max(1, Math.round(estimateBytes(dataUrl) / 1024));
    return {
      dataUrl,
      width: outSize,
      height: outSize,
      sizeKb,
      mimeType,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
