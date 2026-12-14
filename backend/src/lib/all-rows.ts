// The database returns at most 1,000 rows per request and drops the rest without saying so.
const PAGE = 1000;
/** Lists of ids go into the request address, so they are asked for a hundred at a time. */
const IDS = 100;

type Answer<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Every row of an ordered query, a page at a time. */
export async function allRows<T>(page: (from: number, to: number) => Answer<T>, what: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(`${what}: ${error.message}`);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE) return rows;
  }
}

/** Every row matching a long list of ids. */
export async function rowsForIds<T>(ids: number[], query: (chunk: number[]) => Answer<T>, what: string): Promise<T[]> {
  const rows: T[] = [];
  for (let start = 0; start < ids.length; start += IDS) {
    const { data, error } = await query(ids.slice(start, start + IDS));
    if (error) throw new Error(`${what}: ${error.message}`);
    rows.push(...(data ?? []));
  }
  return rows;
}
