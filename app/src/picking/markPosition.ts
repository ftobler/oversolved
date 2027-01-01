// PURE LOGIC -- no three.js, no GL.

// The coincidence math lives in one shared pure module because sketch point
// groups use the same tolerance and cells the ID mark index does. Re-exported
// here so every existing picking import keeps working.
export {
  MARK_REL_TOL,
  MARK_ABS_TOL,
  axisCoincides,
  marksCoincide,
  pointsCoincide,
  axisCell,
  markCell,
  markCellKey,
  pointCell,
  pointCellKey,
  MARK_CELL_NEIGHBOURS,
  POINT_CELL_NEIGHBOURS,
  type MarkCell,
  type PointCell,
} from '@/utils/geometry/pointCoincidence'
