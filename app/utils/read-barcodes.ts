import { normalizeBarcode } from '#shared/utils/barcode';
import { flattenLighting } from './flatten-lighting';

export class UnreadableImageError extends Error {}

interface Picture {
  source: CanvasImageSource;
  left: number;
  top: number;
  width: number;
  height: number;
}

function drawPixels(picture: Picture, maxSide: number, degrees: number): ImageData {
  const scale = Math.min(1, maxSide / Math.max(picture.width, picture.height));
  const width = picture.width * scale;
  const height = picture.height * scale;
  const angle = (degrees * Math.PI) / 180;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * Math.cos(angle) + height * Math.sin(angle));
  canvas.height = Math.ceil(width * Math.sin(angle) + height * Math.cos(angle));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new UnreadableImageError();
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(angle);
  context.drawImage(
    picture.source,
    picture.left,
    picture.top,
    picture.width,
    picture.height,
    -width / 2,
    -height / 2,
    width,
    height,
  );
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * The reader scans along straight lines, which must cross every bar. Labels often have very low bars, so even a
 * slight tilt breaks that. Steps of 15 degrees keep each code within 7.5 degrees of a line; the reader itself also
 * tries every picture turned by 90 degrees. Phone photos are larger than usually needed, so the full resolution
 * is only used for codes that are small in the picture.
 */
const PASSES = [1600, 3200].flatMap((maxSide) =>
  [0, 15, 75, 30, 60, 45].map((degrees) => ({ maxSide, degrees })),
);

/** `otherOnly` tells a photo of a batch or shipping code apart from one without any readable code. */
export interface BarcodeReading {
  codes: string[];
  otherOnly: boolean;
}

/**
 * A check digit misses every tenth misreading, and a wrong code would be remembered for good. Codes therefore need
 * two matching readings with different settings. If the whole search ends with a single reading, it counts only
 * when nothing contradicts it; otherwise the user chooses by the number printed on the box.
 */
export function selectProductCodes(readings: string[][], finished: boolean): BarcodeReading {
  const votes = new Map<string, number>();
  for (const texts of readings)
    for (const code of new Set(texts.map(normalizeBarcode)))
      if (code) votes.set(code, (votes.get(code) ?? 0) + 1);
  const confirmed = [...votes.keys()].filter((code) => votes.get(code)! > 1);
  const codes = confirmed.length || !finished ? confirmed : [...votes.keys()];
  return { codes, otherOnly: !votes.size && readings.some((texts) => texts.length > 0) };
}

type Binarizer = 'GlobalHistogram' | 'FixedThreshold' | 'LocalAverage';

/**
 * Loads the decoder on first use. The native BarcodeDetector is missing in Safari and Firefox, so it is bundled.
 */
async function loadDecoder() {
  const [{ prepareZXingModule, readBarcodes: decode }, { default: wasmUrl }] = await Promise.all([
    import('zxing-wasm/reader'),
    import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ]);
  prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path),
    },
  });
  const read = async (pixels: ImageData, binarizer: Binarizer) => {
    const results = await decode(pixels, {
      formats: ['EAN13', 'EAN8', 'UPCA', 'ITF14', 'Code128', 'Code39'],
      binarizer,
      tryHarder: true,
      // Misreadings usually agree on only two to four lines of the picture.
      minLineCount: 5,
      maxNumberOfSymbols: 16,
    });
    return { binarizer, texts: results.filter((result) => result.isValid).map((result) => result.text) };
  };
  /** Three independent readings of one picture; the last one works better without evened-out lighting. */
  return async (picture: Picture, maxSide: number, degrees: number) => {
    const pixels = drawPixels(picture, maxSide, degrees);
    const untouched = await read(pixels, 'LocalAverage');
    flattenLighting(pixels);
    return [await read(pixels, 'GlobalHistogram'), await read(pixels, 'FixedThreshold'), untouched];
  };
}

/** Reads the codes in a photo entirely in the browser. */
export async function readBarcodes(file: Blob): Promise<BarcodeReading> {
  const decode = await loadDecoder();
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new UnreadableImageError();
  }
  const { width, height } = bitmap;
  const readings: string[][] = [];
  try {
    for (const { maxSide, degrees } of PASSES) {
      // A larger pass brings nothing new when the photo itself is small.
      if (maxSide > 1600 && Math.max(width, height) <= 1600) break;
      // Keep the page responsive between passes.
      await new Promise((resolve) => setTimeout(resolve));
      const picture = { source: bitmap, left: 0, top: 0, width, height };
      readings.push(...(await decode(picture, maxSide, degrees)).map(({ texts }) => texts));
      const found = selectProductCodes(readings, false);
      if (found.codes.length) return found;
    }
  } finally {
    bitmap.close();
  }
  return selectProductCodes(readings, true);
}

/** People hold a box roughly straight, so the camera checks that most often and tilted codes in between. */
const LIVE_ANGLES = [0, 15, 75, 0, 30, 60, 0, 45];

/**
 * Watches the visible part of a camera picture until it shows a product code. Nothing is stored or uploaded.
 * `onOther` reports whether only a batch or shipping code is in view.
 */
export async function watchBarcodes(
  video: HTMLVideoElement,
  signal: AbortSignal,
  onOther: (otherOnly: boolean) => void,
): Promise<string[]> {
  const decode = await loadDecoder();
  const vote = createLiveVotes();
  for (let picture = 0; !signal.aborted; picture++) {
    // Leaves the browser time to show the camera picture and react to input.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
    if (signal.aborted || !videoWidth || !clientWidth || video.readyState < 2) continue;
    // The element shows the middle of the picture ("object-cover"); what the user cannot see must not be read.
    const scale = Math.max(clientWidth / videoWidth, clientHeight / videoHeight);
    const width = clientWidth / scale;
    const height = clientHeight / scale;
    const degrees = LIVE_ANGLES[picture % LIVE_ANGLES.length]!;
    const readings = await decode(
      { source: video, left: (videoWidth - width) / 2, top: (videoHeight - height) / 2, width, height },
      1280,
      degrees,
    );
    if (signal.aborted) break;
    let latest: BarcodeReading = { codes: [], otherOnly: false };
    for (const { binarizer, texts } of readings) latest = vote(texts, `${degrees} ${binarizer}`);
    if (latest.codes.length) return latest.codes;
    onOther(latest.otherOnly);
  }
  return [];
}
