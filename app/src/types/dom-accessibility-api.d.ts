// dom-accessibility-api ships .d.ts files but its package.json exports map
// names only the JavaScript entry points, so "bundler" module resolution cannot
// reach them. It arrives as a transitive dependency of Testing Library, which
// computes every role name with it; the accessible-name guard in
// __tests__/controlNames.test.tsx calls it directly to ask whether a control
// has a name at all. Only the surface we use is declared.
declare module 'dom-accessibility-api' {
  export function computeAccessibleName(root: Element): string
}
