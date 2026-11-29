import type { Place } from '../places/place';

import { PLACE_TAGS } from '../../../functions/src/contracts/place-tags.mjs';

export const MARKER_CATEGORIES = PLACE_TAGS;

export function markerCategory(place: Pick<Place, 'tags'>) {
  // Order is editorial data: only the first tag chooses the marker.
  return (
    MARKER_CATEGORIES.find((category) => category.id === place.tags[0]?.id) ??
    MARKER_CATEGORIES[MARKER_CATEGORIES.length - 1]
  );
}

export function markerIcon(icon: string): string {
  return `/icons/places/${icon}.svg`;
}
