import { bookPrintStock } from './spoolman';
import type { PrintJobDto } from '#shared/types/prints';
import { componentSchema } from '#shared/schemas/master-data';
import { summarizePrints, emptyPrintSummary } from '#shared/domain/print-summary';
import { calculatePrintFinancials } from '#shared/domain/print-financials';
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { spoolBalance, StockDecimal } from './spools';
import { calculateActualPrintCost } from '#shared/domain/print-outcome';
import { printOutcomeSchema, printOutcomeCorrectionSchema } from '#shared/schemas/print-outcomes';
import type { PrintCalculationResult } from '#shared/domain/print-calculation';
import type { Prisma } from '../../prisma/generated/client/client';
import { calculatePrintCost, PRINT_CALCULATION_VERSION } from '#shared/domain/print-calculation';
import type { PrintDraftInput, PrintResourceInput, PrintWhere, PrintWhereLeaf } from '#shared/schemas/prints';
import {
  printPlateStatusSchema,
  printPlateStatusUpdateSchema,
  printResourceModeSchema,
  printStatusSchema,
  printDraftSchema,
  printListQuerySchema,
  printWorkflowUpdateSchema,
} from '#shared/schemas/prints';
import { canonicalDecimal } from '#shared/utils/decimal';
import { db } from '../utils/db';
import { apiError } from '../utils/http';
import { spoolManagementEnabled } from '../utils/spool-management';
import { parseBody } from '../utils/validation';
import { requireFeature } from '../utils/features';

type Transaction = Prisma.TransactionClient;
type PrintDraftCommon = Pick<
  PrintDraftInput,
  'name' | 'quantity' | 'salesValue' | 'seriesId' | 'customerId' | 'printerId' | 'notes'
>;
type FlatPrintDraft = PrintDraftCommon & PrintResourceInput;
const printInclude = {
  bambuLink: true,
  customer: true,
  printer: true,
  componentUsages: { orderBy: { createdAt: 'asc' as const } },
  filamentUsages: { orderBy: { createdAt: 'asc' as const } },
  plates: { orderBy: { position: 'asc' as const } },
  snapshot: true,
  series: true,
  repeatOf: { select: { id: true, name: true } },
  repeats: { select: { id: true, name: true } },
  outcome: { include: { corrections: { orderBy: { revision: 'desc' as const }, take: 20 } } },
  retryOf: { select: { id: true, name: true } },
  retries: { select: { id: true, name: true } },
};
type PrintWithSnapshot = Prisma.PrintJobGetPayload<{ include: typeof printInclude }>;

function printDto(value: PrintWithSnapshot): PrintJobDto {
  const exact = value.snapshot?.calculationJson
    ? (JSON.parse(value.snapshot.calculationJson) as PrintCalculationResult)
    : null;
  const componentUsageDto = (entry: PrintWithSnapshot['componentUsages'][number]) => ({
    id: entry.id,
    plateId: entry.plateId,
    componentId: entry.componentId,
    type: componentSchema.shape.type.parse(entry.componentType),
    name: entry.componentName,
    purchasePrice: canonicalDecimal(entry.purchasePrice.toString()),
    expectedLifetimeHours: canonicalDecimal(entry.expectedLifetimeHours.toString()),
    hourlyRate: canonicalDecimal(entry.hourlyRate.toString()),
    appliedDurationSeconds: entry.appliedDurationSeconds,
    lineCost: canonicalDecimal(entry.lineCost.toString()),
  });
  const filamentUsageDto = (entry: PrintWithSnapshot['filamentUsages'][number]) => ({
    id: entry.id,
    plateId: entry.plateId,
    filamentId: entry.filamentId,
    spoolId: entry.spoolId,
    spoolCode: entry.spoolCode,
    name: entry.filamentName,
    manufacturer: entry.manufacturer,
    material: entry.material,
    purchasePrice: canonicalDecimal(entry.purchasePrice.toString()),
    netWeightGrams: canonicalDecimal(entry.netWeightGrams.toString()),
    costPerGram: canonicalDecimal(entry.costPerGram.toString()),
    usedGrams: canonicalDecimal(entry.usedGrams.toString()),
    lineCost: canonicalDecimal(entry.lineCost.toString()),
  });
  const history = value.outcome
    ? [{ ...value.outcome, revision: 1 }, ...[...value.outcome.corrections].reverse()].map((entry) => ({
        ...printOutcomeSchema.parse(JSON.parse(entry.inputSnapshot)),
        revision: entry.revision,
        recordedAt: entry.recordedAt.toISOString(),
        costs: JSON.parse(entry.costSnapshot) as PrintCalculationResult,
      }))
    : [];
  return {
    id: value.id,
    resourceMode: printResourceModeSchema.parse(value.resourceMode),
    plates: value.plates.map((plate) => ({
      id: plate.id,
      name: plate.name,
      position: plate.position,
      status: printPlateStatusSchema.parse(plate.status),
      totalDurationSeconds: plate.totalDurationSeconds,
      totalCost: plate.totalCost === null ? null : canonicalDecimal(plate.totalCost.toString()),
      componentUsages: value.componentUsages
        .filter((entry) => entry.plateId === plate.id)
        .map(componentUsageDto),
      filamentUsages: value.filamentUsages
        .filter((entry) => entry.plateId === plate.id)
        .map(filamentUsageDto),
    })),
    seriesId: value.seriesId,
    series: value.series
      ? {
          id: value.series.id,
          name: value.series.name,
          archivedAt: value.series.archivedAt?.toISOString() ?? null,
        }
      : null,
    repeatOf: value.repeatOf,
    repeats: value.repeats,
    retryOf: value.retryOf,
    retries: value.retries,
    outcome: history.length ? { ...history.at(-1)!, history } : null,
    salesValue: value.snapshot?.salesValue ?? value.salesValue,
    financials: calculatePrintFinancials(
      value.snapshot?.salesValue ?? value.salesValue,
      exact?.totalCost ?? value.totalCost.toString(),
      value.quantity,
      history.at(-1),
    ),
    name: value.name,
    quantity: value.quantity,
    customer: value.customer ? { id: value.customer.id, name: value.customer.name } : null,
    customerId: value.customerId,
    printer: { id: value.printer.id, name: value.printer.name },
    printerId: value.printerId,
    status: printStatusSchema.parse(value.status),
    notes: value.notes,
    totalDurationSeconds: value.totalDurationSeconds,
    formulaVersion: value.formulaVersion,
    currency: value.currency,
    totalCost: exact?.totalCost ?? canonicalDecimal(value.totalCost.toString()),
    costPerUnit: canonicalDecimal((value.snapshot?.costPerUnit ?? value.totalCost).toString()),
    completedAt: value.completedAt?.toISOString() ?? null,
    paidAt: value.paidAt?.toISOString() ?? null,
    archivedAt: value.archivedAt?.toISOString() ?? null,
    createdAt: value.createdAt.toISOString(),
    updatedAt: value.updatedAt.toISOString(),
    componentUsages: value.componentUsages.map(componentUsageDto),
    filamentUsages: value.filamentUsages.map(filamentUsageDto),
    snapshot: value.snapshot && {
      salesValue: value.snapshot.salesValue,
      quantity: value.snapshot.quantity,
      costPerUnit: canonicalDecimal((value.snapshot.costPerUnit ?? value.snapshot.totalCost).toString()),
      electricityPricePerKwh: canonicalDecimal(value.snapshot.electricityPricePerKwh.toString()),
      printerName: value.snapshot.printerName,
      printerPurchasePrice: canonicalDecimal(value.snapshot.printerPurchasePrice.toString()),
      printerExpectedLifetimeHours: canonicalDecimal(value.snapshot.printerExpectedLifetimeHours.toString()),
      printerHourlyRate:
        exact?.lines.find((line) => line.category === 'printer')?.unitRate ??
        canonicalDecimal(value.snapshot.printerHourlyRate.toString()),
      printerPowerWatts: value.snapshot.printerPowerWatts,
      printerCost: exact?.printerCost ?? canonicalDecimal(value.snapshot.printerCost.toString()),
      componentCost: exact?.componentCost ?? canonicalDecimal(value.snapshot.componentCost.toString()),
      filamentCost: exact?.filamentCost ?? canonicalDecimal(value.snapshot.filamentCost.toString()),
      electricityCost: exact?.electricityCost ?? canonicalDecimal(value.snapshot.electricityCost.toString()),
      totalCost: exact?.totalCost ?? canonicalDecimal(value.snapshot.totalCost.toString()),
      currency: value.snapshot.currency,
      formulaVersion: value.snapshot.formulaVersion,
      calculatedAt: value.snapshot.calculatedAt.toISOString(),
    },
  };
}

async function resolveResourceCalculation(
  transaction: Transaction,
  input: FlatPrintDraft,
  allowedDisabledSeriesId?: string | null,
) {
  const settings = await transaction.appSettings.findUniqueOrThrow({ where: { id: 1 } });
  if (input.seriesId && !settings.printSeriesEnabled && input.seriesId !== allowedDisabledSeriesId)
    apiError(409, 'PRINT_SERIES_DISABLED', 'errors.printSeriesDisabled');
  if (input.seriesId) {
    const series = await transaction.printSeries.findFirst({
      where: { id: input.seriesId, archivedAt: null },
    });
    if (!series) apiError(422, 'INVALID_SERIES', 'errors.invalidSeries');
    if (series.customerId) {
      if (input.customerId && input.customerId !== series.customerId)
        apiError(409, 'SERIES_CUSTOMER_CONFLICT', 'errors.seriesCustomerConflict');
      input.customerId = series.customerId;
    }
  }
  const componentIds = [
    input.buildPlateId,
    ...input.hotends.map((entry) => entry.componentId),
    ...input.otherComponentIds,
  ];
  const filamentIds = [...new Set(input.filaments.map((entry) => entry.filamentId))];
  if (new Set(componentIds).size !== componentIds.length)
    apiError(422, 'DUPLICATE_COMPONENT', 'errors.duplicateComponent');

  const [printer, components, filaments, customer] = await Promise.all([
    transaction.printer.findFirst({ where: { id: input.printerId, archivedAt: null } }),
    transaction.component.findMany({
      where: { id: { in: componentIds }, archivedAt: null },
      include: { printers: true },
    }),
    transaction.filament.findMany({
      where: { id: { in: filamentIds }, archivedAt: null },
      include: { manufacturer: true },
    }),
    input.customerId
      ? transaction.customer.findFirst({ where: { id: input.customerId, archivedAt: null } })
      : Promise.resolve(null),
  ]);
  if (!printer) apiError(422, 'INVALID_PRINTER', 'errors.invalidPrinter');
  if (input.customerId && !customer) apiError(422, 'INVALID_CUSTOMER', 'errors.invalidCustomer');
  if (components.length !== componentIds.length)
    apiError(422, 'INVALID_COMPONENT', 'errors.invalidComponent');
  if (filaments.length !== filamentIds.length) apiError(422, 'INVALID_FILAMENT', 'errors.invalidFilament');

  const spools = settings.spoolManagementEnabled
    ? await transaction.spool.findMany({
        where: { filamentId: { in: filamentIds }, archivedAt: null },
      })
    : [];
  if (settings.spoolManagementEnabled) {
    for (const line of input.filaments) {
      const candidates = spools.filter(
        (spool) => spool.filamentId === line.filamentId && (!line.spoolId || spool.id === line.spoolId),
      );
      const balance = candidates.length === 1 ? await spoolBalance(transaction, candidates[0]!.id) : null;
      if (
        candidates.length !== 1 ||
        ['ARCHIVED', 'MISSING'].includes(candidates[0]!.remoteState ?? '') ||
        (balance !== null && new Decimal(balance).lte(0))
      )
        apiError(422, 'INVALID_SPOOL', 'errors.invalidSpool');
      line.spoolId = candidates[0]!.id;
    }
    if (new Set(input.filaments.map((line) => line.spoolId)).size !== input.filaments.length)
      apiError(422, 'DUPLICATE_FILAMENT', 'errors.duplicateFilament');
  } else {
    for (const line of input.filaments) line.spoolId = undefined;
    if (new Set(input.filaments.map((line) => line.filamentId)).size !== input.filaments.length)
      apiError(422, 'DUPLICATE_FILAMENT', 'errors.duplicateFilament');
  }
  const spoolMap = new Map(spools.map((spool) => [spool.id, spool]));
  const componentMap = new Map(components.map((entry) => [entry.id, entry]));
  const filamentMap = new Map(filaments.map((entry) => [entry.id, entry]));
  const buildPlate = componentMap.get(input.buildPlateId)!;
  if (buildPlate.type !== 'BUILD_PLATE') apiError(422, 'INVALID_BUILD_PLATE', 'errors.invalidBuildPlate');
  for (const hotend of input.hotends) {
    if (componentMap.get(hotend.componentId)?.type !== 'HOTEND')
      apiError(422, 'INVALID_HOTEND', 'errors.invalidHotend');
  }
  for (const id of input.otherComponentIds) {
    if (componentMap.get(id)?.type !== 'OTHER') apiError(422, 'INVALID_COMPONENT', 'errors.invalidComponent');
  }
  for (const component of components) {
    if (!component.printers.some((entry) => entry.printerId === printer.id))
      apiError(422, 'INCOMPATIBLE_COMPONENT', 'errors.incompatibleComponent');
  }

  const result = calculatePrintCost({
    quantity: input.quantity,
    printer: {
      id: printer.id,
      name: printer.name,
      purchasePrice: printer.purchasePrice.toString(),
      expectedLifetimeHours: printer.expectedLifetimeHours.toString(),
      averagePowerWatts: printer.averagePowerWatts,
    },
    buildPlate: {
      id: buildPlate.id,
      name: buildPlate.name,
      purchasePrice: buildPlate.purchasePrice.toString(),
      expectedLifetimeHours: buildPlate.expectedLifetimeHours.toString(),
    },
    hotends: input.hotends.map((entry) => {
      const source = componentMap.get(entry.componentId)!;
      return {
        id: source.id,
        name: source.name,
        purchasePrice: source.purchasePrice.toString(),
        expectedLifetimeHours: source.expectedLifetimeHours.toString(),
        durationSeconds: entry.durationSeconds,
      };
    }),
    otherComponents: input.otherComponentIds.map((id) => {
      const source = componentMap.get(id)!;
      return {
        id: source.id,
        name: source.name,
        purchasePrice: source.purchasePrice.toString(),
        expectedLifetimeHours: source.expectedLifetimeHours.toString(),
      };
    }),
    filaments: input.filaments.map((entry) => {
      const source = filamentMap.get(entry.filamentId)!;
      const spool = entry.spoolId ? spoolMap.get(entry.spoolId) : undefined;
      return {
        id: spool?.id ?? source.id,
        name: spool ? `${source.name} · ${spool.code}` : source.name,
        purchasePrice: (spool?.purchasePrice ?? source.purchasePrice).toString(),
        netWeightGrams: (spool?.initialNetWeightGrams ?? source.netWeightGrams).toString(),
        usedGrams: entry.usedGrams,
      };
    }),
    electricityPricePerKwh: settings.electricityPricePerKwh.toString(),
    currency: settings.currency,
  });
  return { settings, printer, componentMap, filamentMap, spoolMap, result };
}

function resourcePersistenceData(
  input: FlatPrintDraft,
  resolved: Awaited<ReturnType<typeof resolveResourceCalculation>>,
) {
  const { settings, printer, componentMap, filamentMap, spoolMap, result } = resolved;
  const lineMap = new Map(
    result.lines.filter((line) => line.sourceId !== 'electricity').map((line) => [line.sourceId, line]),
  );
  const componentInputs = [
    { id: input.buildPlateId, duration: result.totalDurationSeconds },
    ...input.hotends.map((entry) => ({ id: entry.componentId, duration: entry.durationSeconds })),
    ...input.otherComponentIds.map((id) => ({ id, duration: result.totalDurationSeconds })),
  ];
  return {
    job: {
      name: input.name,
      quantity: input.quantity,
      salesValue: input.salesValue,
      seriesId: input.seriesId,
      customerId: input.customerId,
      printerId: input.printerId,
      notes: input.notes,
      totalDurationSeconds: result.totalDurationSeconds,
      formulaVersion: result.calculationVersion,
      currency: result.currency,
      totalCost: result.totalCost,
    },
    components: componentInputs.map(({ id, duration }) => {
      const source = componentMap.get(id)!;
      const line = lineMap.get(id)!;
      return {
        componentId: id,
        componentType: source.type,
        componentName: source.name,
        purchasePrice: source.purchasePrice,
        expectedLifetimeHours: source.expectedLifetimeHours,
        hourlyRate: line.unitRate,
        appliedDurationSeconds: duration,
        lineCost: line.cost,
      };
    }),
    filaments: input.filaments.map((entry) => {
      const source = filamentMap.get(entry.filamentId)!;
      const spool = entry.spoolId ? spoolMap.get(entry.spoolId) : undefined;
      const line = lineMap.get(spool?.id ?? source.id)!;
      return {
        filamentId: source.id,
        spoolId: spool?.id ?? null,
        spoolCode: spool?.code ?? null,
        filamentName: source.name,
        manufacturer: source.manufacturer.name,
        material: source.material,
        purchasePrice: spool?.purchasePrice ?? source.purchasePrice,
        netWeightGrams: spool?.initialNetWeightGrams ?? source.netWeightGrams,
        costPerGram: line.unitRate,
        usedGrams: entry.usedGrams,
        lineCost: line.cost,
      };
    }),
    snapshot: {
      calculationJson: JSON.stringify(result),
      salesValue: input.salesValue,
      quantity: result.quantity,
      costPerUnit: result.costPerUnit,
      electricityPricePerKwh: settings.electricityPricePerKwh,
      printerName: printer.name,
      printerPurchasePrice: printer.purchasePrice,
      printerExpectedLifetimeHours: printer.expectedLifetimeHours,
      printerHourlyRate: result.lines.find((line) => line.category === 'printer')!.unitRate,
      printerPowerWatts: printer.averagePowerWatts,
      printerCost: result.printerCost,
      componentCost: result.componentCost,
      filamentCost: result.filamentCost,
      electricityCost: result.electricityCost,
      totalCost: result.totalCost,
      currency: result.currency,
      formulaVersion: result.calculationVersion,
      calculatedAt: new Date(),
    },
    result,
  };
}

async function resolveCalculation(
  transaction: Transaction,
  input: PrintDraftInput,
  allowedDisabledSeriesId?: string | null,
) {
  const common: PrintDraftCommon = {
    name: input.name,
    quantity: input.quantity,
    salesValue: input.salesValue,
    seriesId: input.seriesId,
    customerId: input.customerId,
    printerId: input.printerId,
    notes: input.notes,
  };
  const resources =
    input.resourceMode === 'GLOBAL'
      ? [{ name: null, value: input as PrintResourceInput }]
      : input.plates.map((plate) => ({ name: plate.name, value: plate }));
  const groups: Array<{
    name: string | null;
    input: FlatPrintDraft;
    resolved: Awaited<ReturnType<typeof resolveResourceCalculation>>;
  }> = [];
  for (const resource of resources) {
    const flat = { ...common, ...resource.value };
    groups.push({
      name: resource.name,
      input: flat,
      resolved: await resolveResourceCalculation(transaction, flat, allowedDisabledSeriesId),
    });
  }
  const sum = (key: 'printerCost' | 'componentCost' | 'filamentCost' | 'electricityCost' | 'totalCost') =>
    canonicalDecimal(groups.reduce((total, group) => total.plus(group.resolved.result[key]), new Decimal(0)));
  const totalDurationSeconds = groups.reduce(
    (total, group) => total + group.resolved.result.totalDurationSeconds,
    0,
  );
  const totalCost = sum('totalCost');
  const result: PrintCalculationResult = {
    quantity: input.quantity,
    costPerUnit: canonicalDecimal(new Decimal(totalCost).div(input.quantity)),
    calculationVersion: PRINT_CALCULATION_VERSION,
    currency: groups[0]!.resolved.result.currency,
    totalDurationSeconds,
    printerCost: sum('printerCost'),
    componentCost: sum('componentCost'),
    filamentCost: sum('filamentCost'),
    electricityCost: sum('electricityCost'),
    totalCost,
    lines: groups.flatMap((group) => group.resolved.result.lines),
    ...(input.resourceMode === 'PER_PLATE'
      ? {
          plates: groups.map((group) => ({
            name: group.name!,
            totalDurationSeconds: group.resolved.result.totalDurationSeconds,
            totalCost: group.resolved.result.totalCost,
            lines: group.resolved.result.lines,
          })),
        }
      : {}),
  };
  return { groups, result };
}

function persistenceData(input: PrintDraftInput, resolved: Awaited<ReturnType<typeof resolveCalculation>>) {
  const plateIds = input.plates.map(() => randomUUID());
  const resourceData = resolved.groups.map((group) => resourcePersistenceData(group.input, group.resolved));
  const first = resourceData[0]!;
  const components = resourceData.flatMap((data, index) =>
    data.components.map((entry) => ({
      ...entry,
      plateId: input.resourceMode === 'PER_PLATE' ? plateIds[index]! : null,
    })),
  );
  const filaments = resourceData.flatMap((data, index) =>
    data.filaments.map((entry) => ({
      ...entry,
      plateId: input.resourceMode === 'PER_PLATE' ? plateIds[index]! : null,
    })),
  );
  const result = resolved.result;
  return {
    job: {
      ...first.job,
      resourceMode: input.resourceMode,
      totalDurationSeconds: result.totalDurationSeconds,
      formulaVersion: result.calculationVersion,
      currency: result.currency,
      totalCost: result.totalCost,
    },
    plates: input.plates.map((plate, position) => ({
      id: plateIds[position]!,
      name: plate.name,
      position,
      status: 'PENDING',
      totalDurationSeconds:
        input.resourceMode === 'PER_PLATE'
          ? resolved.groups[position]!.resolved.result.totalDurationSeconds
          : null,
      totalCost:
        input.resourceMode === 'PER_PLATE' ? resolved.groups[position]!.resolved.result.totalCost : null,
    })),
    components,
    filaments,
    snapshot: {
      ...first.snapshot,
      calculationJson: JSON.stringify(result),
      quantity: result.quantity,
      costPerUnit: result.costPerUnit,
      printerCost: result.printerCost,
      componentCost: result.componentCost,
      filamentCost: result.filamentCost,
      electricityCost: result.electricityCost,
      totalCost: result.totalCost,
      currency: result.currency,
      formulaVersion: result.calculationVersion,
    },
    result,
  };
}

export async function previewPrint(input: unknown) {
  const parsed = parseBody(printDraftSchema, input);
  return db.$transaction(async (transaction) => {
    const { result } = await resolveCalculation(transaction, parsed, parsed.seriesId);
    return {
      ...result,
      financials: calculatePrintFinancials(parsed.salesValue, result.totalCost, result.quantity),
    };
  });
}

export async function createPrint(input: unknown, links: { retryOfId?: string; repeatOfId?: string } = {}) {
  const { retryOfId, repeatOfId } = links;
  const parsed = parseBody(printDraftSchema, input);
  return db.$transaction(async (transaction) => {
    if (retryOfId) {
      const source = await transaction.printJob.findFirst({
        where: { id: retryOfId, archivedAt: null, outcome: { status: 'FAILED' } },
      });
      if (!source) apiError(409, 'RETRY_NOT_ALLOWED', 'errors.retryNotAllowed');
    }
    if (
      repeatOfId &&
      !(await transaction.printJob.findFirst({ where: { id: repeatOfId, archivedAt: null, status: 'DONE' } }))
    )
      apiError(409, 'REPEAT_NOT_ALLOWED', 'errors.repeatNotAllowed');
    const data = persistenceData(parsed, await resolveCalculation(transaction, parsed));
    const print = await transaction.printJob.create({
      data: { ...data.job, retryOfId, repeatOfId, snapshot: { create: data.snapshot } },
    });
    await transaction.printPlate.createMany({
      data: data.plates.map((plate) => ({ ...plate, printJobId: print.id })),
    });
    await transaction.printComponentUsage.createMany({
      data: data.components.map((entry) => ({ ...entry, printJobId: print.id })),
    });
    await transaction.printFilamentUsage.createMany({
      data: data.filaments.map((entry) => ({ ...entry, printJobId: print.id })),
    });
    return printDto(
      await transaction.printJob.findUniqueOrThrow({ where: { id: print.id }, include: printInclude }),
    );
  });
}

export async function updatePrint(id: string, input: unknown) {
  const parsed = parseBody(printDraftSchema, input);
  return db.$transaction(async (transaction) => {
    const existing = await transaction.printJob.findUniqueOrThrow({ where: { id } });
    if (existing.status !== 'DRAFT') apiError(409, 'PRINT_IMMUTABLE', 'errors.printImmutable');
    const data = persistenceData(parsed, await resolveCalculation(transaction, parsed, existing.seriesId));
    await transaction.printComponentUsage.deleteMany({ where: { printJobId: id } });
    await transaction.printFilamentUsage.deleteMany({ where: { printJobId: id } });
    await transaction.printPlate.deleteMany({ where: { printJobId: id } });
    await transaction.printJob.update({
      where: { id },
      data: { ...data.job, snapshot: { update: data.snapshot } },
    });
    await transaction.printPlate.createMany({
      data: data.plates.map((plate) => ({ ...plate, printJobId: id })),
    });
    await transaction.printComponentUsage.createMany({
      data: data.components.map((entry) => ({ ...entry, printJobId: id })),
    });
    await transaction.printFilamentUsage.createMany({
      data: data.filaments.map((entry) => ({ ...entry, printJobId: id })),
    });
    return printDto(await transaction.printJob.findUniqueOrThrow({ where: { id }, include: printInclude }));
  });
}

function intentFromPrint(value: PrintWithSnapshot): PrintDraftInput {
  const resourceIntent = (
    componentUsages: PrintWithSnapshot['componentUsages'],
    filamentUsages: PrintWithSnapshot['filamentUsages'],
  ): PrintResourceInput => {
    const buildPlate = componentUsages.find((entry) => entry.componentType === 'BUILD_PLATE');
    if (!buildPlate) apiError(409, 'STALE_PRINT', 'errors.stalePrint');
    return {
      buildPlateId: buildPlate.componentId,
      hotends: componentUsages
        .filter((entry) => entry.componentType === 'HOTEND')
        .map((entry) => ({ componentId: entry.componentId, durationSeconds: entry.appliedDurationSeconds })),
      otherComponentIds: componentUsages
        .filter((entry) => entry.componentType === 'OTHER')
        .map((entry) => entry.componentId),
      filaments: filamentUsages.map((entry) => ({
        filamentId: entry.filamentId,
        spoolId: entry.spoolId ?? undefined,
        usedGrams: entry.usedGrams.toString(),
      })),
    };
  };
  const common = {
    name: value.name,
    quantity: value.quantity,
    salesValue: value.salesValue,
    seriesId: value.seriesId,
    customerId: value.customerId,
    printerId: value.printerId,
    notes: value.notes,
  };
  if (value.resourceMode === 'PER_PLATE')
    return {
      ...common,
      resourceMode: 'PER_PLATE',
      plates: value.plates.map((plate) => ({
        name: plate.name,
        ...resourceIntent(
          value.componentUsages.filter((entry) => entry.plateId === plate.id),
          value.filamentUsages.filter((entry) => entry.plateId === plate.id),
        ),
      })),
    };
  return {
    ...common,
    resourceMode: 'GLOBAL',
    plates: value.plates.map((plate) => ({ name: plate.name })),
    ...resourceIntent(
      value.componentUsages.filter((entry) => entry.plateId === null),
      value.filamentUsages.filter((entry) => entry.plateId === null),
    ),
  };
}

export async function completePrint(id: string) {
  return updatePrintWorkflow(id, { status: 'DONE' });
}

export async function updatePrintWorkflow(id: string, input: unknown) {
  const parsed = parseBody(printWorkflowUpdateSchema, input);
  return db.$transaction(async (transaction) => {
    const existing = await transaction.printJob.findUniqueOrThrow({ where: { id }, include: printInclude });
    const status = parsed.status ?? existing.status;
    if (status === 'DRAFT' && existing.status !== 'DRAFT')
      apiError(409, 'PRINT_IMMUTABLE', 'errors.printImmutable');

    const paymentData =
      parsed.paid === undefined ? {} : { paidAt: parsed.paid ? (existing.paidAt ?? new Date()) : null };
    const allPlatesComplete = existing.plates.every((plate) =>
      ['PRINTED', 'DISCARDED'].includes(plate.status),
    );
    if (status === 'SHIPPED' && !allPlatesComplete)
      apiError(409, 'PLATES_INCOMPLETE', 'errors.platesIncomplete');
    if (
      status === 'DONE' &&
      existing.status !== 'SHIPPED' &&
      existing.status !== 'DONE' &&
      existing.plates.length > 1
    )
      apiError(409, 'PRINT_NOT_SHIPPED', 'errors.printNotShipped');
    if (
      existing.status === 'DRAFT' &&
      !['DRAFT', 'PRINTING'].includes(status) &&
      !(status === 'DONE' && existing.plates.length === 1)
    )
      apiError(409, 'INVALID_PRINT_TRANSITION', 'errors.invalidPrintTransition');
    if (status === 'PRINTED' && existing.plates.length > 1 && !allPlatesComplete)
      apiError(409, 'PLATES_INCOMPLETE', 'errors.platesIncomplete');

    if (existing.plates.length === 1 && status !== existing.status) {
      const plateStatus =
        status === 'PRINTING' ? 'PRINTING' : ['PRINTED', 'DONE'].includes(status) ? 'PRINTED' : null;
      if (plateStatus)
        await transaction.printPlate.update({
          where: { id: existing.plates[0]!.id },
          data: { status: plateStatus },
        });
    }
    const updated = await transaction.printJob.update({
      where: { id },
      data: {
        status,
        ...(status === 'DONE' && !existing.completedAt ? { completedAt: new Date() } : {}),
        ...paymentData,
      },
      include: printInclude,
    });
    await refreshSeriesProgress(transaction, existing.seriesId);
    return printDto(updated);
  });
}

export async function updatePrintPlateStatus(printId: string, plateId: string, input: unknown) {
  const parsed = parseBody(printPlateStatusUpdateSchema, input);
  return db.$transaction(async (transaction) => {
    const existing = await transaction.printJob.findUniqueOrThrow({
      where: { id: printId },
      include: printInclude,
    });
    if (['SHIPPED', 'DONE'].includes(existing.status))
      apiError(409, 'PLATE_STATUS_LOCKED', 'errors.plateStatusLocked');
    if (!existing.plates.some((plate) => plate.id === plateId))
      apiError(404, 'PLATE_NOT_FOUND', 'errors.plateNotFound');
    await transaction.printPlate.update({ where: { id: plateId }, data: { status: parsed.status } });
    const statuses = existing.plates.map((plate) => (plate.id === plateId ? parsed.status : plate.status));
    const allComplete = statuses.every((status) => ['PRINTED', 'DISCARDED'].includes(status));
    const allPending = statuses.every((status) => status === 'PENDING');
    const status = allComplete ? 'PRINTED' : existing.status === 'DRAFT' && allPending ? 'DRAFT' : 'PRINTING';
    await transaction.printJob.update({ where: { id: printId }, data: { status } });
    return printDto(
      await transaction.printJob.findUniqueOrThrow({ where: { id: printId }, include: printInclude }),
    );
  });
}

export async function duplicatePrint(id: string, relationship: 'copy' | 'retry' | 'repeat' = 'copy') {
  const existing = await db.printJob.findUniqueOrThrow({ where: { id }, include: printInclude });
  const input = intentFromPrint(existing);
  const features = await db.appSettings.findUniqueOrThrow({
    where: { id: 1 },
    select: { printSeriesEnabled: true },
  });
  if (!features.printSeriesEnabled || existing.series?.archivedAt) input.seriesId = null;
  return createPrint(
    { ...input, salesValue: null, name: `${input.name} (copy)` },
    {
      retryOfId: relationship === 'retry' ? id : undefined,
      repeatOfId: relationship === 'repeat' ? id : undefined,
    },
  );
}

export async function archivePrint(id: string, archived: boolean) {
  return db.$transaction(async (transaction) => {
    const print = await transaction.printJob.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
      include: printInclude,
    });
    await refreshSeriesProgress(transaction, print.seriesId);
    return printDto(print);
  });
}

export async function getPrint(id: string) {
  return printDto(await db.printJob.findUniqueOrThrow({ where: { id }, include: printInclude }));
}

type ParsedPrintList = ReturnType<typeof printListQuerySchema.parse>;

function activityDateRange(range: { gte?: Date; lte?: Date }): Prisma.PrintJobWhereInput {
  return { OR: [{ completedAt: range }, { completedAt: null, createdAt: range }] };
}

function outcomeCondition(values: Array<'PENDING' | 'SUCCESS' | 'FAILED'>): Prisma.PrintJobWhereInput {
  const recorded = values.filter((value): value is 'SUCCESS' | 'FAILED' => value !== 'PENDING');
  const conditions: Prisma.PrintJobWhereInput[] = [];
  if (values.includes('PENDING')) conditions.push({ status: 'DONE', outcome: null });
  if (recorded.length) conditions.push({ outcome: { status: { in: recorded } } });
  return conditions.length === 1 ? conditions[0]! : { OR: conditions };
}

export function compilePrintWhere(where: NonNullable<ParsedPrintList['where']>): Prisma.PrintJobWhereInput {
  const compileLeaf = (leaf: PrintWhereLeaf): Prisma.PrintJobWhereInput => {
    if ('status' in leaf) return { status: leaf.status };
    if ('outcome' in leaf) {
      const [operator, values] =
        'in' in leaf.outcome ? (['in', leaf.outcome.in] as const) : (['notIn', leaf.outcome.notIn] as const);
      const condition = outcomeCondition(values);
      return operator === 'in' ? condition : { NOT: condition };
    }
    if ('printerId' in leaf) return { printerId: leaf.printerId };
    if ('customerId' in leaf) return { customerId: leaf.customerId };
    if ('seriesId' in leaf) return { seriesId: leaf.seriesId };
    if ('archived' in leaf) return { archivedAt: leaf.archived ? { not: null } : null };
    if ('dateFrom' in leaf) return activityDateRange({ gte: new Date(`${leaf.dateFrom.gte}T00:00:00.000Z`) });
    if ('dateTo' in leaf) return activityDateRange({ lte: new Date(`${leaf.dateTo.lte}T23:59:59.999Z`) });
    return {};
  };

  if ('AND' in where) return { AND: where.AND.map(compileLeaf) };
  if ('OR' in where) return { OR: where.OR.map(compileLeaf) };
  return compileLeaf(where);
}

function filtersBySeries(where: PrintWhere): boolean {
  if ('seriesId' in where) return true;
  if ('AND' in where) return where.AND.some((leaf) => 'seriesId' in leaf);
  if ('OR' in where) return where.OR.some((leaf) => 'seriesId' in leaf);
  return false;
}

function printFilter(input: ParsedPrintList) {
  const conditions: Prisma.PrintJobWhereInput[] = [];
  if (!input.includeArchived) conditions.push({ archivedAt: null });
  if (input.status) conditions.push({ status: input.status });
  if (input.customerId) conditions.push({ customerId: input.customerId });
  if (input.printerId) conditions.push({ printerId: input.printerId });
  if (input.seriesId) conditions.push({ seriesId: input.seriesId });
  if (input.outcome) conditions.push(outcomeCondition([input.outcome]));
  if (input.search)
    conditions.push({
      OR: [
        { name: { contains: input.search } },
        { customer: { name: { contains: input.search } } },
        { printer: { name: { contains: input.search } } },
      ],
    });
  if (input.dateFrom || input.dateTo)
    conditions.push(
      activityDateRange({
        ...(input.dateFrom ? { gte: new Date(`${input.dateFrom}T00:00:00.000Z`) } : {}),
        ...(input.dateTo ? { lte: new Date(`${input.dateTo}T23:59:59.999Z`) } : {}),
      }),
    );
  if (input.where) conditions.push(compilePrintWhere(input.where));
  return conditions.length ? { AND: conditions } : {};
}

export async function listPrints(query: Record<string, unknown>, transaction?: Transaction) {
  const input = parseBody(printListQuerySchema, query);
  if (input.seriesId || (input.where && filtersBySeries(input.where)))
    await requireFeature('printSeriesEnabled', transaction ?? db);
  const where = printFilter(input);
  const run = async (client: Transaction) => {
    const [items, total] = await Promise.all([
      client.printJob.findMany({
        where,
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
        orderBy: { updatedAt: 'desc' },
        include: printInclude,
      }),
      client.printJob.count({ where }),
    ]);
    return { items: items.map(printDto), total, page: input.page, pageSize: input.pageSize };
  };
  return transaction ? run(transaction) : db.$transaction(run);
}

export async function assertUnreferenced(
  resource: 'customers' | 'printers' | 'manufacturers' | 'components' | 'filaments',
  id: string,
) {
  let count: number;
  if (resource === 'customers')
    count =
      (await db.printJob.count({ where: { customerId: id } })) +
      (await db.printSeries.count({ where: { customerId: id } }));
  else if (resource === 'printers') count = await db.printJob.count({ where: { printerId: id } });
  else if (resource === 'manufacturers')
    count =
      (await db.printer.count({ where: { manufacturerId: id } })) +
      (await db.component.count({ where: { manufacturerId: id } })) +
      (await db.filament.count({ where: { manufacturerId: id } }));
  else if (resource === 'components')
    count = await db.printComponentUsage.count({ where: { componentId: id } });
  else
    count =
      (await db.printFilamentUsage.count({ where: { filamentId: id } })) +
      (await db.spool.count({ where: { filamentId: id } }));
  if (count) apiError(409, 'RESOURCE_REFERENCED', 'errors.resourceReferenced');
}

export async function recordPrintOutcome(id: string, input: unknown, externalAlreadyTracked = false) {
  const parsed = parseBody(printOutcomeSchema, input);
  parsed.filaments.sort((a, b) => a.usageId.localeCompare(b.usageId));
  return db.$transaction(async (transaction) => {
    const existing = await transaction.printJob.findUniqueOrThrow({ where: { id }, include: printInclude });
    if (existing.status !== 'DONE' || existing.archivedAt || !existing.snapshot)
      apiError(409, 'OUTCOME_NOT_ALLOWED', 'errors.outcomeNotAllowed');
    const inputSnapshot = JSON.stringify(parsed);
    if (existing.outcome) {
      if (existing.outcome.inputSnapshot !== inputSnapshot)
        apiError(409, 'OUTCOME_IMMUTABLE', 'errors.outcomeImmutable');
      return printDto(existing);
    }
    const source = printDto(existing);
    if (
      parsed.filaments.length !== source.filamentUsages.length ||
      parsed.filaments.some((line) => !source.filamentUsages.some((usage) => usage.id === line.usageId))
    )
      apiError(422, 'INVALID_ACTUAL_USAGE', 'errors.invalidActualUsage');
    const costs = calculateActualPrintCost({ ...source, snapshot: source.snapshot! }, parsed);
    const stockEnabled = await spoolManagementEnabled(transaction);
    await transaction.printOutcome.create({
      data: {
        printJobId: id,
        status: parsed.status,
        durationSeconds: parsed.durationSeconds,
        failureReason: parsed.failureReason,
        note: parsed.note,
        inputSnapshot,
        costSnapshot: JSON.stringify(costs),
        stockTracked: stockEnabled,
      },
    });
    if (stockEnabled)
      for (const usage of existing.filamentUsages) {
        if (!usage.spoolId) continue;
        const grams = parsed.filaments.find((line) => line.usageId === usage.id)!.usedGrams;
        await bookPrintStock(
          transaction,
          {
            spoolId: usage.spoolId,
            kind: 'PRINT',
            grams: new Decimal(grams).negated().toFixed(),
            printUsageId: usage.id,
            operationKey: `outcome:${id}:${usage.id}`,
          },
          externalAlreadyTracked,
        );
      }
    if (externalAlreadyTracked && existing.bambuLink)
      await transaction.bambuPrintLink.update({
        where: { id: existing.bambuLink.id },
        data: { importedAt: new Date(), importedJson: inputSnapshot },
      });
    await refreshSeriesProgress(transaction, existing.seriesId);
    return printDto(await transaction.printJob.findUniqueOrThrow({ where: { id }, include: printInclude }));
  });
}

export async function correctPrintOutcome(id: string, input: unknown) {
  const { operationKey, expectedRevision, ...parsed } = parseBody(printOutcomeCorrectionSchema, input);
  parsed.filaments.sort((a, b) => a.usageId.localeCompare(b.usageId));
  return db.$transaction(async (transaction) => {
    const existing = await transaction.printJob.findUniqueOrThrow({ where: { id }, include: printInclude });
    if (existing.status !== 'DONE' || existing.archivedAt || !existing.outcome || !existing.snapshot)
      apiError(409, 'OUTCOME_NOT_ALLOWED', 'errors.outcomeNotAllowed');
    const source = printDto(existing);
    const inputSnapshot = JSON.stringify(parsed);
    const previousOperation = await transaction.printOutcomeCorrection.findUnique({
      where: { operationKey },
    });
    if (previousOperation) {
      if (
        previousOperation.outcomeId !== existing.outcome.id ||
        previousOperation.inputSnapshot !== inputSnapshot ||
        previousOperation.revision !== expectedRevision + 1
      )
        apiError(409, 'STOCK_OPERATION_CONFLICT', 'errors.stockOperationConflict');
      return source;
    }
    if (source.outcome!.revision !== expectedRevision)
      apiError(409, 'OUTCOME_REVISION_CONFLICT', 'errors.outcomeRevisionConflict');
    if (
      parsed.filaments.length !== source.filamentUsages.length ||
      parsed.filaments.some((line) => !source.filamentUsages.some((usage) => usage.id === line.usageId))
    )
      apiError(422, 'INVALID_ACTUAL_USAGE', 'errors.invalidActualUsage');
    const costs = calculateActualPrintCost({ ...source, snapshot: source.snapshot! }, parsed);
    const stockEnabled = await spoolManagementEnabled(transaction);
    await transaction.printOutcomeCorrection.create({
      data: {
        outcomeId: existing.outcome.id,
        revision: expectedRevision + 1,
        operationKey,
        inputSnapshot,
        costSnapshot: JSON.stringify(costs),
      },
    });
    if (stockEnabled && existing.outcome.stockTracked)
      for (const usage of existing.filamentUsages) {
        if (!usage.spoolId) continue;
        const previousGrams = source.outcome!.filaments.find((line) => line.usageId === usage.id)!.usedGrams;
        const currentGrams = parsed.filaments.find((line) => line.usageId === usage.id)!.usedGrams;
        const delta = new StockDecimal(previousGrams).minus(currentGrams);
        if (!delta.isZero())
          await bookPrintStock(
            transaction,
            {
              spoolId: usage.spoolId,
              kind: 'CORRECTION',
              grams: delta.toFixed(),
              note: parsed.note,
              printUsageId: usage.id,
              operationKey: `correction:${operationKey}:${usage.id}`,
            },
            !!existing.bambuLink?.importedAt,
          );
      }
    await transaction.printOutcome.update({
      where: { id: existing.outcome.id },
      data: {
        status: parsed.status,
        durationSeconds: parsed.durationSeconds,
        note: parsed.note,
        failureReason: parsed.failureReason,
        ...(!stockEnabled ? { stockTracked: false } : {}),
      },
    });
    await refreshSeriesProgress(transaction, existing.seriesId);
    return printDto(await transaction.printJob.findUniqueOrThrow({ where: { id }, include: printInclude }));
  });
}

export async function aggregatePrints(query: Record<string, unknown>, transaction?: Transaction) {
  const input = parseBody(printListQuerySchema, query);
  const run = async (transaction: Transaction) => {
    let summary = emptyPrintSummary();
    let cursor: string | undefined;
    for (;;) {
      const rows = await transaction.printJob.findMany({
        where: printFilter(input),
        include: printInclude,
        orderBy: { id: 'asc' },
        take: 100,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      summary = summarizePrints(rows.map(printDto), summary);
      if (rows.length < 100) return summary;
      cursor = rows.at(-1)!.id;
    }
  };
  return transaction ? run(transaction) : db.$transaction(run);
}

export async function refreshSeriesProgress(transaction: Transaction, seriesId: string | null) {
  if (!seriesId) return;
  const series = await transaction.printSeries.findUniqueOrThrow({ where: { id: seriesId } });
  if (!series.autoComplete || series.targetQuantity === null) return;
  const quantity = await transaction.printJob.aggregate({
    where: { seriesId, status: 'DONE', archivedAt: null, outcome: { status: 'SUCCESS' } },
    _sum: { quantity: true },
  });
  await transaction.printSeries.update({
    where: { id: seriesId },
    data: { status: (quantity._sum.quantity ?? 0) >= series.targetQuantity ? 'COMPLETED' : 'OPEN' },
  });
}
