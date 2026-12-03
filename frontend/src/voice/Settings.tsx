import { ChevronLeft, Play, Volume2, Mic, SlidersHorizontal, ScrollText } from 'lucide-react'
import type { PhoneSettings } from './model'
import { speechModels, type SpeechSettings } from './speech'
export function BidTimingSettings({
  settings,
  onChange,
}: {
  settings: PhoneSettings
  onChange: (s: Partial<PhoneSettings>) => void
}) {
  return (
    <div>
      <label className="voice-field">
        Ответ пассажира: минимум, с
        <input
          type="number"
          min="0.1"
          max="30"
          step="0.1"
          value={settings.bidDelayMin}
          onChange={(e) => onChange({ bidDelayMin: Number(e.target.value) })}
        />
      </label>
      <label className="voice-field">
        Ответ пассажира: максимум, с
        <input
          type="number"
          min="0.1"
          max="30"
          step="0.1"
          value={settings.bidDelayMax}
          onChange={(e) => onChange({ bidDelayMax: Number(e.target.value) })}
        />
      </label>
      <p className="voice-hint">
        Для каждой новой ставки случайно выбирается задержка в этом диапазоне. Изменение настроек не меняет
        уже ожидаемый ответ.
      </p>
    </div>
  )
}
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
          ['shortAnnouncement', 'Короткое объявление'],
          ['echoCancellation', 'Эхоподавление микрофона'],
          ['wakeWordEnabled', 'Кодовое слово «дима» в ленте'],
        ] as const
      ).map(([key, title]) => (
        <label className="speech-toggle" key={key}>
          <span>
            <strong>{title}</strong>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={key === 'echoCancellation' && s.bargeIn ? true : s[key]}
            disabled={key === 'echoCancellation' && s.bargeIn}
            onChange={() => onChange({ ...s, [key]: !s[key] })}
          />
        </label>
      ))}
      <p className="voice-hint">
        В режиме смарт-уведомлений с перебиванием микрофон работает параллельно с озвучкой. Начало речи сразу
        ставит объявление на паузу. Скажите «Дима, бери», «Дима, пропусти» или «Дима, повысь на 50 рублей».
        «Стоп» останавливает озвучку, «повтори» запускает её заново. Непонятная команда возобновляет
        объявление. Эхоподавление, подавление шума и регулировка усиления включены для этого режима. Локальный
        Silero VAD выделяет реплики; аудио реплики передаётся через сервер в RouterAI. В ленте после «Дима»
        есть 5 секунд на начало команды, завершение определяется паузой, а после ответа — 8 секунд на
        продолжение. Максимальная речь — 60 секунд. Обращение «Дима» снижает риск реакции на фоновую речь, но
        не определяет личность говорящего. Скрытие вкладки выключает микрофон.
      </p>
    </div>
  )
}
export function VoiceSettings({
  bidSettings,
  onBidSettings,
  settings: s,
  onChange,
  onPreview,
  preview,
  error,
  latency,
}: {
  bidSettings: PhoneSettings
  onBidSettings: (s: Partial<PhoneSettings>) => void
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
    { key: 'results', title: 'Результаты действий', description: 'Принятие и ставка' },
  ]
  const toggle = (key: keyof SpeechSettings) => onChange({ ...s, [key]: !s[key] })
  const numericFields: { key: keyof PhoneSettings; title: string; step: number }[] = [
    { key: 'minPrice', title: 'Минимальная цена заказа, ₽', step: 50 },
    { key: 'maxPickup', title: 'Максимальная подача, км · 0 — без ограничения', step: 0.1 },
    { key: 'nearbyKm', title: 'Смарт-уведомление рядом, до км · 0 — выключить', step: 0.1 },
    { key: 'goodRate', title: 'Выгодный заказ, от ₽/ч', step: 100 },
    { key: 'greatRate', title: 'Очень выгодный заказ, от ₽/ч', step: 100 },
    { key: 'costPerKm', title: 'Расходы, ₽/км', step: 1 },
    { key: 'commission', title: 'Комиссия, %', step: 1 },
  ]
  return (
    <main className="voice-settings-page">
      <div className="voice-page-title">
        <div>
          <div className="eyebrow">СМАРТ-УВЕДОМЛЕНИЯ</div>
          <h1>Все настройки</h1>
          <p>Голосовое управление, озвучка и параметры симуляции в одном месте.</p>
        </div>
        <nav className="voice-section-nav" aria-label="Разделы смарт-уведомлений">
          <a href="#voice" className="secondary">
            <ChevronLeft size={16} />К тестированию
          </a>
          <a href="#voice-logs" className="secondary">
            <ScrollText size={16} />
            Журнал и диагностика
          </a>
        </nav>
      </div>
      <p className="voice-hint">
        Изменения применяются сразу. Возврат к тесту сохраняет текущие заказы и журнал.
      </p>
      <div className="voice-settings-grid">
        <section className="voice-settings-card panel" aria-labelledby="voice-control-settings">
          <h2 id="voice-control-settings">
            <Mic size={20} />
            Голосовое управление
          </h2>
          <label className="speech-master">
            <strong>Включить помощника</strong>
            <input type="checkbox" role="switch" checked={s.enabled} onChange={() => toggle('enabled')} />
          </label>
          <label className="speech-toggle">
            <span>
              <strong>Управление заказами голосом</strong>
              <small>Принимать, пропускать и отправлять ставки</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={s.voiceControl}
              onChange={() => toggle('voiceControl')}
            />
          </label>
          <label className="speech-select">
            Голосовой движок
            <select
              value={s.engine}
              onChange={(e) => onChange({ ...s, engine: e.target.value as SpeechSettings['engine'] })}
            >
              <option value="routerai">Текущий · RouterAI / браузер</option>
              <option value="yandex">Яндекс · Realtime агент</option>
            </select>
          </label>
          {s.engine === 'yandex' && (
            <p className="voice-hint">
              Вернитесь к тестированию и нажмите «Подключить Диму · Яндекс». Распознавание работает через
              Яндекс, озвучка — служебным каналом сохранённого агента. В ленте обращайтесь «Дима», во время
              входящего заказа можно сказать «прими», «пропусти» или «повысь на 50 рублей». Скрытие вкладки
              отключает микрофон.
            </p>
          )}
          {s.engine !== 'yandex' && (
            <>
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
              <label className="speech-select">
                Распознавание речи · RouterAI
                <select
                  value={s.sttModel}
                  onChange={(e) => onChange({ ...s, sttModel: e.target.value as SpeechSettings['sttModel'] })}
                >
                  <option value="openai/whisper-large-v3-turbo">Whisper Large v3 Turbo · основной</option>
                  <option value="openai/gpt-4o-mini-transcribe">
                    GPT-4o mini Transcribe · дополнительный
                  </option>
                </select>
              </label>
              <details className="voice-settings-help">
                <summary>Как включается микрофон</summary>
                <p>
                  Кодовые слова требуют фонового микрофона. При скрытии вкладки прослушивание останавливается.
                  У смарт-уведомления приоритет; во время торгов и активной поездки фон выключен. В ленте
                  используется локальный VAD и RouterAI STT. Ручной ввод по кнопке сохраняет распознавание
                  браузера.
                </p>
              </details>
            </>
          )}
        </section>
        <section className="voice-settings-card panel" aria-labelledby="voice-speech-settings">
          <h2 id="voice-speech-settings">
            <Volume2 size={20} />
            Озвучка
          </h2>
          {s.engine !== 'yandex' && (
            <SpeechSpeed rate={s.rate} onChange={(rate) => onChange({ ...s, rate })} />
          )}
          <h3>Что читать в заказе</h3>
          {fields
            .filter((f) => f.key !== 'voiceControl')
            .map((f) => (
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
          <h3>Подробность</h3>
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
          {s.engine !== 'yandex' && (
            <label className="speech-select">
              Синтез речи
              <select
                value={s.provider}
                onChange={(e) => onChange({ ...s, provider: e.target.value as SpeechSettings['provider'] })}
              >
                <option value="routerai">RouterAI</option>
                <option value="browser">Браузер · без запроса к RouterAI</option>
              </select>
            </label>
          )}
          {s.engine !== 'yandex' && s.provider === 'routerai' && (
            <label className="speech-select">
              Модель Text to Speech
              <select
                value={s.model}
                onChange={(e) => onChange({ ...s, model: e.target.value as SpeechSettings['model'] })}
              >
                {speechModels.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {s.engine === 'yandex' && (
            <p className="voice-hint">
              Озвучка через сохранённого агента Яндекса. По умолчанию: Денис, разговорное амплуа.
            </p>
          )}
          <button className="speech-preview" onClick={onPreview} disabled={!preview || s.engine === 'yandex'}>
            <Play size={15} />
            Прослушать пример
          </button>
          <div className="speech-example">
            <strong>Текст объявления</strong>
            <p>{preview || 'Все поля выключены — голосовые предложения отключены.'}</p>
          </div>
          {error && (
            <p role="alert" className="voice-error">
              {error}
            </p>
          )}
          {latency !== null && <p className="voice-hint">До начала звука: {latency} мс.</p>}
          <p className="voice-hint">
            {s.engine === 'yandex'
              ? 'Распознавание и озвучка агента оплачиваются из баланса Яндекса.'
              : 'Облачная озвучка оплачивается из баланса RouterAI.'}
          </p>
        </section>
        <section className="voice-settings-card panel" aria-labelledby="voice-order-settings">
          <h2 id="voice-order-settings">
            <SlidersHorizontal size={20} />
            Заказы и симуляция
          </h2>
          <div className="voice-order-settings-grid">
            {numericFields.map(({ key, title, step }) => (
              <label className="voice-field" key={key}>
                {title}
                <input
                  type="number"
                  min="0"
                  max={key === 'commission' ? 70 : undefined}
                  step={step}
                  value={key === 'commission' ? Math.round(bidSettings[key] * 100) : bidSettings[key]}
                  onChange={(e) =>
                    onBidSettings({ [key]: Number(e.target.value) / (key === 'commission' ? 100 : 1) })
                  }
                />
              </label>
            ))}
          </div>
          <button className="secondary" onClick={() => onBidSettings({ minPrice: 0, maxPickup: 0 })}>
            Сбросить фильтры
          </button>
          <p className="voice-hint">
            Комиссия и расходы участвуют в расчёте суммы, которая останется водителю, и в сравнении заказов.
          </p>
          <h3>Торги с пассажиром</h3>
          <BidTimingSettings settings={bidSettings} onChange={onBidSettings} />
          <p className="voice-hint">
            Небольшая надбавка принимается чаще: +5% ≈ 90%, +20% ≈ 55%. Это синтетическая модель. Шанс
            согласия и результат видны в заказе и журнале.
          </p>
        </section>
      </div>
    </main>
  )
}
