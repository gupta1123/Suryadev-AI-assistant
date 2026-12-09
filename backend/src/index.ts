import { app } from './app.js';
import { startMarketingCopyWorker, stopMarketingCopyWorker } from './modules/invoice-delivery/marketing-copies.js';
import {
  env,
  isInvoiceDeliveryRuntimeConfigured,
  isSupabaseServiceConfigured,
} from './config/env.js';
import {
  startDeliveryWorker,
  stopDeliveryWorker,
} from './modules/invoice-delivery/worker.js';
import {
  startSapInvoicePoller,
  stopSapInvoicePoller,
} from './modules/invoice-delivery/sap-poller.js';
import {
  startMsg91StatusPoller,
  stopMsg91StatusPoller,
} from './modules/invoice-delivery/msg91-status.js';
import {
  startHelpRequestAlertWorker,
  stopHelpRequestAlertWorker,
} from './modules/invoice-delivery/help-alert-worker.js';
import {
  startPaymentFollowUpWorker,
  stopPaymentFollowUpWorker,
} from './modules/payment-follow-up/worker.js';
import {
  startPaymentFollowUpScheduler,
  stopPaymentFollowUpScheduler,
} from './modules/payment-follow-up/scheduler.js';
import { startPaymentDemoScheduler, stopPaymentDemoScheduler } from './modules/payment-demo/runtime.js';
import { keepEligibleListWarm } from './modules/payment-follow-up/manual-journeys.js';

const server = app.listen(env.PORT, () => {
  console.log(`SuryaDev API listening on http://localhost:${env.PORT}`);
});

if (isSupabaseServiceConfigured) {
  if (isInvoiceDeliveryRuntimeConfigured) startDeliveryWorker();
  startSapInvoicePoller();
  startMsg91StatusPoller();
  startHelpRequestAlertWorker();
  startMarketingCopyWorker();
  startPaymentFollowUpWorker();
  startPaymentFollowUpScheduler();
  startPaymentDemoScheduler();
  keepEligibleListWarm();
}

function shutdown(signal: string) {
  console.log(`${signal} received; shutting down`);
  stopDeliveryWorker();
  stopSapInvoicePoller();
  stopMsg91StatusPoller();
  stopHelpRequestAlertWorker();
  stopMarketingCopyWorker();
  stopPaymentFollowUpScheduler();
  stopPaymentFollowUpWorker();
  stopPaymentDemoScheduler();
  server.close((error) => {
    if (error) {
      console.error('Failed to close HTTP server', error);
      process.exit(1);
    }

    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
