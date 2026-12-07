import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent } from '@testing-library/react'
import {
  makeCallbacks, renderSidebar, resetStores, setupEditingStore as setupStore,
  builtInFeatures, extrudeFeature, sketchFeature, featureRow,
} from './sidebarTestHarness'

beforeEach(() => {
  resetStores()
})

describe('FeatureTree double-click to edit', () => {
  it('double-clicking an extrude row opens it via onEnterEditFeature', () => {
    const onEnterEditFeature = vi.fn()
    const onEnterEditSketch = vi.fn()
    const features = [...builtInFeatures, extrudeFeature]
    setupStore(features)
    renderSidebar(makeCallbacks({ onEnterEditFeature, onEnterEditSketch }))

    const extrudeItem = featureRow('ex1')
    fireEvent.doubleClick(extrudeItem)

    expect(onEnterEditFeature).toHaveBeenCalledTimes(1)
    expect(onEnterEditFeature).toHaveBeenCalledWith('ex1')
    expect(onEnterEditSketch).not.toHaveBeenCalled()
  })

  it('double-clicking a sketch row opens it via onEnterEditSketch', () => {
    const onEnterEditFeature = vi.fn()
    const onEnterEditSketch = vi.fn()
    const features = [...builtInFeatures, sketchFeature]
    setupStore(features)
    renderSidebar(makeCallbacks({ onEnterEditFeature, onEnterEditSketch }))

    const sketchItem = featureRow('sk1')
    fireEvent.doubleClick(sketchItem)

    expect(onEnterEditSketch).toHaveBeenCalledTimes(1)
    expect(onEnterEditSketch).toHaveBeenCalledWith('sk1')
    expect(onEnterEditFeature).not.toHaveBeenCalled()
  })

  it('double-clicking a built-in (Origin) row calls neither handler', () => {
    const onEnterEditFeature = vi.fn()
    const onEnterEditSketch = vi.fn()
    const features = [...builtInFeatures, extrudeFeature]
    setupStore(features)
    renderSidebar(makeCallbacks({ onEnterEditFeature, onEnterEditSketch }))

    const originItem = featureRow('Origin')
    fireEvent.doubleClick(originItem)

    expect(onEnterEditFeature).not.toHaveBeenCalled()
    expect(onEnterEditSketch).not.toHaveBeenCalled()
  })

  it('double-clicking the feature already being edited does not open again', () => {
    const onEnterEditFeature = vi.fn()
    const features = [...builtInFeatures, extrudeFeature]
    setupStore(features, 'ex1')  // ex1 is already the editing feature
    renderSidebar(makeCallbacks({ onEnterEditFeature }))

    const extrudeItem = featureRow('ex1')
    fireEvent.doubleClick(extrudeItem)

    expect(onEnterEditFeature).not.toHaveBeenCalled()
  })

  it('double-clicking a suppressed row opens nothing and its pencil is disabled', () => {
    const onEnterEditFeature = vi.fn()
    const onEnterEditSketch = vi.fn()
    const features = [...builtInFeatures, { ...sketchFeature, suppressed: true }]
    setupStore(features)
    renderSidebar(makeCallbacks({ onEnterEditFeature, onEnterEditSketch }))

    const pencil = screen.getByTitle('Unsuppress to edit') as HTMLButtonElement
    expect(pencil.disabled).toBe(true)

    const sketchItem = featureRow('sk1')
    fireEvent.doubleClick(sketchItem)

    expect(onEnterEditSketch).not.toHaveBeenCalled()
    expect(onEnterEditFeature).not.toHaveBeenCalled()
  })

  it('double-clicking a row action button does not open the editor', () => {
    // After Cancel closes an edit the second click of a double-click can land
    // on the returned edit button; the row must not read that as a request.
    const onEnterEditFeature = vi.fn()
    const features = [...builtInFeatures, extrudeFeature]
    setupStore(features)
    renderSidebar(makeCallbacks({ onEnterEditFeature }))

    // Scoped to the extrude row: its tridot is the one the double-click would
    // bubble from; built-in plane rows have their own doors now.
    fireEvent.doubleClick(featureRow('ex1').querySelector('.feature-context-btn')!)

    expect(onEnterEditFeature).not.toHaveBeenCalled()
  })
})
