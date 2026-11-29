import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import {
  Clock3,
  ScrollText,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
} from 'lucide-react'
import {
  initialPhone,
  phoneReducer,
  estimate,
  visibleOrders,
  filterSummary,
  loadBidTiming,
  rankedOrders,
  type PhoneAction,
} from './model'
import { downloadVoiceLogs } from './exportLogs'
import { VoiceLogs } from './Logs'
import { Phone } from './Phone'
import { useRecognition } from './useRecognition'
import { useWakeWord, type FeedBinding } from './useWakeWord'
import { useSmartListening } from './useSmartListening'
import { useSpeech } from './useSpeech'
import { canAnnounce, describeSmartOrder, loadSpeechSettings, parseFastCommand } from './speech'
import { VoiceSettings } from './Settings'
import type { CommandIntent } from '../sandbox/engine'
import './voice.css'
const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
export function VoiceTestPage({
  settingsPage = false,
  logsPage = false,
}: {
  settingsPage?: boolean
  logsPage?: boolean
}) {
  const [state, reduce] = useReducer(phoneReducer, undefined, () => {
      const s = initialPhone()
      Object.assign(s.settings, loadBidTiming())
      return s
    }),
    [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const dispatch = useCallback((action: PhoneAction) => {
    if (action.type === 'bid' || (action.type === 'command' && action.intent.kind === 'bid'))
      reduce({ ...action, bidDelayRoll: Math.random() })
    else reduce(action)
  }, [])
  const [speechSettings, setSpeechSettings] = useState(loadSpeechSettings),
    [timings, setTimings] = useState<number[]>([])
  const recognition = useRecognition(),
    speech = useSpeech(),
    request = useRef<AbortController | null>(null),
    pendingTiming = useRef<number | null>(null)
  const spoken = useRef(new Set<string>()),
    lastGeneration = useRef(state.generation)
  const pendingBid = state.orders.find((o) => o.status === 'bid')
  const pendingId = pendingBid?.id,
    pendingAttempt = pendingBid?.bidAttempt,
    pendingDelay = pendingBid?.bidDelayMs
  useEffect(() => {
    if (!pendingId || !pendingAttempt) return
    const timer = setTimeout(
      () =>
        dispatch({
          type: 'bid-result',
          id: pendingId,
          generation: state.generation,
          attempt: pendingAttempt,
          roll: Math.random(),
        }),
      pendingDelay,
    )
    return () => clearTimeout(timer)
  }, [pendingId, pendingAttempt, pendingDelay, state.generation, dispatch])
  useEffect(() => {
    try {
      localStorage.setItem(
        'drivee.bid.v1',
        JSON.stringify({ min: state.settings.bidDelayMin, max: state.settings.bidDelayMax }),
      )
    } catch {
      /* private storage */
    }
  }, [state.settings.bidDelayMin, state.settings.bidDelayMax])
  const current = pendingBid ?? visibleOrders(state).find((o) => o.id === (state.modalId ?? state.focusId))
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
  useEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (pendingTiming.current !== null) {
      const ms = performance.now() - pendingTiming.current
      pendingTiming.current = null
      setTimings((values) => [...values.slice(-19), Math.round(ms)])
    }
  }, [state.logs])
  useEffect(() => {
    if (settingsPage || logsPage) recognitionFunctions.current.stop()
  }, [settingsPage, logsPage])
  const committedGeneration = useRef(state.generation)
  useLayoutEffect(() => {
    committedGeneration.current = state.generation
  }, [state.generation])
  const smartWindow =
    !settingsPage &&
    !logsPage &&
    speechSettings.enabled &&
    speechSettings.voiceControl &&
    speechSettings.listeningMode === 'smart' &&
    recognition.supported &&
    Boolean(current) &&
    state.modalUntil !== undefined &&
    !state.activeId &&
    !pendingBid
  const smartPhase = useSmartListening({
    session: smartWindow ? `${state.generation}:${state.modalId}:${current?.bidAttempt ?? 0}` : null,
    recognition,
    stopSpeech: speech.stop,
    bargeIn: speechSettings.bargeIn,
    duckSpeech: speechSettings.duckSpeech,
    echoCancellation: speechSettings.echoCancellation,
    duck: speech.duck,
    announce: (onFinished) => {
      if (
        !current ||
        !canAnnounce(speechSettings, state) ||
        (speechSettings.frequency === 'rare' && estimate(current, state.settings).tier !== 'great')
      ) {
        onFinished()
        return
      }
      const key = `offer:${state.generation}:${state.modalId}:${current.bidAttempt ?? 0}`
      if (spoken.current.has(key)) {
        onFinished()
        return
      }
      spoken.current.add(key)
      void speech.speak(
        current.bidResult === 'rejected' && speechSettings.results
          ? `Пассажир отклонил ${current.bid} рублей. Можно предложить другую цену.`
          : describeSmartOrder(current, speechSettings, state.modalReason === 'nearby'),
        speechSettings,
        onFinished,
      )
    },
    onCommand: (command) => {
      const intent = parseFastCommand(command)
      if (!['accept', 'skip', 'bid'].includes(intent.kind) || intent.orderIndex !== undefined) return false
      pendingTiming.current = performance.now()
      dispatch({
        type: 'command',
        text: command,
        orderId: state.modalId,
        generation: state.generation,
        intent,
        smartOnly: true,
      })
      return true
    },
    onTimeout: () =>
      dispatch({ type: 'close', id: state.modalId, generation: state.generation, automatic: true }),
  })
  useEffect(() => {
    recognitionFunctions.current.stop()
  }, [speechSettings.listeningMode])
  useEffect(() => {
    if (!state.running) return
    const timer = setInterval(
      () => dispatch({ type: 'tick', holdOffer: smartWindow && smartPhase !== 'listening' }),
      1000,
    )
    return () => clearInterval(timer)
  }, [state.running, smartWindow, smartPhase, dispatch])
  // Cancel both playing and still-loading speech whenever the displayed offer changes.
  const displayedOffer = `${state.generation}:${settingsPage ? 'settings' : logsPage ? 'logs' : (state.modalId ?? 'none')}`
  useLayoutEffect(() => () => speechFunctions.current.stop(), [displayedOffer])
  const wakeEnabled =
    !speech.speaking &&
    speechSettings.enabled &&
    speechSettings.voiceControl &&
    speechSettings.wakeWordEnabled &&
    recognition.supported &&
    !settingsPage &&
    !logsPage &&
    !smartWindow &&
    !pendingBid &&
    !state.activeId &&
    (state.tab === 'feed' || state.tab === 'priority')
  const {
    phase: wakePhase,
    remaining: wakeRemaining,
    draft: wakeDraft,
  } = useWakeWord({
    enabled: wakeEnabled,
    generation: state.generation,
    recognition,
    getBinding: binding,
    onCommand: (command, context) => {
      void submit(command, context)
      const intent = parseFastCommand(command)
      const selected =
        intent.kind === 'select' && intent.orderIndex !== undefined
          ? context.feedIds[intent.orderIndex - 1]
          : undefined
      return selected ? { ...context, orderId: selected } : context
    },
    stopSpeech: speech.stop,
    echoCancellation: speechSettings.echoCancellation,
    onFragment: (transcript, draft) =>
      dispatch({
        type: 'diagnostic',
        text: 'Фрагмент голосовой команды.',
        details: { transcript, draft, capturedAt: new Date().toISOString() },
      }),
    onIncomplete: (draft) =>
      dispatch({
        type: 'diagnostic',
        text: 'Окно команд завершено: фраза неполная, действие не выполнено.',
        details: { draft, capturedAt: new Date().toISOString() },
      }),
    onWake: (transcript) =>
      dispatch({
        type: 'diagnostic',
        text: 'Кодовое слово распознано; окно команд 10 секунд.',
        details: { transcript, capturedAt: new Date().toISOString() },
      }),
  })
  const settingsKey = JSON.stringify(speechSettings)
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!speechSettings.enabled || speechSettings.provider !== 'routerai') return
      const sample = initialPhone()
      const future = phoneReducer(sample, { type: 'inject', kind: 'great' })
      void speechFunctions.current.prewarm([
        ...future.orders.map((o) => describeSmartOrder(o, speechSettings, false)),
        describeSmartOrder(
          phoneReducer(sample, { type: 'inject', kind: 'nearby' }).orders[2],
          speechSettings,
          true,
        ),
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
    if (settingsPage || logsPage || !speechSettings.enabled) {
      recognitionFunctions.current.stop()
      speechFunctions.current.stop()
      return
    }
    if (!speechSettings.voiceControl) recognitionFunctions.current.stop()
    if (smartWindow) return
    if (
      !canAnnounce(speechSettings, state) ||
      wakePhase === 'command' ||
      (recognition.status !== 'idle' && !speechSettings.wakeWordEnabled)
    ) {
      speechFunctions.current.stop()
      return
    }
    // Speak only the smart offer currently shown, once per order. New feed arrivals
    // must not interrupt it or create a backlog that plays after the dialog closes.
    if (state.modalId) {
      if (state.modalUntil === undefined) return
      const key = `offer:${state.generation}:${state.modalId}:${current?.bidAttempt ?? 0}`
      if (spoken.current.has(key)) return
      spoken.current.add(key)
      const order = visibleOrders(state).find((o) => o.id === state.modalId)
      if (
        order &&
        (speechSettings.frequency === 'normal' || estimate(order, state.settings).tier === 'great')
      )
        void speechFunctions.current.speak(
          describeSmartOrder(order, speechSettings, state.modalReason === 'nearby'),
          speechSettings,
        )
      return
    }
    const latest = state.logs[0]
    if (!latest) return
    const key = `${state.generation}:${latest.id}`
    if (spoken.current.has(key)) return
    let message = ''
    const isOfferLog = latest.text.startsWith('Очень выгодный') || latest.text.startsWith('Заказ рядом')
    if (!isOfferLog && speechSettings.results && (latest.kind === 'assistant' || latest.kind === 'action')) {
      message = latest.text.startsWith('Пассажир')
        ? latest.text
        : /Заказ #[\w-]+ принят/.test(latest.text)
          ? 'Заказ принят. Едем к отправителю.'
          : /Заказ #[\w-]+ пропущен/.test(latest.text)
            ? 'Заказ пропущен.'
            : latest.text
    }
    spoken.current.add(key)
    if (message) void speechFunctions.current.speak(message, speechSettings)
  }, [state, speechSettings, recognition.status, smartWindow, current, wakePhase, settingsPage, logsPage])
  const lastErrors = useRef<Record<string, string>>({})
  useEffect(() => {
    const errors = { recognition: recognition.error || '', speech: speech.error || '', command: error }
    for (const [source, message] of Object.entries(errors)) {
      if (message && lastErrors.current[source] !== message)
        dispatch({ type: 'diagnostic', text: message, details: { source } })
    }
    lastErrors.current = errors
  }, [recognition.error, speech.error, error, dispatch])
  function binding(): FeedBinding {
    return {
      orderId: current?.id,
      generation: state.generation,
      feedIds: rankedOrders(state).map((o) => o.id),
    }
  }
  async function submit(command: string, context = binding()) {
    if (!command.trim() || busy || context.generation !== committedGeneration.current) return
    dispatch({
      type: 'diagnostic',
      text: 'Получена команда.',
      details: { transcript: command, context, capturedAt: new Date().toISOString() },
    })
    const start = performance.now(),
      intent = parseFastCommand(command)
    setError('')
    const orderId = intent.orderIndex !== undefined ? context.feedIds[intent.orderIndex - 1] : context.orderId
    if (intent.orderIndex !== undefined && !orderId) {
      setError(`В ленте нет заказа под номером ${intent.orderIndex}.`)
      pendingTiming.current = null
      return
    }
    context = { ...context, orderId }
    if (intent.kind) {
      pendingTiming.current = start
      dispatch({ type: 'command', text: command, ...context, orderId, intent })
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
    if (wakeEnabled && !smartWindow) {
      setSpeechSettings({ ...speechSettings, wakeWordEnabled: false })
      recognition.stop()
      return
    }
    if (speechSettings.listeningMode === 'smart') {
      if (smartWindow) dispatch({ type: 'close' })
      return
    }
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
  const previewOrder =
    state.orders.find((o) => estimate(o, state.settings).tier === 'great') ??
    state.orders[1] ??
    state.orders[0]
  const preview = describeSmartOrder(
    previewOrder,
    speechSettings,
    previewOrder.pickupKm <= state.settings.nearbyKm,
  )
  const sortedTimings = [...timings].sort((a, b) => a - b),
    p95 = sortedTimings.length
      ? sortedTimings[Math.min(sortedTimings.length - 1, Math.ceil(sortedTimings.length * 0.95) - 1)]
      : null
  if (logsPage)
    return (
      <VoiceLogs
        state={state}
        p95={p95}
        samples={timings.length}
        speechLatency={speech.latency}
        onDownload={() => downloadVoiceLogs(state, speechSettings, timings, speech.latency)}
      />
    )
  if (settingsPage)
    return (
      <VoiceSettings
        bidSettings={state.settings}
        onBidSettings={(settings) => dispatch({ type: 'settings', settings })}
        settings={speechSettings}
        onChange={setSpeechSettings}
        preview={preview}
        onPreview={() => void speech.speak(preview, speechSettings)}
        error={speech.error}
        latency={speech.latency}
      />
    )
  return (
    <main className="voice-page">
      <div className="voice-page-title">
        <div>
          <div className="eyebrow">СМАРТ-УВЕДОМЛЕНИЯ</div>
          <h1>Смарт-уведомления</h1>
          <p>Выгодные и близкие заказы: объявление голосом и ответ без нажатия кнопки.</p>
        </div>
        <nav className="voice-section-nav" aria-label="Разделы смарт-уведомлений">
          <a href="#voice-settings" className="secondary">
            <Settings2 size={16} />
            Все настройки
          </a>
          <a href="#voice-logs" className="secondary">
            <ScrollText size={16} />
            Журнал и диагностика
          </a>
        </nav>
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
            <button
              className="secondary"
              disabled={Boolean(state.activeId)}
              onClick={() => dispatch({ type: 'inject', kind: 'nearby' })}
            >
              <Plus size={15} />
              Заказ рядом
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
          <p className="voice-hint">
            {filterSummary(state.settings)}. Найдено: {visibleOrders(state).length}.
          </p>
          <a href="#voice-settings" className="secondary">
            Настроить заказы и симуляцию
          </a>
        </aside>
        <section className="voice-phone-stage" aria-label="Эмулятор телефона">
          <div className="voice-device-label">
            <span />
            Устройство водителя <small>09:41 · Demo</small>
          </div>
          <Phone
            state={state}
            dispatch={dispatch}
            voice={{
              enabled:
                speechSettings.enabled && speechSettings.voiceControl && speechSettings.wakeWordEnabled,
              draft: wakeDraft,
              listening: recognition.status === 'listening',
              supported: recognition.supported,
              error: wakePhase === 'error' ? recognition.error : '',
              label: !recognition.supported
                ? 'Голосовой ввод недоступен'
                : !speechSettings.enabled || !speechSettings.voiceControl || !speechSettings.wakeWordEnabled
                  ? 'Включить «Эдик»'
                  : wakePhase === 'error'
                    ? 'Эдик · ошибка микрофона'
                    : recognition.status === 'requesting'
                      ? 'Эдик · разрешите микрофон'
                      : pendingBid
                        ? 'Эдик · ждём ответ пассажира'
                        : state.activeId
                          ? 'Эдик · активная поездка'
                          : smartWindow
                            ? 'Эдик · смарт-уведомление'
                            : wakePhase === 'command'
                              ? `Слушаю команды · осталось ${wakeRemaining} с`
                              : speech.speaking
                                ? 'Эдик · озвучиваю результат'
                                : 'Скажите «Эдик»',
              onToggle: () => {
                const wasEnabled =
                  speechSettings.enabled && speechSettings.voiceControl && speechSettings.wakeWordEnabled
                setSpeechSettings({
                  ...speechSettings,
                  enabled: true,
                  voiceControl: true,
                  wakeWordEnabled: !wasEnabled,
                })
                if (wasEnabled && !smartWindow) recognition.stop()
              },
            }}
          />
          <p className="voice-phone-caption">
            Нажмите на заказ, чтобы открыть предложение.
            <br />
            {speechSettings.listeningMode === 'smart'
              ? 'Автомикрофон — максимум 15 секунд, включая паузу.'
              : 'На паузе время ответа не истекает.'}
          </p>
        </section>
        <aside className="voice-assistant panel">
          <div className="voice-panel-heading">
            <h2>Тест управления</h2>
            <Mic size={18} />
          </div>
          <p className="voice-hint">
            {speechSettings.enabled ? 'Помощник включён' : 'Включите «Эдик» на телефоне или в настройках.'} ·{' '}
            {speechSettings.listeningMode === 'smart' ? 'Ответ на смарт-уведомления' : 'Ручной микрофон'}
          </p>
          <button
            className={`voice-microphone ${recognition.status !== 'idle' ? 'listening' : ''}`}
            disabled={
              !recognition.supported ||
              !speechSettings.enabled ||
              !speechSettings.voiceControl ||
              busy ||
              (speechSettings.listeningMode === 'smart' && !smartWindow && !wakeEnabled)
            }
            onClick={startListening}
          >
            {recognition.status === 'idle' ? <Mic size={24} /> : <MicOff size={24} />}
            <strong>
              {wakeEnabled
                ? recognition.status === 'requesting'
                  ? 'Разрешите микрофон для «эдик»'
                  : wakePhase === 'command'
                    ? `Слушаю команды · ${wakeRemaining} с`
                    : wakePhase === 'error'
                      ? 'Ошибка микрофона · выключить режим'
                      : 'Слушаю «эдик» · выключить'
                : speechSettings.listeningMode === 'smart' && !smartWindow
                  ? 'Микрофон выключен · жду смарт-уведомление'
                  : smartWindow && smartPhase === 'announcing'
                    ? 'Озвучиваю смарт-уведомление…'
                    : recognition.status === 'requesting'
                      ? 'Разрешите микрофон'
                      : recognition.status === 'listening'
                        ? smartWindow
                          ? smartPhase === 'simultaneous'
                            ? 'Говорю и слушаю · можно сказать «бери»'
                            : 'Слушаю заказ · нажмите, чтобы закрыть'
                          : 'Слушаю… Нажмите, чтобы остановить'
                        : smartWindow
                          ? 'Смарт-уведомление · остановить'
                          : 'Нажмите и говорите'}
            </strong>
          </button>
          <p className="voice-hint">
            {recognition.supported
              ? wakeEnabled
                ? 'Скажите «Эдик», затем команду в течение 10 секунд. Можно сразу: «Эдик, возьми первый заказ». Микрофон слушает кодовое слово в фоне.'
                : speechSettings.listeningMode === 'smart'
                  ? speechSettings.bargeIn
                    ? 'Можно перебить объявление: «бери заказ», «принимай», «пропусти». Микрофон работает только для открытого смарт-уведомления, до 15 секунд.'
                    : 'Сначала объявление, затем ответ: «бери заказ», «принимай», «пропусти». Окно — до 15 секунд.'
                  : 'Русский язык · микрофон включается только по кнопке'
              : 'В этом браузере нет SpeechRecognition. Используйте текстовый ввод или совместимый браузер.'}
          </p>
          {wakeDraft && (
            <p className="voice-transcript" role="status">
              Собираю команду: {wakeDraft}
            </p>
          )}
          {!wakeDraft && recognition.interim && <p className="voice-transcript">{recognition.interim}</p>}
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
              'Повысь на 5 процентов',
              'Добавь 50 рублей',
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
          <a href="#voice-logs" className="secondary">
            <ScrollText size={16} />
            Журнал и диагностика · {state.logs.length}
          </a>
          <a href="#voice-settings" className="voice-preview-link">
            <Settings2 size={15} />
            Все настройки помощника
          </a>
        </aside>
      </div>
    </main>
  )
}
