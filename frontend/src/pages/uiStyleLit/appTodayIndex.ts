// The app-today drawings by study component folder name. A separate module so
// appToday.tsx exports components only, which fast refresh needs.
import type { ComponentType } from 'react'
import * as today from './appToday'

export const APP_TODAY: Record<string, ComponentType | undefined> = today
