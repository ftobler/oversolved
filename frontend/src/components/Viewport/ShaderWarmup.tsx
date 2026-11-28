// Mounts the shader warm-up inside a Canvas. It renders nothing and never
// calls invalidate(): compiling draws no frame, so a demand frameloop stays
// idle. It lives after <Environment> so the HDR has resolved, and its props are
// the viewport's own refs rather than useThree, so a test that stubs
// @react-three/fiber for an unrelated reason needs no new stub.
import { useEffect } from 'react'
import type { RefObject } from 'react'
import * as THREE from 'three'
import {
  buildWarmupSet,
  runWarmup,
  subscribeWarmupStages,
  type WarmupHandle,
  type WarmupKind,
  type WarmupStage,
  type WarmupTarget,
} from '@/components/Viewport/shaderWarmup'

// The stages cheap enough to pay for while the document opens: the first
// frame's programs, the pick pass' programs and a sketch entry.
const OPEN_STAGES: readonly WarmupStage[] = ['load', 'hover', 'sketch']

export interface ShaderWarmupProps {
  kind: WarmupKind
  glRef: RefObject<THREE.WebGLRenderer | null>
  sceneRef: RefObject<THREE.Scene | null>
  cameraRef: RefObject<THREE.Camera | null>
  // The viewport's scene-readiness tick: the refs are empty until onCreated
  // and the scene controller have run.
  ready: number
}

export default function ShaderWarmup({ kind, glRef, sceneRef, cameraRef, ready }: ShaderWarmupProps) {
  // The tick's value is a readiness latch, not a change counter: warming again
  // on a later bump would dispose the live materials and compile the same
  // programs twice.
  const live = ready > 0
  useEffect(() => {
    if (!live) return
    const gl = glRef.current
    const scene = sceneRef.current
    const camera = cameraRef.current
    if (!gl || !scene || !camera) return
    const target: WarmupTarget = kind === 'part' ? 'presenter' : 'canvas'
    const handles: WarmupHandle[] = []
    const warm = (stage: WarmupStage) => {
      handles.push(runWarmup(gl, camera, scene, buildWarmupSet(kind, stage), { stage, target }))
    }
    for (const stage of OPEN_STAGES) warm(stage)
    // The section and analysis variants are only worth a program once the user
    // is heading for them (the options card opening).
    const unsubscribe = subscribeWarmupStages(warm)
    return () => {
      unsubscribe()
      for (const handle of handles) handle.dispose()
    }
  }, [kind, glRef, sceneRef, cameraRef, live])

  return null
}
