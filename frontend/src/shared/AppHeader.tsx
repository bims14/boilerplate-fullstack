import { FlaskConical, MapPinned, Mic } from 'lucide-react'
import './header.css'
export type Page = 'experiment' | 'sandbox' | 'voice'
export function AppHeader({ page }: { page: Page }) {
  const links = [
    { id: 'experiment', name: 'Эксперимент', icon: FlaskConical },
    { id: 'sandbox', name: 'Песочница города', icon: MapPinned },
    { id: 'voice', name: 'Смарт-уведомления', icon: Mic },
  ] as const
  return (
    <header className="shared-header">
      <a className="shared-brand" href="#experiment" aria-label="Drivee Lab">
        drivee<span>lab</span>
      </a>
      <nav aria-label="Основная навигация">
        {links.map((link) => (
          <a key={link.id} href={`#${link.id}`} aria-current={page === link.id ? 'page' : undefined}>
            <link.icon size={17} />
            {link.name}
          </a>
        ))}
      </nav>
      <span className="shared-environment">
        <i />
        Лаборатория водителя
      </span>
    </header>
  )
}
