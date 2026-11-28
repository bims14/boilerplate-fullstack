import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import {
  Clock3,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Volume2,
} from 'lucide-react'
import { initialPhone, phoneReducer, estimate, visibleOrders, filterSummary } from './model'
import { Phone } from './Phone'
import { useRecognition } from './useRecognition'
import { useSpeech } from './useSpeech'
import { canAnnounce, describeOrder, loadSpeechSettings, parseFastCommand } from './speech'
import { VoiceSettings } from './Settings'
import type { CommandIntent } from '../sandbox/engine'
import './voice.css'
const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
export function VoiceTestPage({ settingsPage = false }: { settingsPage?: boolean }) {
  const [state, dispatch] = useReducer(phoneReducer, undefined, () => initialPhone()),
    [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [speechSettings, setSpeechSettings] = useState(loadSpeechSettings),
    [timings, setTimings] = useState<number[]>([])
  const recognition = useRecognition(),
    speech = useSpeech(),
    request = useRef<AbortController | null>(null),
    pendingTiming = useRef<number | null>(null)
  const spoken = useRef(new Set<string>()),
    lastGeneration = useRef(state.generation)
  const current = visibleOrders(state).find((o) => o.id === (state.modalId ?? state.focusId))
  const speechFunctions = useRef(speech),
    recognitionFunctions = useRef(recognition)
  useEffect(() => {
    speechFunctions.current = speech
    recognitionFunctions.current = recognition
  })
  useEffect(() => {
    try {
      localStorage.setItem('drivee.speech.v1', JSON.stringify(speechSettings))
    } catch {
      /* private storage */
    }
  }, [speechSettings])
  useEffect(() => {
    if (!state.running) return
    const timer = setInterval(() => dispatch({ type: 'tick' }), 1000)
    return () => clearInterval(timer)
  }, [state.running])
  useEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (pendingTiming.current !== null) {
      const ms = performance.now() - pendingTiming.current
      pendingTiming.current = null
      setTimings((values) => [...values.slice(-19), Math.round(ms)])
    }
  }, [state.logs])
  useEffect(() => {
    if (settingsPage) recognitionFunctions.current.stop()
  }, [settingsPage])
  const committedGeneration = useRef(state.generation)
  useLayoutEffect(() => {
    committedGeneration.current = state.generation
  }, [state.generation])
  const settingsKey = JSON.stringify(speechSettings)
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!speechSettings.enabled || speechSettings.provider !== 'routerai') return
      const sample = initialPhone()
      const future = phoneReducer(sample, { type: 'inject', kind: 'great' })
      void speechFunctions.current.prewarm([
        ...future.orders.map((o) => describeOrder(o, speechSettings)),
        'Заказ принят. Едем к отправителю.',
        'Заказ пропущен.',
      ])
    }, 0)
    return () => {
      clearTimeout(timer)
      speechFunctions.current.cancelPrewarm()
    }
    // Settings are serialized so tick updates do not regenerate paid audio.
  }, [settingsKey, speechSettings])
  useEffect(() => {
    if (lastGeneration.current !== state.generation) {
      spoken.current.clear()
      lastGeneration.current = state.generation
      recognitionFunctions.current.stop()
      speechFunctions.current.stop()
    }
    if (!speechSettings.enabled) {
      recognitionFunctions.current.stop()
      speechFunctions.current.stop()
      return
    }
    if (!speechSettings.voiceControl) recognitionFunctions.current.stop()
    if (!canAnnounce(speechSettings, state) || recognition.status !== 'idle') {
      speechFunctions.current.stop()
      return
    }
    const latest = state.logs[0]
    if (!latest) return
    const key = `${state.generation}:${latest.id}`
    if (spoken.current.has(key)) return
    let message = ''
    if (
      latest.kind === 'incoming' ||
      (latest.kind === 'assistant' && latest.text.startsWith('Очень выгодный'))
    ) {
      const o = state.orders.find((o) => o.id === latest.orderId && o.status === 'feed')
      if (
        o &&
        estimate(o, state.settings).fits &&
        estimate(o, state.settings).tier !== 'ordinary' &&
        (speechSettings.frequency === 'normal' || estimate(o, state.settings).tier === 'great')
      )
        message = describeOrder(o, speechSettings)
    } else if (speechSettings.results && (latest.kind === 'assistant' || latest.kind === 'action')) {
      message = /Заказ #[\w-]+ принят/.test(latest.text)
        ? 'Заказ принят. Едем к отправителю.'
        : /Заказ #[\w-]+ пропущен/.test(latest.text)
          ? 'Заказ пропущен.'
          : latest.text
    }
    spoken.current.add(key)
    if (message) void speechFunctions.current.speak(message, speechSettings)
  }, [state, speechSettings, recognition.status])
  const binding = () => ({ orderId: current?.id, generation: state.generation })
  async function submit(command: string, context = binding()) {
    if (!command.trim() || busy || context.generation !== committedGeneration.current) return
    const start = performance.now(),
      intent = parseFastCommand(command)
    setError('')
    if (intent.kind) {
      pendingTiming.current = start
      dispatch({ type: 'command', text: command, ...context, intent })
      setText('')
      return
    }
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    try {
      const response = await fetch(base + '/api/v1/simulation/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: command }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      })
      if (!response.ok) throw new Error('Парсер недоступен. Типовые команды работают локально.')
      const parsed = (await response.json()) as CommandIntent
      if (context.generation !== committedGeneration.current) return
      pendingTiming.current = start
      dispatch({ type: 'command', text: command, ...context, intent: parsed })
      setText('')
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Ошибка команды')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  function startListening() {
    if (recognition.status !== 'idle') {
      recognition.stop()
      return
    }
    speech.stop()
    const context = binding()
    recognition.start((command) => void submit(command, context))
  }
  function reset() {
    recognition.stop()
    speech.stop()
    request.current?.abort()
    pendingTiming.current = null
    setBusy(false)
    setTimings([])
    dispatch({ type: 'reset' })
  }
  const preview = describeOrder(
    state.orders.find((o) => estimate(o, state.settings).tier === 'great') ??
      state.orders[1] ??
      state.orders[0],
    speechSettings,
  )
  if (settingsPage)
    return (
      <VoiceSettings
        settings={speechSettings}
        onChange={setSpeechSettings}
        preview={preview}
        onPreview={() => void speech.speak(preview, speechSettings)}
        error={speech.error}
        latency={speech.latency}
      />
    )
  const sortedTimings = [...timings].sort((a, b) => a - b),
    p95 = sortedTimings.length
      ? sortedTimings[Math.min(sortedTimings.length - 1, Math.ceil(sortedTimings.length * 0.95) - 1)]
      : null
  return (
    <main className="voice-page">
      <div className="voice-page-title">
        <div>
          <div className="eyebrow">ГОЛОСОВОЙ ПОМОЩНИК</div>
          <h1>Заказы на экране. Управление голосом.</h1>
          <p>Демонстрационная лента курьерских заказов и живой тест команд.</p>
        </div>
        <a href="#voice-settings" className="secondary">
          <Settings2 size={16} />
          Настройки озвучки
        </a>
      </div>
      <div className="voice-workspace">
        <aside className="voice-controls panel">
          <div className="voice-panel-heading">
            <h2>Сценарий теста</h2>
            <span>DEMO</span>
          </div>
          <p className="voice-hint">
            Все адреса, цены и события этой страницы — тестовый сценарий, отдельный от CSV-эксперимента.
          </p>
          <button className="voice-start primary" onClick={() => dispatch({ type: 'toggle' })}>
            {state.running ? <Pause size={16} /> : <Play size={16} />}{' '}
            {state.running ? 'Приостановить поток' : 'Запустить поток'}
          </button>
          <div className="voice-test-buttons">
            <button className="secondary" onClick={() => dispatch({ type: 'inject', kind: 'next' })}>
              <Plus size={15} />
              Добавить заказ
            </button>
            <button
              className="voice-great-button"
              disabled={Boolean(state.activeId)}
              onClick={() => dispatch({ type: 'inject', kind: 'great' })}
            >
              <Sparkles size={16} />
              Очень выгодный заказ
            </button>
            <button className="voice-reset" onClick={reset}>
              <RotateCcw size={14} />
              Начать заново
            </button>
          </div>
          <div className="voice-test-clock">
            <Clock3 size={15} />
            {Math.floor(state.time / 60)} мин {state.time % 60} с{' '}
            <span>{state.running ? 'Поток идёт' : 'На паузе'}</span>
          </div>
          <hr />
          <h3>Фильтры ленты</h3>
          <label className="voice-field">
            Минимальная цена заказа, ₽
            <input
              type="number"
              min="0"
              step="50"
              value={state.settings.minPrice}
              onChange={(e) => dispatch({ type: 'settings', settings: { minPrice: Number(e.target.value) } })}
            />
          </label>
          <label className="voice-field">
            Максимальная подача, км · 0 — без ограничения
            <input
              type="number"
              min="0"
              step="0.1"
              value={state.settings.maxPickup}
              onChange={(e) =>
                dispatch({ type: 'settings', settings: { maxPickup: Number(e.target.value) } })
              }
            />
          </label>
          <p className="voice-hint" role="status">
            {filterSummary(state.settings)}. В ленте: {visibleOrders(state).length}.
          </p>
          <button className="secondary" onClick={() => void submit('Сбрось фильтры')}>
            Сбросить фильтры
          </button>
          <p className="voice-hint">
            «Принимай заказы от 700 рублей» задаёт фильтр цены. Каждый заказ принимается отдельно командой
            «бери».
          </p>
          <hr />
          <h3>Когда подсвечивать</h3>
          <label className="voice-field">
            Выгодный заказ, от ₽/ч
            <input
              type="number"
              min="0"
              step="100"
              value={state.settings.goodRate}
              onChange={(e) => dispatch({ type: 'settings', settings: { goodRate: Number(e.target.value) } })}
            />
          </label>
          <label className="voice-field">
            Модальное окно, от ₽/ч
            <input
              type="number"
              min={state.settings.goodRate}
              step="100"
              value={state.settings.greatRate}
              onChange={(e) =>
                dispatch({ type: 'settings', settings: { greatRate: Number(e.target.value) } })
              }
            />
          </label>
          <label className="voice-field">
            Расходы, ₽/км
            <input
              type="number"
              min="0"
              value={state.settings.costPerKm}
              onChange={(e) =>
                dispatch({ type: 'settings', settings: { costPerKm: Number(e.target.value) } })
              }
            />
          </label>
          <label className="voice-field">
            Комиссия, %
            <input
              type="number"
              min="0"
              max="70"
              value={Math.round(state.settings.commission * 100)}
              onChange={(e) =>
                dispatch({ type: 'settings', settings: { commission: Number(e.target.value) / 100 } })
              }
            />
          </label>
          <p className="voice-hint">
            Оценка: цена минус расходы, делённые на время подачи и поездки. Модальное предложение живёт 8
            секунд модельного времени.
          </p>
          <div className="voice-color-legend">
            <span>
              <i />
              Обычный
            </span>
            <span>
              <i />
              Выгодный
            </span>
            <span>
              <i />
              Очень выгодный
            </span>
          </div>
        </aside>
        <section className="voice-phone-stage" aria-label="Эмулятор телефона">
          <div className="voice-device-label">
            <span />
            Устройство водителя <small>09:41 · Demo</small>
          </div>
          <Phone state={state} dispatch={dispatch} />
          <p className="voice-phone-caption">
            Нажмите на заказ, чтобы открыть предложение.
            <br />
            На паузе время ответа не истекает.
          </p>
        </section>
        <aside className="voice-assistant panel">
          <div className="voice-panel-heading">
            <h2>Тест управления</h2>
            <Mic size={18} />
          </div>
          <label className="voice-assistant-switch">
            <span>Помощник включён</span>
            <input
              type="checkbox"
              role="switch"
              checked={speechSettings.enabled}
              onChange={(e) => setSpeechSettings({ ...speechSettings, enabled: e.target.checked })}
            />
          </label>
          <button
            className={`voice-microphone ${recognition.status !== 'idle' ? 'listening' : ''}`}
            disabled={
              !recognition.supported || !speechSettings.enabled || !speechSettings.voiceControl || busy
            }
            onClick={startListening}
          >
            {recognition.status === 'idle' ? <Mic size={24} /> : <MicOff size={24} />}
            <strong>
              {recognition.status === 'requesting'
                ? 'Разрешите микрофон'
                : recognition.status === 'listening'
                  ? 'Слушаю… Нажмите, чтобы остановить'
                  : 'Нажмите и говорите'}
            </strong>
          </button>
          <p className="voice-hint">
            {recognition.supported
              ? 'Русский язык · микрофон включается только по кнопке'
              : 'В этом браузере нет SpeechRecognition. Используйте текстовый ввод или совместимый браузер.'}
          </p>
          {recognition.interim && <p className="voice-transcript">{recognition.interim}</p>}
          {(recognition.error || error || speech.error) && (
            <p className="voice-error" role="alert">
              {recognition.error || error || speech.error}
            </p>
          )}
          <form
            className="voice-command-form"
            onSubmit={(e) => {
              e.preventDefault()
              void submit(text)
            }}
          >
            <input
              aria-label="Команда для телефона"
              placeholder="Или напишите: «бери»"
              value={text}
              maxLength={1000}
              onChange={(e) => setText(e.target.value)}
            />
            <button aria-label="Отправить команду телефону" disabled={busy || !text.trim()}>
              <Send size={18} />
            </button>
          </form>
          <div className="voice-command-chips">
            {[
              'Бери',
              'Пропусти',
              'От 700 рублей',
              'Подача до 2 км',
              'Выгодные от 900',
              'Сбрось фильтры',
              'Подскажи ставку',
              'Сколько заработал',
            ].map((command) => (
              <button disabled={busy} key={command} onClick={() => void submit(command)}>
                {command}
              </button>
            ))}
          </div>
          <div className="voice-context">
            <span>Действия — для выбранного заказа; фильтры и настройки — для всей ленты.</span>
            <strong>{current ? `заказу #${current.id}` : 'выбранному заказу в ленте'}</strong>
          </div>
          <div className="voice-latency">
            <span>Распознанная команда → действие</span>
            <strong className={p95 !== null && p95 >= 500 ? 'slow' : ''}>
              {p95 === null ? '—' : `${p95} мс`}
              <small>p95 · {timings.length} замеров</small>
            </strong>
            <p>Без времени ASR. Цель — &lt;500 мс.</p>
            <span>Озвучка → начало звука</span>
            <strong className={speech.latency !== null && speech.latency >= 500 ? 'slow' : ''}>
              {speech.latency === null ? '—' : `${speech.latency} мс`}
            </strong>
            <p>
              {speech.preparing
                ? 'Готовим аудио заранее…'
                : speechSettings.provider === 'routerai'
                  ? 'Eleven Flash v2.5 · RouterAI · кэш аудио'
                  : 'Синтез браузером'}
            </p>
          </div>
          <div className="voice-log-heading">
            <h3>Журнал действий</h3>
            <span>{state.logs.length}</span>
          </div>
          <div className="voice-log" role="log" aria-label="Журнал голосового теста">
            {state.logs.slice(0, 25).map((entry) => (
              <div key={entry.id} className={entry.kind}>
                <time>
                  {String(Math.floor(entry.at / 60)).padStart(2, '0')}:
                  {String(entry.at % 60).padStart(2, '0')}
                </time>
                <p>
                  {entry.kind === 'command' ? 'Вы: ' : entry.kind === 'assistant' ? 'Помощник: ' : ''}
                  {entry.text}
                </p>
              </div>
            ))}
          </div>
          <button className="voice-preview-link" onClick={() => void speech.speak(preview, speechSettings)}>
            <Volume2 size={15} />
            Прослушать пример
          </button>
        </aside>
      </div>
    </main>
  )
}
