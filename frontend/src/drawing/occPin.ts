// The OCCT release tag the projection cache keys on, read from the one pin file
// the install path verifies. Cached projections carry minted query strings and
// DVP bytes, so a different kernel build may name or emit the same geometry
// differently: the tag is part of the cache key, exactly as the build
// fingerprint is part of the generation.

import pinText from '../../occ.pin.json?raw'

interface OccPin {
  tag: string
}

export const OCC_PIN_TAG: string = (JSON.parse(pinText) as OccPin).tag
