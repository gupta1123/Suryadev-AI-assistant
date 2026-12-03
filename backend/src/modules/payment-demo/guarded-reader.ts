// SAP locks a user after a few wrong passwords, and the demo reads SAP every few seconds. So the first
// request with a login goes alone, and after one refusal that login is not tried again until restart.
import type { SapODataClient } from '../invoice-delivery/sap-client.js';

type Reader = Pick<SapODataClient, 'collection'>;

export function guardedReader(label: string, create: () => Reader): () => Reader {
  let reader: Reader | undefined;
  let refused = false;
  let accepted = false;
  let probe: Promise<unknown> = Promise.resolve();
  const blocked = () => new Error(`SAP refused the ${label} (HTTP 401). Correct the password on the server; it is not tried again until the app restarts.`);

  async function call(...args: Parameters<Reader['collection']>) {
    if (refused) throw blocked();
    reader ??= create();
    try {
      const rows = await reader.collection(...args);
      accepted = true;
      return rows;
    } catch (error) {
      if (error instanceof Error && error.message.includes('HTTP 401')) {
        refused = true;
        throw blocked();
      }
      throw error;
    }
  }

  return () => ({
    collection(...args: Parameters<Reader['collection']>) {
      if (accepted) return call(...args);
      // Until one request has been accepted, requests queue up behind each other.
      const next = probe.then(() => call(...args));
      probe = next.catch(() => undefined);
      return next;
    },
  });
}
