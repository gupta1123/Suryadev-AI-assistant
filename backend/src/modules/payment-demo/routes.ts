import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { type AuthenticatedRequest, requireAdmin } from '../../middleware/auth.js';
import { demoService } from './runtime.js';

const invoiceSchema = z.string().regex(/^[A-Za-z0-9]{1,20}$/);
const enableSchema = z.object({ recipient: z.string().regex(/^\d{10,15}$/) }).strict();

const actorOf = (request: AuthenticatedRequest) => (request.auth ? { id: request.auth.userId, username: request.auth.user.username } : undefined);

export const paymentDemoRouter = Router();

paymentDemoRouter.use((request, response, next) => {
  void requireAdmin(request, response, next);
});

paymentDemoRouter.get('/', asyncHandler(async (_request, response) => {
  response.json({ data: await demoService.overview() });
}));

paymentDemoRouter.post('/stop-all', asyncHandler(async (request: AuthenticatedRequest, response) => {
  response.json({ data: { stopped: await demoService.stop('all', actorOf(request)) } });
}));

paymentDemoRouter.post('/:invoice/enable', asyncHandler(async (request: AuthenticatedRequest, response) => {
  const invoice = invoiceSchema.safeParse(request.params.invoice);
  const body = enableSchema.safeParse(request.body ?? {});
  if (!invoice.success || !body.success) throw new HttpError(400, 'Choose a test invoice and a team number');
  response.json({ data: await demoService.enable(invoice.data, body.data.recipient, actorOf(request)) });
}));

paymentDemoRouter.post('/:invoice/stop', asyncHandler(async (request: AuthenticatedRequest, response) => {
  const invoice = invoiceSchema.safeParse(request.params.invoice);
  if (!invoice.success) throw new HttpError(400, 'Invalid invoice number');
  response.json({ data: { stopped: await demoService.stop([invoice.data], actorOf(request)) } });
}));
