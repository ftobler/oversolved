export interface DevServerHmrInput {
  env?: Record<string, string | undefined>
  dotenv?: Record<string, string>
}

export function devServerHmr(input?: DevServerHmrInput): { hmr: boolean }
