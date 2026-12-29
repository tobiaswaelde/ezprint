<template>
  <div class="space-y-2">
    <div class="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-black">
      <video
        ref="video"
        class="size-full object-cover"
        :aria-label="t('barcode.picture')"
        autoplay
        muted
        playsinline
      />
      <div
        v-if="ready"
        aria-hidden="true"
        class="pointer-events-none absolute inset-x-[8%] inset-y-[24%] rounded-lg border-2 border-white shadow-[0_0_0_100vmax_rgb(0_0_0/0.4)]"
      />
      <p v-else class="absolute inset-0 grid place-items-center text-sm text-white">
        {{ t('barcode.starting') }}
      </p>
      <UButton
        class="absolute top-2 right-2"
        color="neutral"
        icon="i-tabler-camera-off"
        :aria-label="t('barcode.stop')"
        @click="emit('close')"
      />
      <UButton
        v-if="hasTorch"
        class="absolute right-2 bottom-2"
        color="neutral"
        :variant="torch ? 'solid' : 'subtle'"
        icon="i-tabler-bulb"
        :label="t('barcode.torch')"
        :aria-pressed="torch"
        @click="toggleTorch"
      />
    </div>
    <p class="text-sm text-muted" aria-live="polite">
      {{ t(otherOnly ? 'barcode.aimOther' : 'barcode.aim') }}
    </p>
  </div>
</template>

<script setup lang="ts">
// Camera controls that browsers offer but TypeScript does not describe.
type CameraCapabilities = MediaTrackCapabilities & {
  torch?: boolean;
  focusMode?: string[];
  zoom?: { max: number };
};
type CameraSettings = MediaTrackSettings & { zoom?: number };

const emit = defineEmits<{ found: [codes: string[]]; failed: [denied: boolean]; close: [] }>();
const { t } = useI18n();
const video = useTemplateRef<HTMLVideoElement>('video');
const ready = ref(false);
const otherOnly = ref(false);
const hasTorch = ref(false);
const torch = ref(false);
let stream: MediaStream | undefined;
let session: AbortController | undefined;

const adjust = (track: MediaStreamTrack, setting: Record<string, unknown>) =>
  track.applyConstraints({ advanced: [setting as MediaTrackConstraintSet] });

function stop() {
  session?.abort();
  session = undefined;
  for (const track of stream?.getTracks() ?? []) track.stop();
  stream = undefined;
  ready.value = false;
  hasTorch.value = false;
  torch.value = false;
}

/** Optional improvements; a camera that rejects them still works. */
async function prepare(track: MediaStreamTrack) {
  const capabilities: CameraCapabilities = track.getCapabilities?.() ?? {};
  hasTorch.value = Boolean(capabilities.torch);
  if (capabilities.focusMode?.includes('continuous'))
    await adjust(track, { focusMode: 'continuous' }).catch(() => {});
  // Large phone cameras cannot focus on something very close, so magnify a box held further away.
  const zoom = (track.getSettings() as CameraSettings).zoom;
  if (zoom && capabilities.zoom)
    await adjust(track, { zoom: Math.min(zoom * 2, capabilities.zoom.max) }).catch(() => {});
}

async function start() {
  stop();
  const current = (session = new AbortController());
  try {
    const opened = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    // The dialog may have been closed while the browser asked for permission.
    if (current.signal.aborted || !video.value) {
      for (const track of opened.getTracks()) track.stop();
      return;
    }
    stream = opened;
    video.value.srcObject = opened;
    await video.value.play();
    if (current.signal.aborted) return;
    ready.value = true;
    await prepare(opened.getVideoTracks()[0]!);
    const codes = await watchBarcodes(video.value, current.signal, (value) => (otherOnly.value = value));
    if (!codes.length || current.signal.aborted) return;
    navigator.vibrate?.(60);
    stop();
    emit('found', codes);
  } catch (reason) {
    if (current.signal.aborted) return;
    stop();
    emit('failed', reason instanceof DOMException && reason.name === 'NotAllowedError');
  }
}

async function toggleTorch() {
  const track = stream?.getVideoTracks()[0];
  if (!track) return;
  const value = !torch.value;
  await adjust(track, { torch: value }).then(
    () => (torch.value = value),
    () => (hasTorch.value = false),
  );
}

/** Phones freeze the picture in the background, so release the camera and open it again afterwards. */
const visibilityChanged = () => (document.hidden ? stop() : start());

onMounted(() => {
  document.addEventListener('visibilitychange', visibilityChanged);
  void start();
});
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', visibilityChanged);
  stop();
});
</script>
