import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { type AuthenticatedRequest, requireAdmin } from '../../middleware/auth.js';
import { getSapMasterCustomers } from '../customers/sap-masters.js';
import { ALLOWED_DAYS, DEFAULT_DAYS, listTermsInvoices } from './service.js';
import { assignRules, assignSchema, getRules, removeRules, removeSchema } from './rules.js';

export const paymentTermsRouter = Router();

paymentTermsRouter.use((request, response, next) => {
  void requireAdmin(request, response, next);
});

const daysSchema = z.coerce.number().int().refine((value) => (ALLOWED_DAYS as readonly number[]).includes(value));

/** Invoices with what was paid and when, and the discount or interest each would earn under its customer's rule. */
paymentTermsRouter.get('/invoices', asyncHandler(async (request, response) => {
  const parsed = daysSchema.safeParse(request.query.days ?? DEFAULT_DAYS);
  if (!parsed.success) throw new HttpError(400, `days must be one of ${ALLOWED_DAYS.join(', ')}`);
  response.json({ data: await listTermsInvoices(parsed.data) });
}));

/** Every SAP customer with the rule set for them, if any. Used by the settings tab. */
paymentTermsRouter.get('/customers', asyncHandler(async (_request, response) => {
  const [directory, rules] = await Promise.all([getSapMasterCustomers(), getRules()]);
  response.json({
    data: {
      customers: directory.items.map((item) => ({ customerNumber: item.customerNumber, name: item.name, rule: rules[item.customerNumber] ?? null })),
    },
  });
}));

paymentTermsRouter.put('/rules/customers', asyncHandler(async (request: AuthenticatedRequest, response) => {
  const parsed = assignSchema.safeParse(request.body ?? {});
  if (!parsed.success) throw new HttpError(400, 'Choose up to 2000 customers, give a discount or interest between 0 and 100 (or both), and whole grace days from 0 to 365.');
  const known = new Set((await getSapMasterCustomers()).items.map((item) => item.customerNumber));
  const customers = [...new Set(parsed.data.customers)];
  const unknown = customers.filter((number) => !known.has(number));
  const valid = customers.filter((number) => known.has(number));
  if (valid.length === 0) throw new HttpError(400, 'None of those customer numbers exist in SAP.');
  await assignRules(valid, { discount: parsed.data.discount, interest: parsed.data.interest }, request.auth?.user);
  response.json({ data: { assigned: valid.length, unknown } });
}));

paymentTermsRouter.post('/rules/remove', asyncHandler(async (request: AuthenticatedRequest, response) => {
  const parsed = removeSchema.safeParse(request.body ?? {});
  if (!parsed.success) throw new HttpError(400, 'Choose up to 2000 customers and say whether to remove the discount, the interest or both.');
  await removeRules(parsed.data.customers, parsed.data.sections, request.auth?.user);
  response.json({ data: { removed: new Set(parsed.data.customers).size } });
}));
