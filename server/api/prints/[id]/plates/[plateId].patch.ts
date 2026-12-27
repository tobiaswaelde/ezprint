import { updatePrintPlateStatus } from '../../../../services/prints';
import { requireUser } from '../../../../utils/auth';
import { requireSameOrigin } from '../../../../utils/http';

defineRouteMeta({
  openAPI: {
    summary: 'Update a print plate status',
    tags: ['Prints'],
    security: [{ cookieAuth: [] }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/PrintPlateStatusInput' } } },
    },
  },
});

export default defineEventHandler(async (event) => {
  requireSameOrigin(event);
  await requireUser(event);
  return updatePrintPlateStatus(
    getRouterParam(event, 'id')!,
    getRouterParam(event, 'plateId')!,
    await readBody(event),
  );
});
