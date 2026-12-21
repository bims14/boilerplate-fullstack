import { useEffect, useRef } from 'react'

export function PhoneMenu({
  open,
  onClose,
  onOrders,
}: {
  open: boolean
  onClose: () => void
  onOrders: () => void
}) {
  const drawer = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    drawer.current?.focus()
    return () => previous?.focus()
  }, [open])
  const items = [
    { label: 'Заказы', icon: 5, action: onOrders },
    { label: 'Мой кабинет', icon: 6 },
    { label: 'Межгород', icon: 7 },
    { label: 'Разрешение на такси', icon: 8, accent: true },
    { label: 'Безопасность', icon: 9 },
    { label: 'Настройки', icon: 10, href: '#voice-settings' },
    { label: 'Опции заказов', icon: 11, href: '#voice-settings' },
    { label: 'Помощь', icon: 12 },
    { label: 'Служба поддержки', icon: 13 },
    { label: 'Онлайн-регистрация', icon: 14 },
    { label: 'Мои цели', icon: 15 },
  ]
  return (
    <div className={`phone-menu-layer ${open ? 'is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <button className="phone-menu-backdrop" aria-label="Закрыть меню" tabIndex={-1} onClick={onClose} />
      <section
        ref={drawer}
        className="phone-menu"
        role="dialog"
        aria-modal={open || undefined}
        aria-label="Меню приложения"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
          if (event.key === 'Tab') {
            const controls = drawer.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')
            const first = controls?.[0],
              last = controls?.[controls.length - 1]
            if (
              event.shiftKey &&
              (document.activeElement === first || document.activeElement === drawer.current)
            ) {
              event.preventDefault()
              last?.focus()
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault()
              first?.focus()
            }
          }
        }}
      >
        <button
          className="phone-menu-profile"
          onClick={onClose}
          aria-label="Закрыть меню и вернуться к заказам"
        >
          <span className="phone-menu-avatar">
            <img src="/voice/navigation/menu-imgPortrait01.png" alt="" />
          </span>
          <span>
            <strong>Айаал</strong>
            <small>
              <span aria-label="Рейтинг">
                {[0, 1, 2, 3, 4].map((i) => (
                  <img key={i} src="/voice/navigation/menu-img3.svg" alt="" />
                ))}
              </span>{' '}
              5.0 (98)
            </small>
          </span>
          <img src="/voice/navigation/menu-img4.svg" alt="" />
        </button>
        <nav aria-label="Разделы приложения">
          {items.map(({ label, icon, action, href }) =>
            href ? (
              <a key={label} href={href} onClick={onClose}>
                <span className="phone-menu-icon">
                  <img src={`/voice/navigation/menu-img${icon}.svg`} alt="" />
                </span>
                <span>{label}</span>
              </a>
            ) : (
              <button
                key={label}
                disabled={!action}
                title={!action ? 'Недоступно в демо' : undefined}
                onClick={() => {
                  action?.()
                  onClose()
                }}
              >
                <span className="phone-menu-icon">
                  <img src={`/voice/navigation/menu-img${icon}.svg`} alt="" />
                </span>
                <span>{label}</span>
              </button>
            ),
          )}
        </nav>
        <div className="phone-menu-bottom">
          <button className="phone-menu-driver" disabled title="Недоступно в демо">
            Стать водителем
          </button>
          <div className="phone-menu-socials">
            <span className="phone-menu-vk" aria-label="ВКонтакте">
              <img src="/voice/navigation/menu-img16.svg" alt="" />
              <img src="/voice/navigation/menu-img17.svg" alt="" />
            </span>
            <span className="phone-menu-telegram" aria-label="Telegram">
              <img src="/voice/navigation/menu-imgVector9.svg" alt="" />
              <img src="/voice/navigation/menu-imgTelegram.svg" alt="" />
              {[10, 11, 12, 13, 14].map((i) => (
                <img key={i} src={`/voice/navigation/menu-imgVector${i}.svg`} alt="" />
              ))}
            </span>
          </div>
        </div>
        <div className="phone-menu-home" aria-hidden="true" />
      </section>
    </div>
  )
}
