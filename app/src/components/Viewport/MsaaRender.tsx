import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { MsaaPresenter, attachPresenter, detachPresenter } from '@/components/Viewport/msaaPresenter'
import { useSectionStore } from '@/stores/sectionStore'
import { useSectionActive } from '@/viewport/useSection'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { getModelBoundingBoxExtent } from '@/components/Viewport/viewportPlaneSizing'
import { isAoActive } from '@/components/Viewport/ambientOcclusion'

export type MsaaRenderKind = 'part' | 'assembly'

/**
 * Takes over a viewport's render: a positive useFrame priority tells R3F not to
 * call `gl.render` itself, and this draws the frame through the multisampled
 * presenter instead (see msaaPresenter.ts for why). Both the part and the
 * assembly viewport draw on demand through it, and `kind` gives AO its
 * explicit owner: only the part editor may enable AO or read part geometry for
 * its radius. Every other frame callback runs at the default priority, so the
 * scene is settled when this draws.
 *
 * The presenter lives in an effect, not in render, so StrictMode's
 * mount-unmount-mount disposes one and builds a fresh one rather than reusing a
 * disposed target. A frame that arrives before the effect draws directly, and
 * the effect asks for a fresh one: on demand that aliased frame would otherwise
 * stay up until the next unrelated change.
 */
interface PresenterDriverProps {
  aoEnabled: boolean
  aoActive: boolean
  modelExtent: number
}

function PresenterDriver({ aoEnabled, aoActive, modelExtent }: PresenterDriverProps) {
  const gl = useThree(state => state.gl)
  const invalidate = useThree(state => state.invalidate)
  const presenter = useRef<MsaaPresenter | null>(null)

  useEffect(() => {
    const p = new MsaaPresenter()
    presenter.current = p
    attachPresenter(gl, p)
    invalidate()
    return () => {
      detachPresenter(gl, p)
      p.dispose()
      presenter.current = null
    }
  }, [gl, invalidate])

  // The visible section cap is a stencil pass, and WebGL fixes the attachment
  // set when the multisampled target is allocated. Toggling the section swaps
  // the presenter's target (disposing the old one) rather than leaving a
  // stencil-less target under cap geometry.
  const sectionEnabled = useSectionStore(s => s.enabled)
  const capturing = useSectionStore(s => s.capturing)
  useEffect(() => {
    presenter.current?.setStencil(sectionEnabled)
    // `gl` is a dependency too: a rebuilt presenter (StrictMode, a new renderer)
    // starts without a stencil, and the boolean alone would not re-apply it.
  }, [sectionEnabled, gl])

  useFrame(({ gl: renderer, scene, camera }) => {
    if (presenter.current) {
      presenter.current.aoEnabled = aoEnabled
      presenter.current.aoActive = aoActive
      presenter.current.capturing = capturing
      presenter.current.modelExtent = modelExtent
      presenter.current.render(renderer, scene, camera)
    } else renderer.render(scene, camera)
  }, 1)

  return null
}

// The part editor owns ambient occlusion and its resolved-section gate. The
// body material gates on the *resolved* section (see Part3D), so the presenter
// must too: gating AO on the raw flag alone would leave the material sampling a
// stale texture while the section is waiting for a solve.
function PartPresenterState() {
  const sectionActive = useSectionActive()
  const ambientOcclusion = useViewOptionsStore(s => s.ambient_occlusion)
  const zebra = useViewOptionsStore(s => s.zebra)
  const curvature = useViewOptionsStore(s => s.curvature)
  const shading = useViewOptionsStore(s => s.shading)
  const parts = usePartEditorStore(s => s.parts)
  const capturing = useSectionStore(s => s.capturing)
  const aoActive = isAoActive({
    option: ambientOcclusion,
    shading,
    zebra,
    curvature,
    section: sectionActive,
    capturing,
  })
  const modelExtent = getModelBoundingBoxExtent(parts)
  return <PresenterDriver aoEnabled={ambientOcclusion} aoActive={aoActive} modelExtent={modelExtent} />
}

// The assembly shares the presenter and the view-option flags, but ambient
// occlusion remains part-editor only: it stays pinned off, reads no part-editor
// geometry for the AO radius, and never allocates the AO pass.
function AssemblyPresenterState() {
  // The shared viewer flags still feed both editors on the presenter path; AO
  // is pinned off below until the assembly has its own AO support.
  useViewOptionsStore(s => s.ambient_occlusion)
  useViewOptionsStore(s => s.zebra)
  useViewOptionsStore(s => s.curvature)
  useViewOptionsStore(s => s.shading)
  return <PresenterDriver aoEnabled={false} aoActive={false} modelExtent={0} />
}

export function MsaaRender({ kind = 'part' }: { kind?: MsaaRenderKind }) {
  return kind === 'assembly' ? <AssemblyPresenterState /> : <PartPresenterState />
}
