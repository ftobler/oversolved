export interface ForkBudgetInput {
  env?: Record<string, string | undefined>
  cpus: number
  totalMem: number
  dotenv?: Record<string, string>
}

export function maxForks(input: ForkBudgetInput): number
export function parseDotenv(text: string): Record<string, string>
export function findDotenv(startDir: string): string | null
export function loadDotenv(startDir: string): Record<string, string>
