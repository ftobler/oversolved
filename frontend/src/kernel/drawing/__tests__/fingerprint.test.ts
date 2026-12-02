import { describe, expect, it } from 'vitest'
import { PROJECTION_BUILD_FINGERPRINT, PROJECTION_BUILD_ID, projectionBuildFingerprint } from '../fingerprint'
import { DVP_VERSION } from '../types'

describe('projection build fingerprint', () => {
  it('is derived from the DVP version and the build id', () => {
    expect(PROJECTION_BUILD_FINGERPRINT).toBe(projectionBuildFingerprint(DVP_VERSION, PROJECTION_BUILD_ID))
    expect(PROJECTION_BUILD_FINGERPRINT).toMatch(/^projection-[0-9a-z]+$/)
  })

  it('moves with either input, so a meaning change is a cache miss', () => {
    expect(projectionBuildFingerprint(DVP_VERSION + 1, PROJECTION_BUILD_ID)).not.toBe(PROJECTION_BUILD_FINGERPRINT)
    expect(projectionBuildFingerprint(DVP_VERSION, PROJECTION_BUILD_ID + 1)).not.toBe(PROJECTION_BUILD_FINGERPRINT)
  })
})
