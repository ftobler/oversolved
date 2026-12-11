// @vitest-environment node
//
// The action-matrix real-kernel sweep, shard 10. See actionMatrixRealShard.ts.
import { describeRealActionMatrixShard } from './actionMatrixRealShard'

await describeRealActionMatrixShard(10)
