import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { errorHandler } from './lib/http.js';
import { isTrustedRequestOrigin } from './lib/origin.js';
import { authRouter } from './modules/auth/routes.js';
import { customersRouter } from './modules/customers/routes.js';
import { invoiceDeliveryRouter } from './modules/invoice-delivery/routes.js';
import { msg91WebhookRouter } from './modules/invoice-delivery/webhook.js';
import { messagingRouter } from './modules/messaging/routes.js';
import { paymentFollowUpRouter } from './modules/payment-follow-up/routes.js';
import { paymentTermsRouter } from './modules/payment-terms/routes.js';
import { paymentDemoRouter } from './modules/payment-demo/routes.js';
import { healthRouter } from './routes/health.js';

export const app = express();

app.disable('x-powered-by');
app.use(helmet());
app.use(
  cors({
    origin(origin, callback) {
      callback(null, isTrustedRequestOrigin(origin));
    },
    credentials: true,
  }),
);
app.use(express.json({ limit: '1mb' }));
app.use(
  pinoHttp({
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-msg91-webhook-secret"]',
        'res.headers.set-cookie',
        'res.headers["set-cookie"]',
      ],
      censor: '[redacted]',
    },
  }),
);

app.use('/api/health', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/invoice-delivery', invoiceDeliveryRouter);
app.use('/api/payment-follow-up', paymentFollowUpRouter);
app.use('/api/payment-terms', paymentTermsRouter);
app.use('/api/payment-demo', paymentDemoRouter);
app.use('/api/customers', customersRouter);
app.use('/api/messaging', messagingRouter);
app.use('/api/webhooks/msg91', msg91WebhookRouter);

app.use((_request, response) => {
  response.status(404).json({ error: 'Not found' });
});

app.use(errorHandler);
