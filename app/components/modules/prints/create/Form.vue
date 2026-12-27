<template>
  <UForm
    :id="formId"
    ref="formRef"
    :schema="printDraftFormSchema"
    :state="form"
    class="space-y-6"
    @submit="persist"
  >
    <UAlert v-if="error" color="error" :description="error" />
    <div v-if="loading" class="flex min-h-72 items-center justify-center">
      <UIcon name="i-tabler-loader-2" class="size-8 animate-spin" />
    </div>
    <UStepper
      v-else
      v-model="currentStep"
      color="neutral"
      size="sm"
      :items="stepperItems"
      :ui="{ header: 'pb-5', content: 'min-h-72' }"
    >
      <template #general>
        <div class="space-y-5">
          <div class="grid gap-4 md:grid-cols-2">
            <UFormField name="name" :label="t('master.name')" required
              ><UInput v-model="form.name" class="w-full" icon="i-tabler-tag" autofocus
            /></UFormField>
            <UFormField
              name="quantity"
              :label="t('prints.quantity')"
              :help="t('prints.quantityHelp')"
              required
              ><UInput v-model="form.quantity" class="w-full" type="number" min="1" max="1000000" step="1"
            /></UFormField>
            <UFormField name="salesValue" :label="t('sales.value')" :help="t('sales.help')"
              ><UInput v-model="form.salesValue" inputmode="decimal" class="w-full"
            /></UFormField>
            <UFormField
              v-if="printSeriesEnabled"
              name="seriesId"
              :label="t('nav.series')"
              :help="t('series.customerRule')"
              ><CommonSeriesSelect v-model="form.seriesId" @customer="form.customerId = $event"
            /></UFormField>
            <UFormField name="customerId" :label="t('nav.customers')"
              ><USelectMenu
                v-model="form.customerId"
                class="w-full"
                icon="i-tabler-user"
                :aria-label="t('nav.customers')"
                :search-input="{ placeholder: t('common.search') }"
                value-key="value"
                :items="customerOptions"
            /></UFormField>
            <UFormField name="printerId" :label="t('nav.printers')" required
              ><USelectMenu
                v-model="form.printerId"
                class="w-full"
                icon="i-tabler-printer"
                :aria-label="t('nav.printers')"
                :search-input="{ placeholder: t('common.search') }"
                value-key="value"
                :items="printerOptions"
            /></UFormField>
          </div>
          <div class="rounded-lg border border-default p-4">
            <USwitch
              :model-value="multiPlate"
              :label="t('prints.multiPlate')"
              @update:model-value="setMultiPlate"
            />
            <p class="mt-1 text-sm text-muted">{{ t('prints.multiPlateHelp') }}</p>
            <UFormField v-if="multiPlate" class="mt-4" name="resourceMode" :label="t('prints.resourceMode')">
              <USelect
                :model-value="form.resourceMode"
                class="w-full"
                value-key="value"
                :items="resourceModeOptions"
                @update:model-value="changeResourceMode"
              />
            </UFormField>
          </div>
          <div class="space-y-3">
            <div class="flex items-center justify-between gap-3">
              <h3 class="font-semibold">{{ t('prints.plates') }}</h3>
              <UButton
                v-if="multiPlate"
                icon="i-tabler-plus"
                size="sm"
                :label="t('prints.addPlate')"
                @click="addPlate"
              />
            </div>
            <div
              v-for="(plate, index) in form.plates"
              :key="plate.key"
              class="flex items-end gap-2 rounded-lg border border-default p-3"
            >
              <UFormField
                :name="`plates.${index}.name`"
                :label="t('prints.plateName')"
                required
                class="flex-1"
                ><UInput v-model="plate.name" class="w-full" icon="i-tabler-layout-grid"
              /></UFormField>
              <UButton
                icon="i-tabler-arrow-up"
                color="neutral"
                variant="ghost"
                :aria-label="t('prints.movePlateUp')"
                :disabled="index === 0"
                @click="movePlate(index, -1)"
              />
              <UButton
                icon="i-tabler-arrow-down"
                color="neutral"
                variant="ghost"
                :aria-label="t('prints.movePlateDown')"
                :disabled="index === form.plates.length - 1"
                @click="movePlate(index, 1)"
              />
              <UButton
                v-if="multiPlate"
                icon="i-tabler-trash"
                color="error"
                variant="ghost"
                :aria-label="t('common.delete')"
                :disabled="form.plates.length <= 2"
                @click="form.plates.splice(index, 1)"
              />
            </div>
          </div>
        </div>
      </template>
      <template #resources>
        <ModulesPrintsResourceFields
          v-if="form.resourceMode === 'GLOBAL'"
          v-model="globalResources"
          v-bind="resourceProps"
        />
        <div v-else class="space-y-5">
          <section v-for="(plate, index) in form.plates" :key="plate.key" class="space-y-2">
            <h3 class="text-lg font-semibold">{{ plate.name }}</h3>
            <ModulesPrintsResourceFields
              v-model="form.plates[index]!"
              :name-prefix="`plates.${index}`"
              v-bind="resourceProps"
            />
          </section>
        </div>
      </template>
      <template #review>
        <div class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <UFormField name="notes" :label="t('master.note')"
            ><UTextarea v-model="form.notes" class="w-full" :rows="8" icon="i-tabler-notes"
          /></UFormField>
          <div class="rounded-lg border border-default p-4">
            <div class="mb-4 flex items-center gap-2">
              <h3 class="font-semibold">{{ t('prints.costPreview') }}</h3>
              <UIcon v-if="previewPending" name="i-tabler-loader-2" class="animate-spin" />
            </div>
            <CommonCostBreakdown v-if="costs" v-bind="costs" />
            <CommonFinancialSummary
              v-if="costs?.financials"
              :value="costs.financials"
              :currency="costs.currency"
              class="mt-3"
            />
            <p v-if="!costs" class="text-sm text-muted">{{ t('prints.previewHint') }}</p>
          </div>
        </div>
      </template>
    </UStepper>
  </UForm>
</template>

<script setup lang="ts">
import type { StepperItem } from '@nuxt/ui';
import type { PrintCalculationResult } from '#shared/domain/print-calculation';
import { printDraftFormSchema, type PrintResourceMode } from '#shared/schemas/prints';
import type { MasterDataListItem, PaginatedResponse } from '#shared/types/master-data';
import type { PrintJobDto } from '#shared/types/prints';

interface ResourceState {
  buildPlateId: string;
  hotends: Array<{ componentId: string; hours: number; minutes: number }>;
  otherComponentIds: string[];
  filaments: Array<{ filamentId: string; spoolId?: string; usedGrams: string }>;
}
interface PlateState extends ResourceState {
  key: string;
  name: string;
}
const emit = defineEmits<{ created: [print: PrintJobDto] }>();
const {
  formId = 'new-print-form',
  initialSeriesId = null,
  initialCustomerId = null,
} = defineProps<{ formId?: string; initialSeriesId?: string | null; initialCustomerId?: string | null }>();
const { t } = useI18n();
const { enabled: spoolManagementEnabled, load: loadSpoolManagement } = useSpoolManagement();
const { load: loadFeatures, printSeriesEnabled } = useFeatures();
const formRef = ref<{ validate: (options: { name?: string[] }) => Promise<unknown> } | null>(null);
const currentStep = ref(0);
const loading = ref(true);
const saving = ref(false);
const previewPending = ref(false);
const error = ref('');
const costs = ref<PrintCalculationResult | null>(null);
const customers = ref<MasterDataListItem[]>([]);
const printers = ref<MasterDataListItem[]>([]);
const components = ref<MasterDataListItem[]>([]);
const filaments = ref<MasterDataListItem[]>([]);
let previewTimer: ReturnType<typeof setTimeout> | undefined;
let hydrating = true;
const emptyResources = (): ResourceState => ({
  buildPlateId: '',
  hotends: [{ componentId: '', hours: 1, minutes: 0 }],
  otherComponentIds: [],
  filaments: [{ filamentId: '', spoolId: undefined, usedGrams: '1' }],
});
const newPlate = (name: string): PlateState => ({ key: crypto.randomUUID(), name, ...emptyResources() });
const form = reactive({
  name: '',
  quantity: 1,
  salesValue: '',
  customerId: initialCustomerId as string | null,
  seriesId: initialSeriesId as string | null,
  printerId: '',
  resourceMode: 'GLOBAL' as PrintResourceMode,
  plates: [newPlate(t('prints.defaultPlateName', { number: 1 }))],
  ...emptyResources(),
  notes: '',
});
const globalResources = computed<ResourceState>({
  get: () => form,
  set: (value) => Object.assign(form, value),
});
const multiPlate = computed(() => form.plates.length > 1);
const stepperItems = computed<StepperItem[]>(() => [
  { slot: 'general', title: t('prints.steps.general'), icon: 'i-tabler-info-circle' },
  { slot: 'resources', title: t('prints.resources'), icon: 'i-tabler-box' },
  { slot: 'review', title: t('prints.steps.review'), icon: 'i-tabler-calculator' },
]);
const fieldsByStep = computed(() => [
  ['name', 'quantity', 'salesValue', 'seriesId', 'customerId', 'printerId', 'resourceMode', 'plates'],
  [form.resourceMode === 'GLOBAL' ? 'buildPlateId' : 'plates'],
]);
const options = (values: MasterDataListItem[]) =>
  values.map((item) => ({ label: item.name, value: item.id }));
const customerOptions = computed(() => [{ label: '—', value: null }, ...options(customers.value)]);
const printerOptions = computed(() => options(printers.value));
const compatibleComponents = computed(() =>
  components.value.filter(
    (item) => Array.isArray(item.printerIds) && item.printerIds.includes(form.printerId),
  ),
);
const buildPlateOptions = computed(() =>
  options(compatibleComponents.value.filter((item) => item.type === 'BUILD_PLATE')),
);
const hotendOptions = computed(() =>
  options(compatibleComponents.value.filter((item) => item.type === 'HOTEND')),
);
const otherOptions = computed(() =>
  options(compatibleComponents.value.filter((item) => item.type === 'OTHER')),
);
const filamentOptions = computed(() =>
  filaments.value.map((item) => ({
    label: item.name,
    value: item.id,
    colorName: String(item.colorName),
    colorHex: String(item.colorHex),
  })),
);
const resourceProps = computed(() => ({
  buildPlateOptions: buildPlateOptions.value,
  hotendOptions: hotendOptions.value,
  otherOptions: otherOptions.value,
  filamentOptions: filamentOptions.value,
  spoolManagementEnabled: spoolManagementEnabled.value,
}));
const resourceModeOptions = computed(() => [
  { value: 'GLOBAL', label: t('prints.resourceModeGlobal') },
  { value: 'PER_PLATE', label: t('prints.resourceModePerPlate') },
]);
const resourcePayload = (resources: ResourceState) => ({
  buildPlateId: resources.buildPlateId,
  hotends: resources.hotends.map((entry) => ({
    componentId: entry.componentId,
    durationSeconds: Number(entry.hours) * 3600 + Number(entry.minutes) * 60,
  })),
  otherComponentIds: resources.otherComponentIds,
  filaments: resources.filaments.map((entry) => ({
    filamentId: entry.filamentId,
    ...(spoolManagementEnabled.value ? { spoolId: entry.spoolId } : {}),
    usedGrams: entry.usedGrams,
  })),
});
function payload() {
  const common = {
    name: form.name,
    quantity: Number(form.quantity),
    salesValue: form.salesValue || null,
    customerId: form.customerId,
    seriesId: printSeriesEnabled.value ? form.seriesId : null,
    printerId: form.printerId,
    resourceMode: form.resourceMode,
    notes: form.notes,
  };
  return form.resourceMode === 'GLOBAL'
    ? { ...common, plates: form.plates.map(({ name }) => ({ name })), ...resourcePayload(form) }
    : { ...common, plates: form.plates.map(({ name, ...plate }) => ({ name, ...resourcePayload(plate) })) };
}
function setMultiPlate(value: boolean) {
  if (value && form.plates.length === 1) addPlate();
  if (!value && form.plates.length > 1 && window.confirm(t('prints.resetPlateConfiguration'))) {
    form.plates.splice(1);
    form.resourceMode = 'GLOBAL';
  }
}
function changeResourceMode(value: string) {
  if (!['GLOBAL', 'PER_PLATE'].includes(value)) return;
  const resourceMode = value as PrintResourceMode;
  if (resourceMode === form.resourceMode || !window.confirm(t('prints.resetResourceConfiguration'))) return;
  form.resourceMode = resourceMode;
  if (resourceMode === 'GLOBAL') Object.assign(form, defaultsForPrinter());
  else form.plates.forEach((plate) => Object.assign(plate, defaultsForPrinter()));
}
function addPlate() {
  form.plates.push(newPlate(t('prints.defaultPlateName', { number: form.plates.length + 1 })));
  Object.assign(form.plates.at(-1)!, defaultsForPrinter());
}
function movePlate(index: number, offset: number) {
  const target = index + offset;
  if (target < 0 || target >= form.plates.length) return;
  const [plate] = form.plates.splice(index, 1);
  form.plates.splice(target, 0, plate!);
}
function defaultsForPrinter(): ResourceState {
  const defaults = getPrintComponentDefaults(components.value, form.printerId);
  return {
    buildPlateId: defaults.buildPlateId,
    hotends: defaults.hotendIds.length
      ? defaults.hotendIds.map((componentId) => ({ componentId, hours: 1, minutes: 0 }))
      : [{ componentId: '', hours: 1, minutes: 0 }],
    otherComponentIds: defaults.otherComponentIds,
    filaments: [{ filamentId: '', spoolId: undefined, usedGrams: '1' }],
  };
}
async function nextStep() {
  try {
    await formRef.value?.validate({ name: fieldsByStep.value[currentStep.value] });
    currentStep.value += 1;
  } catch {
    /* fields show their validation errors */
  }
}
function previousStep() {
  if (currentStep.value > 0) currentStep.value -= 1;
}
const lastStep = computed(() => stepperItems.value.length - 1);
defineExpose({ currentStep, lastStep, loading, saving, nextStep, previousStep });
async function load() {
  await Promise.all([loadFeatures(), loadSpoolManagement()]);
  const [customerResponse, printerResponse, componentResponse, filamentResponse] = await Promise.all([
    $fetch<PaginatedResponse<MasterDataListItem>>('/api/customers', { query: { pageSize: 100 } }),
    $fetch<PaginatedResponse<MasterDataListItem>>('/api/printers', { query: { pageSize: 100 } }),
    $fetch<PaginatedResponse<MasterDataListItem>>('/api/components', { query: { pageSize: 100 } }),
    $fetch<PaginatedResponse<MasterDataListItem>>('/api/filaments', { query: { pageSize: 100 } }),
  ]);
  customers.value = customerResponse.items;
  printers.value = printerResponse.items;
  components.value = componentResponse.items;
  filaments.value = filamentResponse.items;
  hydrating = false;
  loading.value = false;
}
async function preview() {
  if (!printDraftFormSchema.safeParse(form).success) {
    costs.value = null;
    return;
  }
  previewPending.value = true;
  try {
    costs.value = await $fetch<PrintCalculationResult>('/api/prints/calculate', {
      method: 'POST',
      body: payload(),
    });
    error.value = '';
  } catch (reason) {
    costs.value = null;
    error.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    previewPending.value = false;
  }
}
async function persist() {
  saving.value = true;
  try {
    emit('created', await $fetch<PrintJobDto>('/api/prints', { method: 'POST', body: payload() }));
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    saving.value = false;
  }
}
watch(
  () => form.printerId,
  () => {
    if (hydrating) return;
    Object.assign(form, defaultsForPrinter());
    form.plates.forEach((plate) => Object.assign(plate, defaultsForPrinter()));
  },
);
watch(
  form,
  () => {
    if (hydrating) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(preview, 300);
  },
  { deep: true },
);
onMounted(() =>
  load().catch((reason) => {
    error.value = reason instanceof Error ? reason.message : String(reason);
    loading.value = false;
  }),
);
</script>
