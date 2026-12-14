import type { getSupabaseServerClient } from '../../lib/supabase.js';

type Client = ReturnType<typeof getSupabaseServerClient>;
export type DueCase = { id: number; invoice_id: number; status: string; next_action_at: string };

const BATCH = 100;

/**
 * The oldest due reminder that may be sent. Due reminders are read a batch at a time and only their records are looked
 * up, so no number of records can hide one, and ones that may not be sent do not hold up those behind them.
 */
export async function findDueCase(client: Client, now: Date, maySend: (record: unknown) => boolean): Promise<DueCase | null> {
  for (let from = 0; ; from += BATCH) {
    const cases = await client.from('payment_follow_up_cases').select('id,invoice_id,status,next_action_at')
      .eq('status', 'active').lte('next_action_at', now.toISOString())
      .order('next_action_at', { ascending: true }).order('id', { ascending: true }).range(from, from + BATCH - 1);
    if (cases.error) throw new Error(`Unable to inspect the payment schedule: ${cases.error.message}`);
    const due = (cases.data ?? []) as DueCase[];
    if (due.length === 0) return null;
    const records = await client.from('invoice_receivables').select('invoice_id,raw_data').in('invoice_id', due.map((row) => row.invoice_id));
    if (records.error) throw new Error(`Unable to identify controlled payment receivables: ${records.error.message}`);
    const allowed = new Set((records.data ?? []).filter((row) => maySend(row.raw_data)).map((row) => Number(row.invoice_id)));
    const found = due.find((row) => allowed.has(Number(row.invoice_id)));
    if (found) return found;
    if (due.length < BATCH) return null;
  }
}
