<template>
  <UButton
    icon="i-tabler-barcode"
    color="neutral"
    variant="outline"
    :label="t('barcode.title')"
    @click="start"
  />
  <UModal
    v-model:open="open"
    :title="t('barcode.title')"
    :description="t('barcode.description')"
    scrollable
    :ui="{ content: 'sm:max-w-xl' }"
  >
    <template #body>
      <div class="space-y-5">
        <UAlert v-if="error" color="error" :description="error" />
        <UAlert v-if="message" color="success" variant="subtle" :description="message" />

        <ModulesFilamentsBarcodeCamera
          v-if="scanning"
          @found="useCodes"
          @failed="cameraFailed"
          @close="scanning = false"
        />
        <UButton
          v-else-if="live"
          block
          size="xl"
          icon="i-tabler-camera"
          :label="t('barcode.live')"
          :disabled="busy"
          @click="scan"
        />
        <!-- Without a live picture, take a photo with the rear camera. Desktop browsers ignore "capture". -->
        <div v-else class="hidden pointer-coarse:block">
          <UButton
            block
            size="xl"
            icon="i-tabler-camera"
            :label="t('barcode.camera')"
            :loading="busy"
            @click="camera?.click()"
          />
          <!-- eslint-disable vue/html-self-closing -->
          <input
            ref="camera"
            type="file"
            accept="image/*"
            capture="environment"
            class="hidden"
            tabindex="-1"
            aria-hidden="true"
            @change="readPhoto"
          />
          <!-- eslint-enable vue/html-self-closing -->
        </div>
        <UFormField :label="t('barcode.photo')" :help="t('barcode.photoHelp')">
          <UInput
            type="file"
            accept="image/*"
            class="w-full"
            icon="i-tabler-photo"
            :loading="busy"
            :disabled="busy"
            @change="readPhoto"
          />
        </UFormField>
        <form class="flex items-end gap-2" @submit.prevent="lookup(number)">
          <UFormField :label="t('barcode.number')" class="min-w-0 flex-1">
            <UInput v-model="number" class="w-full" icon="i-tabler-barcode" autocomplete="off" />
          </UFormField>
          <UButton
            type="submit"
            color="neutral"
            variant="outline"
            icon="i-tabler-search"
            :label="t('barcode.lookup')"
            :disabled="busy || !number.trim()"
          />
        </form>

        <div v-if="codes.length > 1" class="space-y-2">
          <p class="text-sm">{{ t('barcode.several') }}</p>
          <div class="flex flex-wrap gap-2">
            <UButton
              v-for="code in codes"
              :key="code"
              size="sm"
              color="neutral"
              :variant="code === result?.code ? 'solid' : 'outline'"
              :label="code"
              @click="lookup(code)"
            />
          </div>
        </div>

        <div v-if="result" class="space-y-4 border-t border-default pt-4" aria-live="polite">
          <p class="font-mono text-sm text-muted">{{ result.code }}</p>
          <template v-if="result.filament">
            <UAlert
              color="success"
              variant="subtle"
              icon="i-tabler-check"
              :description="t('barcode.known', { name: result.filament.name })"
            />
            <UButton
              v-if="spoolManagementEnabled"
              icon="i-tabler-plus"
              :label="t('barcode.addSpool')"
              @click="addSpool"
            />
          </template>
          <template v-else>
            <div v-if="result.matches.length" class="space-y-2">
              <h3 class="font-semibold">{{ t('barcode.matches') }}</h3>
              <div
                v-for="(match, index) in result.matches"
                :key="index"
                class="flex items-center gap-3 rounded-lg border border-default p-3"
              >
                <span
                  aria-hidden="true"
                  class="size-8 shrink-0 rounded-full ring-1 ring-default"
                  :style="{ backgroundColor: match.colorHex ?? 'transparent' }"
                />
                <div class="min-w-0 flex-1">
                  <p class="font-medium">{{ match.manufacturer }} {{ match.material }}</p>
                  <p class="text-sm text-muted">{{ match.colorName }} · {{ match.netWeightGrams }} g</p>
                </div>
                <UButton
                  size="sm"
                  icon="i-tabler-plus"
                  :loading="busy"
                  :label="t('barcode.create')"
                  :aria-label="
                    t('barcode.useMatch', {
                      name: `${match.manufacturer} ${match.material} ${match.colorName}`,
                    })
                  "
                  @click="create(match)"
                />
              </div>
              <p class="text-xs text-muted">
                {{ t('barcode.credit') }}
                <ULink to="https://openfilamentdatabase.org" target="_blank" class="underline"
                  >Open Filament Database</ULink
                >
              </p>
            </div>
            <template v-else>
              <p class="text-sm">{{ t(result.catalogAvailable ? 'barcode.unknown' : 'barcode.offline') }}</p>
              <UButton icon="i-tabler-plus" :label="t('barcode.create')" @click="create()" />
            </template>
          </template>
          <div class="flex items-end gap-2">
            <UFormField :label="t('barcode.assign')" class="min-w-0 flex-1">
              <CommonEntitySelect
                v-model="assignTo"
                resource="filaments"
                :creatable="false"
                :aria-label="t('barcode.assign')"
              />
            </UFormField>
            <UButton
              color="neutral"
              variant="outline"
              :disabled="busy || !assignTo"
              :label="t('barcode.assignButton')"
              @click="assign"
            />
          </div>
        </div>
      </div>

      <ModulesMasterDataDialog
        v-if="creating"
        v-model:open="creating"
        resource="filaments"
        :defaults="defaults"
        :manufacturer-suggestion="vendor"
        :notice="notice"
        @saved="finish($event.name)"
      />
      <UModal v-model:open="addingSpool" :title="t('spool.create')" scrollable>
        <template #body>
          <ModulesSpoolsForm
            v-if="result?.filament"
            :initial-filament-id="result.filament.id"
            :suggestion="spoolSuggestion"
            @saved="finish($event.filamentName)"
          />
        </template>
      </UModal>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import type { FilamentBarcodeMatch, FilamentBarcodeResult } from '#shared/types/filament-barcodes';
import type { MasterDataListItem, PaginatedResponse } from '#shared/types/master-data';
import { normalizeBarcode } from '#shared/utils/barcode';

const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const { enabled: spoolManagementEnabled, load: loadSpoolManagement } = useSpoolManagement();
const camera = useTemplateRef<HTMLInputElement>('camera');
const open = ref(false);
const live = ref(false);
const scanning = ref(false);
const scannedLive = ref(false);
const busy = ref(false);
const error = ref('');
const message = ref('');
const number = ref('');
const codes = ref<string[]>([]);
const result = ref<FilamentBarcodeResult | null>(null);
const assignTo = ref('');
const creating = ref(false);
const addingSpool = ref(false);
const vendor = ref<string>();
const defaults = ref<Record<string, unknown>>({});
const notice = ref('');
const spoolSuggestion = ref<{ code: string; purchasePrice: string; initialNetWeightGrams: string }>();

function reset() {
  error.value = '';
  message.value = '';
  number.value = '';
  codes.value = [];
  result.value = null;
  assignTo.value = '';
}

function start() {
  reset();
  live.value = canScanLive();
  scannedLive.value = false;
  open.value = true;
  // On a phone the camera is what people expect; a computer should not switch on its webcam unasked.
  if (live.value && matchMedia('(pointer: coarse)').matches) scan();
}

function scan() {
  reset();
  scanning.value = true;
}

async function useCodes(found: string[]) {
  scanning.value = false;
  scannedLive.value = true;
  codes.value = found;
  if (found.length === 1) await lookup(found[0]!);
}

function cameraFailed(denied: boolean) {
  scanning.value = false;
  live.value = false;
  error.value = t(denied ? 'barcode.cameraDenied' : 'barcode.cameraFailed');
}

async function run(action: () => Promise<void>) {
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await action();
  } catch (reason) {
    error.value =
      reason instanceof UnreadableImageError
        ? t('barcode.unreadable')
        : reason instanceof Error
          ? reason.message
          : String(reason);
  } finally {
    busy.value = false;
  }
}

async function load(code: string) {
  result.value = null;
  assignTo.value = '';
  if (!normalizeBarcode(code)) {
    error.value = t('barcode.invalid');
    return;
  }
  result.value = await $fetch<FilamentBarcodeResult>('/api/filament-barcodes', { query: { code } });
  number.value = result.value.code;
}
function lookup(code: string) {
  scanning.value = false;
  return run(() => load(code));
}

async function readPhoto(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  scanning.value = false;
  await run(async () => {
    codes.value = [];
    result.value = null;
    number.value = '';
    const reading = await readBarcodes(file);
    codes.value = reading.codes;
    if (!codes.value.length) error.value = t(reading.otherOnly ? 'barcode.otherOnly' : 'barcode.notFound');
    else if (codes.value.length === 1) await load(codes.value[0]!);
  });
  // Allow choosing the same photo again.
  input.value = '';
}

async function create(match?: FilamentBarcodeMatch) {
  const barcode = result.value!.code;
  await run(async () => {
    let manufacturerId = '';
    if (match) {
      const { items } = await $fetch<PaginatedResponse<MasterDataListItem>>('/api/manufacturers', {
        query: { search: match.manufacturer, page: 1, pageSize: 100 },
      });
      const name = match.manufacturer.toLowerCase();
      manufacturerId = items.find((item) => item.name.toLowerCase() === name)?.id ?? '';
    }
    vendor.value = match?.manufacturer;
    defaults.value = {
      barcode,
      ...(match
        ? {
            manufacturerId,
            material: match.material,
            colorName: match.colorName,
            netWeightGrams: match.netWeightGrams,
            // An empty value has to be completed; the form default would silently claim white.
            colorHex: match.colorHex ?? '',
          }
        : {}),
    };
    notice.value = [
      ...(match ? [t('barcode.notice'), t('barcode.vendor', { vendor: match.manufacturer })] : []),
      t('barcode.learnNotice', { code: barcode }),
    ].join(' ');
    creating.value = true;
  });
}

function addSpool() {
  const filament = result.value!.filament!;
  const suffix = [...crypto.getRandomValues(new Uint8Array(4))]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
  spoolSuggestion.value = {
    code: `S-${suffix}`,
    purchasePrice: String(filament.purchasePrice),
    initialNetWeightGrams: String(filament.netWeightGrams),
  };
  addingSpool.value = true;
}

async function assign() {
  await run(async () => {
    const { filament } = await $fetch<{ filament: MasterDataListItem }>('/api/filament-barcodes', {
      method: 'PUT',
      body: { code: result.value!.code, filamentId: assignTo.value },
    });
    // Stay on the result so a spool can be added right away.
    result.value = { ...result.value!, filament };
    assignTo.value = '';
    emit('changed');
  });
}

function finish(name: string) {
  addingSpool.value = false;
  creating.value = false;
  reset();
  message.value = t('barcode.saved', { name });
  // Keep going with the next box without another tap.
  scanning.value = live.value && scannedLive.value;
  emit('changed');
}

watch(open, (value) => {
  if (!value) scanning.value = false;
});
onMounted(loadSpoolManagement);
</script>
