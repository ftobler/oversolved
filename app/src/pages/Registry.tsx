import { CONSTRAINTS, ENTITIES, DIMENSION_RULES, SNAP_KINDS } from '@/registry'
import { KERNEL_PAIR_RULES, PAIR_RULES, SINGLE_RULES } from '@/utils/measure/rules'
import { keybindingsFor } from '@/utils/core/keybindings'
import '@/pages/Registry.css'
import { ConstraintsTable } from './registry/ConstraintsTable'
import { DimensionRulesTable } from './registry/DimensionRulesTable'
import { EntitiesTable } from './registry/EntitiesTable'
import { SnapRulesTable } from './registry/SnapRulesTable'
import { MeasurementsTable } from './registry/MeasurementsTable'
import { KeybindingsTable } from './registry/KeybindingsTable'
import { CommandsTable } from './registry/CommandsTable'
import { buildCommandRows } from './registry/commandRows'

const SECTIONS = [
  { id: 'commands',    label: 'Commands' },
  { id: 'constraints', label: 'Constraints' },
  { id: 'dim-rules',   label: 'Dimension Rules' },
  { id: 'entities',    label: 'Entities' },
  { id: 'snap-rules',  label: 'Snap Rules' },
  { id: 'measurements',label: 'Measurements' },
  { id: 'keybindings', label: 'Keybindings' },
] as const

export default function Registry() {
  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })
  }

  return (
    // No AppHeader here: the registry is a page inside the /help shell, which
    // owns the app chrome. Rendering one would stack a second header under the
    // shell's.
    <div className="registry-page">
      <div className="reg-container">
        <nav className="reg-nav">
          <ul>
            {SECTIONS.map(s => (
              <li key={s.id}>
                <button className="reg-nav-link" onClick={() => scrollTo(s.id)}>
                  {s.label}
                </button>
              </li>
            ))}
          </ul>
          <div className="reg-nav-stats">
            <div>{buildCommandRows().length} commands</div>
            <div>{CONSTRAINTS.length} constraints</div>
            <div>{ENTITIES.length} entity types</div>
            <div>{keybindingsFor().length} keybindings</div>
          </div>
        </nav>

        <main className="reg-content">
          <h1>Registry</h1>
          <p className="reg-intro">
            Single source of truth for all commands, constraint types, entity types, and keyboard bindings.
            Toolbar actions, shortcuts, icon mappings, and dimension-tool detection are derived from these tables.
          </p>

          <section id="commands">
            <h2>Commands <span className="reg-count">({buildCommandRows().length})</span></h2>
            <p>
              Every named user action, derived from the editor command tables. <strong>Undo</strong> marks
              commands that may push an undo entry; <strong>Editor</strong> names which editor registers
              the command (<code>any</code> for the shared undo/redo/delete).
            </p>
            <div className="reg-table-wrap">
              <CommandsTable />
            </div>
          </section>

          <section id="constraints">
            <h2>Constraints <span className="reg-count">({CONSTRAINTS.length})</span></h2>
            <p>
              Every constraint recognised by the solver. The <strong>symbol</strong> icon appears on the canvas;
              the <strong>toolbar</strong> icon appears in the sketch toolbar.
              Dimensional constraints are accessed via the Dimension tool (D) and auto-detected by the rules below.
            </p>
            <div className="reg-table-wrap">
              <ConstraintsTable />
            </div>
          </section>

          <section id="dim-rules">
            <h2>Dimension Tool Rules <span className="reg-count">({DIMENSION_RULES.length})</span></h2>
            <p>
              When the Dimension tool is active, the constraint kind is chosen automatically based on what the user clicks.
            </p>
            <div className="reg-table-wrap">
              <DimensionRulesTable />
            </div>
          </section>

          <section id="entities">
            <h2>Entity Types <span className="reg-count">({ENTITIES.length})</span></h2>
            <p>
              Sketch entity types. <strong>Params</strong> is the flat array length used in the document's <code>initial</code> map.
              <strong>Vertices</strong> shows named sub-elements and their parameter indices.
            </p>
            <div className="reg-table-wrap">
              <EntitiesTable />
            </div>
          </section>

          <section id="snap-rules">
            <h2>Snap Rules <span className="reg-count">({SNAP_KINDS.length} kinds)</span></h2>
            <p>
              Defines where each entity vertex can snap and what constraint to suggest.
            </p>
            <div className="reg-table-wrap">
              <SnapRulesTable />
            </div>
          </section>

          <section id="measurements">
            <h2>Measurements <span className="reg-count">({SINGLE_RULES.length + PAIR_RULES.length + KERNEL_PAIR_RULES.length} rules)</span></h2>
            <p>
              The readout the HUD shows for a pick or pick pair. Picks resolve to a world primitive
              first (a body face/edge/vertex, a sketch entity/vertex, a datum plane or a whole body);
              the pair table is unordered, so either pick order gives the same answer.
            </p>
            <div className="reg-table-wrap">
              <MeasurementsTable />
            </div>
          </section>

          <section id="keybindings">
            <h2>Keybindings <span className="reg-count">({keybindingsFor().length})</span></h2>
            <p>
              Keyboard shortcuts across the part, assembly and drawing editors. Base shortcuts are defined in
              <code>utils/core/keybindings.ts</code>; constraint and entity shortcuts are derived automatically from
              their registries.
            </p>
            <div className="reg-table-wrap">
              <KeybindingsTable />
            </div>
          </section>
        </main>
      </div>
    </div>
  )
}
