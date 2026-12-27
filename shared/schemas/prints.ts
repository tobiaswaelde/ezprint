import { decimalSchema } from './master-data';
import { canonicalDecimal } from '../utils/decimal';
import Decimal from 'decimal.js';
import { z } from 'zod';

export const printStatuses = ['DRAFT', 'PRINTING', 'PRINTED', 'SHIPPED', 'DONE'] as const;
export const printStatusSchema = z.enum(printStatuses);
export type PrintStatus = z.output<typeof printStatusSchema>;
export const printPlateStatuses = ['PENDING', 'PRINTING', 'PRINTED', 'DISCARDED'] as const;
export const printPlateStatusSchema = z.enum(printPlateStatuses);
export type PrintPlateStatus = z.output<typeof printPlateStatusSchema>;
export const printResourceModes = ['GLOBAL', 'PER_PLATE'] as const;
export const printResourceModeSchema = z.enum(printResourceModes);
export type PrintResourceMode = z.output<typeof printResourceModeSchema>;

const filterIdSchema = z.string().trim().min(1).max(200);
const setOperator = <T extends z.ZodType>(value: T) =>
  z.union([
    z.object({ in: z.array(value).min(1).max(100) }).strict(),
    z.object({ notIn: z.array(value).min(1).max(100) }).strict(),
  ]);
export const printWhereLeafSchema = z.union([
  z.object({ status: setOperator(printStatusSchema) }).strict(),
  z.object({ outcome: setOperator(z.enum(['PENDING', 'SUCCESS', 'FAILED'])) }).strict(),
  z.object({ printerId: setOperator(filterIdSchema) }).strict(),
  z.object({ customerId: setOperator(filterIdSchema) }).strict(),
  z.object({ seriesId: setOperator(filterIdSchema) }).strict(),
  z.object({ archived: z.boolean() }).strict(),
  z.object({ dateFrom: z.object({ gte: z.iso.date() }).strict() }).strict(),
  z.object({ dateTo: z.object({ lte: z.iso.date() }).strict() }).strict(),
]);
export const printWhereSchema = z.union([
  printWhereLeafSchema,
  z.object({ AND: z.array(printWhereLeafSchema).min(1).max(20) }).strict(),
  z.object({ OR: z.array(printWhereLeafSchema).min(1).max(20) }).strict(),
]);
export type PrintWhere = z.output<typeof printWhereSchema>;
export type PrintWhereLeaf = z.output<typeof printWhereLeafSchema>;

const printWhereQuerySchema = z
  .union([z.string().max(10_000), printWhereSchema])
  .transform((value, context) => {
    if (typeof value !== 'string') return value;
    try {
      const parsed = printWhereSchema.safeParse(JSON.parse(value));
      if (parsed.success) return parsed.data;
    } catch {
      // Report the same stable validation issue for invalid JSON and invalid filter structures.
    }
    context.addIssue({ code: 'custom', message: 'Invalid Query Kit where filter' });
    return z.NEVER;
  });

export const printQuantitySchema = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .transform(Number)
  .pipe(z.number().int().min(1).max(1000000))
  .default(1);

export const salesValueSchema = z.preprocess(
  (value) => (value === '' ? null : value),
  decimalSchema()
    .nullish()
    .transform((value) => (value == null ? null : canonicalDecimal(value))),
);

const positiveDecimal = z
  .union([z.string(), z.number().finite()])
  .transform((value) => String(value).trim())
  .pipe(z.string().regex(/^\d+(?:\.\d+)?$/))
  .refine((value) => new Decimal(value).greaterThan(0));

export const printDurationFormSchema = z
  .object({
    componentId: z.string().min(1),
    hours: z.coerce.number().int().nonnegative(),
    minutes: z.coerce.number().int().min(0).max(59),
  })
  .refine((value) => value.hours > 0 || value.minutes > 0, {
    path: ['minutes'],
    message: 'Duration must be greater than zero',
  });

const printResourcesFormSchema = z.object({
  buildPlateId: z.string().min(1),
  hotends: z.array(printDurationFormSchema).min(1),
  otherComponentIds: z.array(z.string().min(1)).default([]),
  filaments: z
    .array(
      z.object({
        filamentId: z.string().min(1),
        spoolId: z.string().min(1).optional(),
        usedGrams: positiveDecimal,
      }),
    )
    .min(1),
});

const printPlateNameSchema = z.string().trim().min(1).max(200);
const uniquePlateNames = <T extends { name: string }[]>(plates: T) =>
  new Set(plates.map((plate) => plate.name.toLocaleLowerCase())).size === plates.length;

const printDraftFormBaseSchema = z.object({
  quantity: printQuantitySchema,
  salesValue: salesValueSchema,
  seriesId: z
    .string()
    .min(1)
    .nullish()
    .transform((value) => value || null),
  name: z.string().trim().min(1).max(200),
  customerId: z.string().min(1).nullable(),
  printerId: z.string().min(1),
  notes: z.string().trim().max(5000),
});

const modernPrintDraftFormSchema = z
  .discriminatedUnion('resourceMode', [
    printDraftFormBaseSchema.extend({
      resourceMode: z.literal('GLOBAL'),
      plates: z
        .array(z.object({ name: printPlateNameSchema }))
        .min(1)
        .max(100),
      ...printResourcesFormSchema.shape,
    }),
    printDraftFormBaseSchema.extend({
      resourceMode: z.literal('PER_PLATE'),
      plates: z
        .array(z.object({ name: printPlateNameSchema, ...printResourcesFormSchema.shape }))
        .min(1)
        .max(100),
    }),
  ])
  .refine((value) => uniquePlateNames(value.plates), {
    path: ['plates'],
    message: 'Plate names must be unique',
  });

export const printDraftFormSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || 'resourceMode' in value) return value;
  return { ...value, resourceMode: 'GLOBAL', plates: [{ name: 'Plate 1' }] };
}, modernPrintDraftFormSchema);

const printResourcesSchema = z.object({
  buildPlateId: z.string().min(1),
  hotends: z
    .array(z.object({ componentId: z.string().min(1), durationSeconds: z.coerce.number().int().positive() }))
    .min(1),
  otherComponentIds: z.array(z.string().min(1)).default([]),
  filaments: z
    .array(
      z.object({
        filamentId: z.string().min(1),
        spoolId: z.string().min(1).optional(),
        usedGrams: positiveDecimal,
      }),
    )
    .min(1),
});

const printDraftBaseSchema = z.object({
  quantity: printQuantitySchema,
  salesValue: salesValueSchema,
  seriesId: z
    .string()
    .min(1)
    .nullish()
    .transform((value) => value || null),
  name: z.string().trim().min(1).max(200),
  customerId: z
    .string()
    .min(1)
    .nullish()
    .transform((value) => value || null),
  printerId: z.string().min(1),
  notes: z
    .string()
    .trim()
    .max(5000)
    .nullish()
    .transform((value) => value || null),
});

const modernPrintDraftSchema = z
  .discriminatedUnion('resourceMode', [
    printDraftBaseSchema.extend({
      resourceMode: z.literal('GLOBAL'),
      plates: z
        .array(z.object({ name: printPlateNameSchema }))
        .min(1)
        .max(100),
      ...printResourcesSchema.shape,
    }),
    printDraftBaseSchema.extend({
      resourceMode: z.literal('PER_PLATE'),
      plates: z
        .array(z.object({ name: printPlateNameSchema, ...printResourcesSchema.shape }))
        .min(1)
        .max(100),
    }),
  ])
  .refine((value) => uniquePlateNames(value.plates), {
    path: ['plates'],
    message: 'Plate names must be unique',
  });

export const printDraftSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || 'resourceMode' in value) return value;
  return { ...value, resourceMode: 'GLOBAL', plates: [{ name: 'Plate 1' }] };
}, modernPrintDraftSchema);

export const printListQuerySchema = z
  .object({
    search: z.string().trim().max(200).default(''),
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
    status: printStatusSchema.optional(),
    outcome: z.enum(['PENDING', 'SUCCESS', 'FAILED']).optional(),
    customerId: z.string().optional(),
    printerId: z.string().optional(),
    seriesId: z.string().optional(),
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
    where: printWhereQuerySchema.optional(),
    includeArchived: z.preprocess(
      (value) => (value === 'true' ? true : value === 'false' || value === undefined ? false : value),
      z.boolean(),
    ),
  })
  .refine((value) => !value.dateFrom || !value.dateTo || value.dateFrom <= value.dateTo, {
    path: ['dateTo'],
    message: 'End date must not precede start date',
  });

export const printWorkflowUpdateSchema = z
  .object({
    status: printStatusSchema.optional(),
    paid: z.boolean().optional(),
  })
  .refine((value) => value.status !== undefined || value.paid !== undefined);

export const printPlateStatusUpdateSchema = z.object({ status: printPlateStatusSchema });

export const dashboardPeriodSchema = z.enum(['30d', '90d', 'all']).default('30d');
export type PrintDraftInput = z.output<typeof printDraftSchema>;
export type PrintResourceInput = z.output<typeof printResourcesSchema>;
