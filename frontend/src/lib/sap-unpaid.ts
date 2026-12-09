import { useEffect, useMemo, useState } from 'react';
import { apiRequest } from './api';
import type { SapUnpaidInvoice, SapUnpaidResult } from '../types';

/**
 * Every unpaid or partly paid invoice SAP's accounts show, for all customers (not only the ones with messaging on).
 * The app stores payment details only once a journey exists, so without this a customer with reminders off would look "up to date".
 * It is slow the first time, so `loading` is true until SAP answers; `failed` if it could not be read.
 */
export function useSapUnpaid(): { data: SapUnpaidResult | null; byCustomer: Map<string, SapUnpaidInvoice[]> | null; loading: boolean; failed: boolean } {
  const [data, setData] = useState<SapUnpaidResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    apiRequest<SapUnpaidResult>('/payment-follow-up/sap-unpaid')
      .then((result) => { if (current) setData(result); })
      .catch(() => { if (current) setFailed(true); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, []);
  const byCustomer = useMemo(() => {
    if (!data) return null;
    const map = new Map<string, SapUnpaidInvoice[]>();
    for (const invoice of data.invoices) map.set(invoice.customerNumber, [...(map.get(invoice.customerNumber) ?? []), invoice]);
    return map;
  }, [data]);
  return { data, byCustomer, loading, failed };
}
