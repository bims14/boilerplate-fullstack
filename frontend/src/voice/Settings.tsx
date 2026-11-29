import { ChevronLeft, Play, Volume2 } from 'lucide-react'
import type { SpeechSettings } from './speech'
export function SpeechSpeed({ rate, onChange }: { rate: number; onChange: (rate: number) => void }) {
  return (
    <label className="speech-select">
      Скорость озвучки
      <select value={rate} onChange={(e) => onChange(Number(e.target.value))}>
        {[0.75, 1, 1.25, 1.5, 1.75, 2].map((value) => (
          <option key={value} value={value}>
            {value === 1 ? '1× · обычная' : `${value}×`}
          </option>
        ))}
      </select>
    </label>
  )
}
export function SmartNotificationControls({
  settings: s,
  onChange,
}: {
  settings: SpeechSettings
  onChange: (s: SpeechSettings) => void
}) {
  return (
    <div>
      {(
        [
          ['bargeIn', 'Перебивать объявление голосом'],
          ['duckSpeech', 'Приглушать озвучку при речи'],
          ['shortAnnouncement', 'Короткое объявление'],
          ['echoCancellation', 'Эхоподавление микрофона'],
        ] as const
      ).map(([key, title]) => (
        <label className="speech-toggle" key={key}>
          <span>
            <strong>{title}</strong>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={s[key]}
            disabled={(key === 'duckSpeech' || key === 'echoCancellation') && !s.bargeIn}
            onChange={() => onChange({ ...s, [key]: !s[key] })}
          />
        </label>
      ))}
      <p className="voice-hint">
        Коротко: цена, подача и время, если включены. В режиме перебивания комментарий не озвучивается. При
        распознавании речи MP3 приглушается, браузерный голос приостанавливается. Для динамика включите
        эхоподавление; результат зависит от браузера и устройства. С гарнитурой его можно отключить.
      </p>
    </div>
  )
}
export function VoiceSettings({
  settings: s,
  onChange,
  onPreview,
  preview,
  error,
  latency,
}: {
  settings: SpeechSettings
  onChange: (s: SpeechSettings) => void
  onPreview: () => void
  preview: string
  error: string
  latency: number | null
}) {
  const fields: { key: keyof SpeechSettings; title: string; description: string }[] = [
    { key: 'pointA', title: 'Точка А — откуда забрать', description: 'Адрес подачи' },
    { key: 'pointB', title: 'Точка Б — куда ехать', description: 'Адрес или район назначения' },
    { key: 'price', title: 'Цена пассажира', description: 'Сумма, указанная в заказе' },
    {
      key: 'voiceControl',
      title: 'Управление заказами голосом',
      description: 'Принимать, пропускать и отправлять ставки',
    },
    { key: 'pickup', title: 'Подача до пассажира', description: 'Расстояние и примерное время' },
    { key: 'duration', title: 'Длительность поездки', description: 'Примерное время в пути' },
    { key: 'payment', title: 'Способ оплаты', description: 'Если указан в заказе' },
    {
      key: 'comment',
      title: 'Комментарий к заказу',
      description: 'Может быть длинным, выключен по умолчанию',
    },
    { key: 'results', title: 'Результаты действий', description: 'Принятие, ставка и завершение' },
  ]
  const toggle = (key: keyof SpeechSettings) => onChange({ ...s, [key]: !s[key] })
  return (
    <main className="voice-settings-page">
      <div className="voice-page-title">
        <div>
          <div className="eyebrow">НАСТРОЙКИ ПОМОЩНИКА</div>
          <h1>Говорить только о важном</h1>
          <p>Настройте, что слышит водитель перед выбором заказа.</p>
        </div>
        <a href="#voice" className="secondary">
          <ChevronLeft size={16} />К смарт-уведомлениям
        </a>
      </div>
      <div className="voice-settings-layout">
        <section className="voice-settings-phone panel">
          <h2>
            <Volume2 size={19} />
            Голосовой ИИ
          </h2>
          <label className="speech-master">
            <strong>Включить помощника</strong>
            <input type="checkbox" role="switch" checked={s.enabled} onChange={() => toggle('enabled')} />
          </label>
          <h3>Что озвучивать в новом заказе</h3>
          <p>Выберите, что важно услышать перед ставкой.</p>
          {fields.map((f) => (
            <label key={f.key} className="speech-toggle">
              <span>
                <strong>{f.title}</strong>
                <small>{f.description}</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={Boolean(s[f.key])}
                onChange={() => toggle(f.key)}
              />
            </label>
          ))}
          <label className="speech-select">
            Режим микрофона
            <select
              value={s.listeningMode}
              onChange={(e) =>
                onChange({ ...s, listeningMode: e.target.value as SpeechSettings['listeningMode'] })
              }
            >
              <option value="button">По кнопке</option>
              <option value="smart">Смарт-уведомления · ответ голосом</option>
            </select>
          </label>
          <SmartNotificationControls settings={s} onChange={onChange} />
          <SpeechSpeed rate={s.rate} onChange={(rate) => onChange({ ...s, rate })} />
          <h3>Как говорить</h3>
          <div className="speech-segments">
            {(['brief', 'full'] as const).map((mode) => (
              <button key={mode} aria-pressed={s.mode === mode} onClick={() => onChange({ ...s, mode })}>
                {mode === 'brief' ? 'Кратко' : 'Подробно'}
              </button>
            ))}
          </div>
          <label className="speech-toggle">
            <span>
              <strong>Тихо во время поездки</strong>
              <small>Без новых заказов и сумм при пассажире</small>
            </span>
            <input type="checkbox" role="switch" checked={s.quietTrip} onChange={() => toggle('quietTrip')} />
          </label>
          <label className="speech-select">
            Частота рекомендаций
            <select
              value={s.frequency}
              onChange={(e) => onChange({ ...s, frequency: e.target.value as SpeechSettings['frequency'] })}
            >
              <option value="normal">Обычно</option>
              <option value="rare">Реже — только очень выгодные</option>
            </select>
          </label>
          <label className="speech-select">
            Язык<span>Русский</span>
          </label>
          <label className="speech-select">
            Синтез речи
            <select
              value={s.provider}
              onChange={(e) => onChange({ ...s, provider: e.target.value as SpeechSettings['provider'] })}
            >
              <option value="routerai">RouterAI · Eleven Flash v2.5</option>
              <option value="browser">Браузер · без запроса к RouterAI</option>
            </select>
          </label>
          <button className="speech-preview" onClick={onPreview} disabled={!preview}>
            <Play size={15} />
            Прослушать пример
          </button>
          <div className="speech-example">
            <strong>Пример с выбранными полями</strong>
            <p>{preview || 'Все поля выключены — голосовые предложения отключены.'}</p>
          </div>
          {error && (
            <p role="alert" className="voice-error">
              {error}
            </p>
          )}
          {latency !== null && (
            <p className="voice-hint">До начала звука: {latency} мс. Цель — меньше 500 мс.</p>
          )}
          <p className="voice-settings-saved">Изменения сохраняются автоматически в этом браузере</p>
        </section>
        <aside className="voice-settings-notes">
          <article className="panel">
            <h2>Озвучка не меняет фильтры</h2>
            <p>
              Настройки этой страницы влияют только на речь. Минимальная цена, расходы и подача находятся в
              параметрах заказов на странице теста.
            </p>
          </article>
          <article className="panel">
            <h2>Коротко или подробно</h2>
            <p>
              В кратком режиме произносим начало адреса. В подробном — весь адрес и включённые детали.
              Выключенные поля не возвращаются в речь.
            </p>
          </article>
          <article className="panel">
            <h2>Быстрый ответ</h2>
            <p>
              Типовые команды разбираются локально, без LLM и сетевого запроса. Озвучка подготовленных реплик
              берётся из кэша. Для новых реплик облачная генерация может занять больше 500 мс.
            </p>
            <p>
              Выбрана русская модель{' '}
              <a
                href="https://routerai.ru/models/elevenlabs/eleven-flash-v2.5"
                target="_blank"
                rel="noreferrer"
              >
                Eleven Flash v2.5
              </a>
              , голос George. Облачная озвучка оплачивается из баланса RouterAI.
            </p>
          </article>
          <article className="panel">
            <h2>Явное управление микрофоном</h2>
            <p>
              По умолчанию запись начинается по кнопке. Во втором режиме микрофон включается только для
              открытого смарт-уведомления и выключается при его закрытии, принятии или через 15 секунд
              реального времени. Обычное открытие карточки не включает запись. При включённом перебивании
              можно ответить во время объявления; при выключенном микрофон ждёт окончания озвучки. Браузер
              запросит доступ при первом использовании; распознавание может использовать сервис браузера.
            </p>
          </article>
          <article className="panel">
            <h2>Пример ничего не отправляет</h2>
            <p>
              Прослушивание примера не принимает заказ и не отправляет ставку. При выключении всех полей
              пример пустой и не озвучивается.
            </p>
          </article>
        </aside>
      </div>
    </main>
  )
}
