// The icon catalogue in the docs: every icon the generator writes
// (oversolved/icons/, `just icons`), shown the ways the app shows it. Each card
// has the icon at its real 20px on a dark 36px button tile as the app draws it
// (the <Icon> mask in the rows' at-rest text-2), the raw drawing at 20px on
// light, and a zoom on the 24-unit grid the generator draws on.
// `?q=` filters by name, so a link can show one icon or one family; an icon
// designer reloads after `just icons` to see a change.
import { useSearchParams } from 'react-router-dom'
import { appIcons, groupByFamily, matchIcons, type IconFile } from '@/pages/icons/iconFiles'
import { Icon } from '@/components/shared/Icon'
import '@/pages/Icons.css'

function IconCard({ icon }: { icon: IconFile }) {
  return (
    <figure className="icon-card" data-icon={icon.name}>
      <div className="icon-card-views">
        <span className="icon-view icon-view--app" title="In the app: 20px, text-2 on dark">
          <Icon src={icon.url} />
        </span>
        <span className="icon-view icon-view--raw" title="Raw drawing, 20px">
          <img src={icon.url} alt="" />
        </span>
        <span className="icon-view icon-view--zoom" title="Zoom on the 24-unit grid">
          <img src={icon.url} alt="" />
        </span>
      </div>
      <figcaption>{icon.name}</figcaption>
    </figure>
  )
}

function IconGroups({ icons }: { icons: IconFile[] }) {
  return (
    <>
      {groupByFamily(icons).map(([family, list]) => (
        <section key={family} className="icons-family">
          <h3>{family} <span>{list.length}</span></h3>
          <div className="icons-grid">
            {list.map((icon) => <IconCard key={icon.name} icon={icon} />)}
          </div>
        </section>
      ))}
    </>
  )
}

export default function Icons() {
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''

  const update = (q: string) => {
    const search: Record<string, string> = {}
    if (q) search.q = q
    setParams(search, { replace: true })
  }

  const app = matchIcons(appIcons, query)
  return (
    <div className="icons-page">
      <div className="icons-toolbar">
        <input
          className="icons-filter"
          type="search"
          placeholder="Filter by name"
          value={query}
          onChange={(e) => update(e.target.value)}
        />
        <span className="icons-count">{app.length} of {appIcons.length}</span>
      </div>
      <IconGroups icons={app} />
    </div>
  )
}
