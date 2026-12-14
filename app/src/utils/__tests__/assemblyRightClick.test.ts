// Which part menu a viewport right release opens. Pure logic, no canvas: the
// gesture verdict and the hit list are both handed in, so the orbit-vs-click
// call is stated and tested once instead of inside the viewport component.

import { describe, it, expect } from 'vitest'
import { FACE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME } from '@/picking'
import { assemblyBuiltinEntityKey, assemblyEntityKey } from '@/utils/anchorCandidates'
import { rightClickMenuSubject } from '@/utils/assemblyRightClick'

describe('rightClickMenuSubject', () => {
  const faceHit = { entityKey: assemblyEntityKey('h1', 0, 'face', 3), layer: FACE_LAYER_NAME }
  const stationary = { button: 2, origin: null, wasDrag: false }
  const idle = { aiming: false, dragging: false }

  it('opens the part menu for a stationary right click on a face', () => {
    expect(rightClickMenuSubject(stationary, [faceHit], idle)).toEqual({ kind: 'part', handle: 'h1' })
  })

  it('opens the part menu for a touch hold, whose tracker reports the finger button', () => {
    const held = { button: 0, origin: null, wasDrag: false }
    expect(rightClickMenuSubject(held, [faceHit], { ...idle, longPress: true }))
      .toEqual({ kind: 'part', handle: 'h1' })
    // The hold's own travel is still the orbit: a moved finger opens nothing.
    expect(rightClickMenuSubject({ ...held, wasDrag: true }, [faceHit], { ...idle, longPress: true })).toBeNull()
  })

  it('opens nothing for a right drag, which is the camera orbit', () => {
    expect(rightClickMenuSubject({ button: 2, origin: null, wasDrag: true }, [faceHit], idle)).toBeNull()
  })

  it('opens nothing for a left click', () => {
    expect(rightClickMenuSubject({ button: 0, origin: null, wasDrag: false }, [faceHit], idle)).toBeNull()
  })

  it('opens nothing when a gizmo handle is on top', () => {
    const hits = [
      { entityKey: 'gizmo:x', layer: GIZMO_HANDLE_LAYER_NAME },
      faceHit,
    ]
    expect(rightClickMenuSubject(stationary, hits, idle)).toBeNull()
  })

  it('opens the viewport board on a miss, which names no instance', () => {
    expect(rightClickMenuSubject(stationary, [], idle)).toEqual({ kind: 'viewport' })
  })

  it('opens nothing on an assembly built-in, which names no instance', () => {
    const origin = { entityKey: assemblyBuiltinEntityKey('Origin'), layer: FACE_LAYER_NAME }
    expect(rightClickMenuSubject(stationary, [origin], idle)).toBeNull()
  })

  it('opens nothing while a mate chip is armed or a triad drag is live', () => {
    expect(rightClickMenuSubject(stationary, [faceHit], { aiming: true, dragging: false })).toBeNull()
    expect(rightClickMenuSubject(stationary, [faceHit], { aiming: false, dragging: true })).toBeNull()
  })

  it('parses a handle that itself contains a pipe back to the top-level instance', () => {
    // A sub-assembly's leaf is drawn under the top-level instance handle, and a
    // handle may carry a pipe: the trailing three fields are the positional ones.
    const hit = { entityKey: 'a|b|2|face|7', layer: FACE_LAYER_NAME }
    expect(rightClickMenuSubject(stationary, [hit], idle)).toEqual({ kind: 'part', handle: 'a|b' })
  })
})
