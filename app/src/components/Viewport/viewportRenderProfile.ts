// The WebGL renderer profile both viewports share. No browser antialiasing:
// MsaaRender multisamples into its own target and hands the canvas a resolved
// image (msaaPresenter.ts says why). `alpha` is stated rather than inherited:
// the presenter clears its target opaque on screen but transparent for the
// thumbnail capture, and the empty-frame check reads that cleared alpha, so a
// renderer that turned alpha off would make every empty view look like content.
//
// The scene is drawn into the presenter's target, which owns its own stencil,
// but three gives the target of its transmission pass a stencil only when the
// renderer was created with one. Without it every stencil test passes there,
// and a glass body on a section would refract the cap quads as solid planes,
// the red overlap one on top.
export const VIEWPORT_CANVAS_GL = {
  antialias: false,
  logarithmicDepthBuffer: true,
  alpha: true,
  stencil: true,
}
