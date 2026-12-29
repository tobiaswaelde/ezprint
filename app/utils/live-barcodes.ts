import { normalizeBarcode } from '#shared/utils/barcode';
import type { BarcodeReading } from './read-barcodes';

/** Older readings no longer count, so a rare misreading cannot add up while the camera is open. */
const WINDOW = 48;

/** Whether the browser can show a live camera picture. It only does so over HTTPS or on localhost. */
export const canScanLive = () => Boolean(globalThis.navigator?.mediaDevices?.getUserMedia);

/**
 * Collects readings of successive pictures. As for photos, a code needs two matching readings with different settings:
 * a box held still gives nearly identical pictures, which would only repeat a misreading. When pictures disagree, more
 * agreement is needed; if several codes still reach it, the box carries several and the user chooses.
 */
export function createLiveVotes() {
  const recent: { texts: string[]; setting: string }[] = [];
  return (texts: string[], setting: string): BarcodeReading => {
    recent.push({ texts, setting });
    if (recent.length > WINDOW) recent.shift();
    const votes = new Map<string, string[]>();
    for (const picture of recent)
      for (const code of new Set(picture.texts.map(normalizeBarcode)))
        if (code) votes.set(code, [...(votes.get(code) ?? []), picture.setting]);
    const needed = votes.size > 1 ? 4 : 2;
    return {
      codes: [...votes]
        .filter(([, settings]) => settings.length >= needed && new Set(settings).size > 1)
        .map(([code]) => code),
      otherOnly: !votes.size && recent.filter(({ texts }) => texts.length > 0).length > 5,
    };
  };
}
