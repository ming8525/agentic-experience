/** How the session said each filter it set, a layer at a time: the port keeps only the condition. */

export interface FilterSaid {
  /** Its place, as a reply says it. */
  readonly place?: string | undefined;
  /** Its place in the Host's words (`Place.words`). */
  readonly placeWords?: string | undefined;
  /** The filter in words, as the model described it or the result or row it was set by. */
  readonly words?: string | undefined;
}

export function createFilters() {
  const places = new Map<string, string>();
  const placeWords = new Map<string, string>();
  const words = new Map<string, string>();
  const put = (held: Map<string, string>, layerId: string, value: string | undefined) => (value ? held.set(layerId, value) : held.delete(layerId));

  return {
    /** What was said of the filter set on a layer: each part not given is said no more. */
    said(layerId: string, said: FilterSaid): void {
      put(places, layerId, said.place);
      put(placeWords, layerId, said.placeWords);
      put(words, layerId, said.words);
    },
    cleared(layerId: string): void {
      this.said(layerId, {});
    },
    placeOf: (layerId: string): string | undefined => places.get(layerId),
    placeWordsOf: (layerId: string): string | undefined => placeWords.get(layerId),
    wordsOf: (layerId: string): string | undefined => words.get(layerId),
  };
}

export type Filters = ReturnType<typeof createFilters>;
