/**
 * Asking a service for at most `num` rows, and noticing when it answers short.
 *
 * A service may return fewer rows than asked for while saying there were more
 * (`exceededTransferLimit`). Found live: a MapServer asked for 200 cities
 * within 20 miles of a road answered 96 of 455. A full page that says there
 * were more is normal paging; a short one that says so is the service cutting
 * the answer, and is asked again without the count, then cut here. A service
 * that answers properly costs nothing extra.
 */

export interface Page<R> {
  readonly rows: readonly R[];
  readonly exceededTransferLimit: boolean;
}

/** `fetch(num)` asks the service; `fetch(undefined)` asks with no record count. */
export async function fetchUpTo<R>(num: number | undefined, fetch: (num: number | undefined) => Promise<Page<R>>): Promise<readonly R[]> {
  const page = await fetch(num);
  if (num === undefined) return page.rows;
  if (page.rows.length >= num || !page.exceededTransferLimit) return page.rows.slice(0, num);
  const all = await fetch(undefined);
  return all.rows.slice(0, num);
}
