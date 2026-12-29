import type { Page } from '@playwright/test';

/** Replaces the camera with one that shows the given pictures in turn, each time it is opened. */
export async function fakeCamera(page: Page, pictures: Buffer[], size = { width: 1080, height: 1920 }) {
  await page.addInitScript(
    ({ urls, size }) => {
      let opened = 0;
      const state = Object.assign(window, { fakeCameraTracks: [] as MediaStreamTrack[] });
      navigator.mediaDevices.getUserMedia = async () => {
        const image = new Image();
        image.src = urls[Math.min(opened++, urls.length - 1)]!;
        await image.decode();
        const canvas = document.createElement('canvas');
        Object.assign(canvas, size);
        const context = canvas.getContext('2d')!;
        const scale = Math.max(size.width / image.width, size.height / image.height);
        const [width, height] = [image.width * scale, image.height * scale];
        const stream = canvas.captureStream(15);
        const track = stream.getVideoTracks()[0]!;
        const timer = setInterval(() => {
          if (track.readyState === 'ended') return clearInterval(timer);
          context.drawImage(image, (size.width - width) / 2, (size.height - height) / 2, width, height);
        }, 60);
        state.fakeCameraTracks.push(track);
        return stream;
      };
    },
    { urls: pictures.map((picture) => `data:image/jpeg;base64,${picture.toString('base64')}`), size },
  );
}
