import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { type AuthenticatedRequest, requireAdmin } from '../../middleware/auth.js';
import { demoService } from './runtime.js';

const invoiceSchema = z.string().regex(/^[A-Za-z0-9]{1,20}$/);

const actorOf = (request: AuthenticatedRequest) => (request.auth ? { id: request.auth.userId, username: request.auth.user.username } : undefined);

export const paymentDemoRouter = Router();

paymentDemoRouter.use((request, response, next) => {
  void requireAdmin(request, response, next);
});

paymentDemoRouter.get('/', asyncHandler(async (_request, response) => {
  response.json({ data: await demoService.overview() });
}));

const settingsSchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  maxListed: z.number().int().nullable(),
}).strict();

paymentDemoRouter.put('/settings', asyncHandler(async (request: AuthenticatedRequest, response) => {
  const body = settingsSchema.safeParse(request.body);
  if (!body.success) throw new HttpError(400, 'Choose a date and a number of invoices');
  response.json({ data: await demoService.saveSettings(body.data, actorOf(request)) });
}));

paymentDemoRouter.post('/stop-all', asyncHandler(async (request: AuthenticatedRequest, response) => {
  response.json({ data: { stopped: await demoService.stop('all', actorOf(request)) } });
}));

paymentDemoRouter.post('/:invoice/enable', asyncHandler(async (request: AuthenticatedRequest, response) => {
  const invoice = invoiceSchema.safeParse(request.params.invoice);
  if (!invoice.success) throw new HttpError(400, 'Invalid invoice number');
  response.json({ data: await demoService.enable(invoice.data, actorOf(request)) });
}));

paymentDemoRouter.post('/:invoice/stop', asyncHandler(async (request: AuthenticatedRequest, response) => {
  const invoice = invoiceSchema.safeParse(request.params.invoice);
  if (!invoice.success) throw new HttpError(400, 'Invalid invoice number');
  response.json({ data: { stopped: await demoService.stop([invoice.data], actorOf(request)) } });
}));
