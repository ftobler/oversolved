// @vitest-environment node
//
// The action-matrix real-kernel sweep, shard 15. See actionMatrixRealShard.ts.
import { describeRealActionMatrixShard } from './actionMatrixRealShard'

await describeRealActionMatrixShard(15)
