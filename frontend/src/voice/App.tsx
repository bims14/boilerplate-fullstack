import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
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
  loadBidTiming,
  loadPricingPreferences,
  pricingPreferencesKey,
  rankedOrders,
  recordedOrders,
  type PhoneAction,
  type PhoneOrder,
} from './model'
import {
  downloadSemifinalLog,
  auditSemifinalLog,
  downloadVoiceLogs,
  loadSemifinalLog,
  loadSemifinalLogTestOnly,
  saveSemifinalLog,
  serializeSemifinalLog,
} from './exportLogs'
import { VoiceLogs } from './Logs'
import { VoiceLatency } from './VoiceLatency'
import { Phone } from './Phone'
import { useRecognition } from './useRecognition'
import { useVADRecognition } from './useVADRecognition'
import { useWakeWord, type FeedBinding } from './useWakeWord'
import { useSmartListening } from './useSmartListening'
import { DuplexVoice, type DuplexPhase, type VoiceDecision } from './DuplexVoice'
import { useSpeech } from './useSpeech'
import { useYandexVoice } from './useYandexVoice'
import { captureYandexBinding, executeYandexCommand, yandexVoiceContext } from './yandexCommands'
import {
  canAnnounce,
  canAnnounceOffer,
  describeRecommendation,
  describeSmartOrder,
  loadSpeechSettings,
  parseFastCommand,
} from './speech'
import { VoiceSettings } from './Settings'
import { marketReplay } from './marketReplay.generated'
import { ScenarioUpload } from './ScenarioUpload'
import { conciseSpeech, type SpeechPlaybackOptions } from './voiceDelivery'
import type { CommandIntent } from '../sandbox/engine'
import './voice.css'
import './phone.css'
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
      Object.assign(s.settings, loadBidTiming(), loadPricingPreferences())
      return s
    }),
    [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [backupLog, setBackupLog] = useState(loadSemifinalLog)
  const [backupLogTestOnly, setBackupLogTestOnly] = useState(loadSemifinalLogTestOnly)
  const [scenarioSpeed, setScenarioSpeed] = useState<1 | 2 | 5 | 10>(1)
  const [runSpeed, setRunSpeed] = useState<1 | 2 | 5 | 10>(1)
  const { scenario, scenarioStartedAt, contestSpeech } = state
  const semifinalCsv = useMemo(
    () => serializeSemifinalLog({ scenario, scenarioStartedAt, contestSpeech }, performance.timeOrigin, runSpeed),
    [scenario, scenarioStartedAt, contestSpeech, runSpeed],
  )
  const semifinalAudit = useMemo(
    () => {
      const csv = semifinalCsv ?? backupLog
      return csv ? auditSemifinalLog(csv) : undefined
    },
    [semifinalCsv, backupLog],
  )
  useEffect(() => {
    if (semifinalCsv) {
      saveSemifinalLog(semifinalCsv, runSpeed > 1)
      setBackupLog(semifinalCsv)
      setBackupLogTestOnly(runSpeed > 1)
    }
  }, [semifinalCsv, runSpeed])
  const dispatch = useCallback((action: PhoneAction) => {
    if (action.type === 'bid' || (action.type === 'command' && action.intent.kind === 'bid'))
      reduce({ ...action, bidDelayRoll: Math.random() })
    else reduce(action)
  }, [])
  const [speechSettings, setSpeechSettings] = useState(loadSpeechSettings),
    [timings, setTimings] = useState<number[]>([]),
    [duplexPhase, setDuplexPhase] = useState<DuplexPhase>('idle')
  const browserRecognition = useRecognition()
  const yandexMode = speechSettings.engine === 'yandex'
  const [yandexConnectRequested, setYandexConnectRequested] = useState(false)
  const feedRecognition = useVADRecognition(speechSettings, (details) =>
    dispatch({ type: 'diagnostic', text: 'Endpoint Detection в ленте.', details }),
  )
  const recognition = !yandexMode && speechSettings.wakeWordEnabled ? feedRecognition : browserRecognition
  const routerSpeech = useSpeech((text, details) => dispatch({ type: 'diagnostic', text, details }))
  const yandex = useYandexVoice({
    enabled:
      yandexMode && speechSettings.enabled && speechSettings.voiceControl && !settingsPage && !logsPage,
    context: JSON.stringify(yandexVoiceContext(state)),
    getBinding: () => captureYandexBinding(currentState.current),
    onCommand: (text, binding, signal) =>
      executeYandexCommand(text, binding, signal, () => currentState.current, reduce),
    onDiagnostic: (text, details) => dispatch({ type: 'diagnostic', text, details }),
    isOfferCurrent: (offer) =>
      isCurrentVoiceOrder(offer.orderId, offer.generation, offer.revision) &&
      (offer.price === undefined ||
        currentState.current.orders.some((o) => o.id === offer.orderId && o.price === offer.price)) &&
      (!offer.profitable ||
        currentState.current.orders.some(
          (o) => o.id === offer.orderId && estimate(o, currentState.current.settings).tier !== 'ordinary',
        )),
  })
  const speech = yandexMode ? yandex.speech : routerSpeech,
    request = useRef<AbortController | null>(null),
    pendingTiming = useRef<number | null>(null)
  const connectYandex = yandex.connect
  useEffect(() => {
    if (!yandexConnectRequested) return
    if (!yandexMode || settingsPage || logsPage) {
      setYandexConnectRequested(false)
      return
    }
    if (speechSettings.enabled && speechSettings.voiceControl) {
      setYandexConnectRequested(false)
      void connectYandex()
    }
  }, [
    yandexConnectRequested,
    yandexMode,
    settingsPage,
    logsPage,
    speechSettings.enabled,
    speechSettings.voiceControl,
    connectYandex,
  ])
  const speakYandexOffer = yandex.speakOffer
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
  const { costPerKm, commission } = state.settings
  useEffect(() => {
    try {
      localStorage.setItem(pricingPreferencesKey, JSON.stringify({ costPerKm, commission }))
    } catch {
      /* private storage */
    }
  }, [costPerKm, commission])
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
    !yandexMode &&
    !settingsPage &&
    !logsPage &&
    speechSettings.enabled &&
    speechSettings.voiceControl &&
    speechSettings.listeningMode === 'smart' &&
    (speechSettings.bargeIn || recognition.supported) &&
    Boolean(current) &&
    state.modalUntil !== undefined &&
    !state.activeId &&
    !pendingBid
  const legacySmartPhase = useSmartListening({
    waitForDecision: state.modalReason === 'profitable',
    session:
      smartWindow && !speechSettings.bargeIn
        ? `${state.generation}:${state.modalId}:${current?.bidAttempt ?? 0}`
        : null,
    recognition,
    stopSpeech: speech.stop,
    bargeIn: speechSettings.bargeIn,
    duckSpeech: speechSettings.duckSpeech,
    echoCancellation: speechSettings.echoCancellation,
    duck: speech.duck,
    announce: (onFinished) => {
      if (!current || !canAnnounceOffer(speechSettings, state, current)) {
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
          : describeSmartOrder(
              current,
              { ...speechSettings, shortAnnouncement: true },
              state.modalReason === 'nearby',
            ),
        speechSettings,
        onFinished,
        offerPlayback(current),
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
  const smartPhase = smartWindow && speechSettings.bargeIn ? duplexPhase : legacySmartPhase
  const currentState = useRef(state)
  useLayoutEffect(() => {
    currentState.current = state
  })
  const isCurrentVoiceOrder = useCallback((orderId: string, generation: number, revision: number) => {
    const s = currentState.current
    const order = s.orders.find((o) => o.id === orderId)
    return (
      s.generation === generation &&
      s.modalId === orderId &&
      s.modalUntil !== undefined &&
      s.time < s.modalUntil &&
      !s.activeId &&
      !s.orders.some((o) => o.status === 'bid') &&
      (!s.scenario?.semifinal || (s.running && visibleOrders(s).some((o) => o.id === orderId))) &&
      Boolean(
        order &&
        order.status === 'feed' &&
        order.expires > s.time &&
        (order.bidAttempt ?? 0) === revision &&
        estimate(order, s.settings).fits,
      )
    )
  }, [])
  const offerPlayback = useCallback(
    (order: PhoneOrder): SpeechPlaybackOptions => {
      const score = estimate(order, state.settings)
      const offer = {
        orderId: order.id,
        generation: state.generation,
        revision: order.bidAttempt ?? 0,
        profitable: score.tier !== 'ordinary',
        price: order.price,
        rate: score.rate,
        profit: score.profit,
      }
      return {
        offer,
        isCurrent: () =>
          isCurrentVoiceOrder(offer.orderId, offer.generation, offer.revision) &&
          currentState.current.orders.some(
            (o) =>
              o.id === offer.orderId &&
              o.price === offer.price &&
              estimate(o, currentState.current.settings).tier !== 'ordinary',
          ),
      }
    },
    [state.settings, state.generation, isCurrentVoiceOrder],
  )
  const requestedPlayback = useCallback(
    (orderId?: string): SpeechPlaybackOptions => {
      const generation = state.generation
      return {
        detailed: true,
        orderId,
        generation,
        isCurrent: orderId
          ? () =>
              currentState.current.generation === generation &&
              visibleOrders(currentState.current).some((o) => o.id === orderId)
          : undefined,
      }
    },
    [state.generation],
  )
  function applyVoiceDecision(decision: VoiceDecision, transcript: string) {
    if (!isCurrentVoiceOrder(decision.order_id, decision.generation, decision.revision)) return false
    const kind =
      decision.action === 'ACCEPT'
        ? 'accept'
        : decision.action === 'SKIP'
          ? 'skip'
          : decision.action === 'INCREASE'
            ? 'bid'
            : ''
    if (!kind) return false
    pendingTiming.current = performance.now()
    dispatch({
      type: 'command',
      text: transcript,
      orderId: decision.order_id,
      generation: decision.generation,
      commandId: decision.command_id,
      expectedRevision: decision.revision,
      smartOnly: true,
      intent: { kind, price: decision.price ?? 0, pickup_m: 0 },
    })
    return true
  }
  useEffect(() => {
    recognitionFunctions.current.stop()
  }, [speechSettings.listeningMode, speechSettings.bargeIn])
  const waitingScenarioDecision = Boolean(
    state.scenario &&
    current &&
    state.modalId === current.id &&
    (state.modalReason === 'profitable' ||
      (state.modalReason === 'nearby' && canAnnounceOffer(speechSettings, state, current))) &&
    speechSettings.enabled &&
    speechSettings.voiceControl &&
    (!yandexMode || yandex.status === 'listening'),
  )
  const holdingVoiceOffer =
    (smartWindow && smartPhase !== 'listening') ||
    speech.speaking ||
    speech.preparing > 0 ||
    (yandexMode && (yandex.inputSpeaking || yandex.processing))
  const holdOffer = useRef(holdingVoiceOffer)
  useLayoutEffect(() => {
    holdOffer.current = holdingVoiceOffer
  }, [holdingVoiceOffer])
  const semifinal = Boolean(state.scenario?.semifinal)
  const scenarioClockPaused = Boolean(
    state.scenario &&
    !semifinal &&
    state.modalId &&
    state.modalUntil !== undefined &&
    (waitingScenarioDecision || holdingVoiceOffer),
  )
  useEffect(() => {
    if (!state.running || semifinal) return
    const timer = setInterval(
      () =>
        dispatch({
          type: 'tick',
          holdOffer: holdingVoiceOffer,
          pauseScenario: scenarioClockPaused,
        }),
      1000 / runSpeed,
    )
    return () => clearInterval(timer)
  }, [state.running, semifinal, dispatch, holdingVoiceOffer, scenarioClockPaused, runSpeed])
  useEffect(() => {
    if (!semifinal || !state.running || state.scenarioStartedAt === undefined) return
    const startedAt = state.scenarioStartedAt
    let elapsed = 0
    const timer = setInterval(() => {
      const target = Math.min(
        600,
        Math.floor(((performance.timeOrigin + performance.now() - startedAt) / 1000) * runSpeed),
      )
      while (elapsed < target) {
        elapsed++
        dispatch({ type: 'tick', holdOffer: elapsed < target || holdOffer.current })
      }
    }, 100)
    return () => clearInterval(timer)
  }, [semifinal, state.running, state.scenarioStartedAt, dispatch, runSpeed])
  // Cancel both playing and still-loading speech whenever the displayed offer changes.
  const displayedOffer = `${state.generation}:${settingsPage ? 'settings' : logsPage ? 'logs' : (state.modalId ?? 'none')}`
  useLayoutEffect(() => () => speechFunctions.current.stop(), [displayedOffer])
  const wakeEnabled =
    !yandexMode &&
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
    stage: wakeStage,
    remaining: wakeRemaining,
    draft: wakeDraft,
    begin: beginVoiceCommand,
    cancel: cancelVoiceCommand,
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
    pauseSpeech: () => speech.pause?.(),
    resumeSpeech: () => {
      void speech.resume?.()
    },
    isAssistantSpeech: (text) => speech.isAssistantTranscript?.(text) ?? false,
    responding: speech.speaking,
    fastCommands: state.modalId !== undefined && state.modalUntil !== undefined,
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
        text: 'Команда не распознана или не завершена; действие не выполнено.',
        details: { draft, capturedAt: new Date().toISOString() },
      }),
    onWake: (transcript) =>
      dispatch({
        type: 'diagnostic',
        text: 'Кодовое слово распознано; жду начало команды до 5 секунд.',
        details: { transcript, capturedAt: new Date().toISOString() },
      }),
  })
  const wakeLabel =
    wakeStage === 'speaking'
      ? 'Слушаю фразу…'
      : wakeStage === 'processing'
        ? 'Распознаю команду…'
        : wakeStage === 'responding'
          ? 'Дима отвечает…'
          : wakeStage === 'followup'
            ? `Можно продолжить · ${wakeRemaining} с`
            : `Жду команду · ${wakeRemaining} с`
  const settingsKey = JSON.stringify(speechSettings)
  useEffect(() => {
    const timer = setTimeout(() => {
      if (yandexMode || !speechSettings.enabled || speechSettings.provider !== 'routerai') return
      const sample = initialPhone()
      const future = phoneReducer(sample, { type: 'inject', kind: 'great' })
      void speechFunctions.current.prewarm(
        [
          ...future.orders
            .filter((o) => estimate(o, future.settings).tier !== 'ordinary')
            .map((o) => describeSmartOrder(o, { ...speechSettings, shortAnnouncement: true }, false)),
          'Заказ принят. Едем к отправителю.',
          'Заказ пропущен.',
        ],
        speechSettings,
      )
    }, 0)
    return () => {
      clearTimeout(timer)
      speechFunctions.current.cancelPrewarm()
    }
    // Settings are serialized so tick updates do not regenerate paid audio.
  }, [settingsKey, speechSettings, yandexMode])
  useEffect(() => {
    if (lastGeneration.current !== state.generation) {
      spoken.current.clear()
      lastGeneration.current = state.generation
      recognitionFunctions.current.stop()
      speechFunctions.current.stop()
    }
    if (
      settingsPage ||
      logsPage ||
      !speechSettings.enabled ||
      (yandexMode && yandex.status !== 'listening')
    ) {
      recognitionFunctions.current.stop()
      speechFunctions.current.stop()
      return
    }
    if (!speechSettings.voiceControl) recognitionFunctions.current.stop()
    if (smartWindow) {
      if (!canAnnounceOffer(speechSettings, state, current)) speechFunctions.current.stop()
      return
    }
    if (
      !canAnnounce(speechSettings, state) ||
      (state.scenario?.semifinal && !state.running) ||
      (recognition.status !== 'idle' && !speechSettings.wakeWordEnabled)
    ) {
      speechFunctions.current.stop()
      return
    }
    if (wakeEnabled && (wakeStage === 'speaking' || wakeStage === 'processing')) return
    const latest = yandexMode ? state.logs.find((log) => log.kind !== 'diagnostic') : state.logs[0]
    const isOfferLog = Boolean(
      latest &&
      (latest.details?.event === 'offer_presented' ||
        latest.text.startsWith('Очень выгодный') ||
        latest.text.startsWith('Заказ рядом')),
    )
    // Command confirmations come from the committed reducer log, never from a
    // model's unverified success claim. Prefer them to a changed offer modal.
    if (yandexMode) {
      const result = state.logs.find((log) => log.kind !== 'diagnostic')
      // Smart-offer logs are narrated by the offer branch below. Treating them
      // as command replies also would speak the same order again on a feed update.
      if (result?.kind === 'assistant' && !isOfferLog) {
        const key = `${state.generation}:${result.id}`
        if (!spoken.current.has(key)) {
          spoken.current.add(key)
          if (speechSettings.results) {
            if (['announce', 'suggest'].includes(String(result.details?.intent)))
              void speechFunctions.current.speak(
                result.text,
                speechSettings,
                undefined,
                requestedPlayback(result.orderId),
              )
            else void speechFunctions.current.speak(conciseSpeech(result.text), speechSettings)
          }
        }
        return
      }
    }
    // Speak only the smart offer currently shown, once per order. New feed arrivals
    // must not interrupt it or create a backlog that plays after the dialog closes.
    if (state.modalId && latest?.details?.intent !== 'suggest') {
      if (state.modalUntil === undefined) return
      if (!canAnnounceOffer(speechSettings, state, current)) {
        speechFunctions.current.stop()
        return
      }
      const key = `offer:${state.generation}:${state.modalId}:${current?.bidAttempt ?? 0}`
      if (spoken.current.has(key)) return
      spoken.current.add(key)
      const order = visibleOrders(state).find((o) => o.id === state.modalId)
      if (order && canAnnounceOffer(speechSettings, state, order)) {
        const narration = describeRecommendation(
          order,
          speechSettings,
          state.modalReason === 'nearby',
          semifinal,
        )
        const playback = offerPlayback(order)
        if (yandexMode) speakYandexOffer(narration, playback.offer!)
        else void speechFunctions.current.speak(narration, speechSettings, undefined, playback)
      }
      return
    }
    if (!latest) return
    const key = `${state.generation}:${latest.id}`
    if (spoken.current.has(key)) return
    let message = ''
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
    if (message) {
      if (['announce', 'suggest'].includes(String(latest.details?.intent)))
        void speechFunctions.current.speak(
          message,
          speechSettings,
          undefined,
          requestedPlayback(latest.orderId),
        )
      else void speechFunctions.current.speak(conciseSpeech(message), speechSettings)
    }
  }, [
    state,
    offerPlayback,
    requestedPlayback,
    speechSettings,
    recognition.status,
    smartWindow,
    current,
    wakeEnabled,
    wakeStage,
    settingsPage,
    logsPage,
    yandexMode,
    yandex.status,
    speakYandexOffer,
    semifinal,
  ])
  useEffect(() => {
    if (speech.latency !== null && speech.latency !== undefined)
      dispatch({
        type: 'diagnostic',
        text: 'Начало воспроизведения TTS.',
        details: { tts_start_ms: speech.latency },
      })
  }, [speech.latency, dispatch])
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
      orderId: semifinal ? state.lastSpokenOrderId : current?.id,
      generation: state.generation,
      feedIds: (recordedOrders(state) ?? rankedOrders(state)).map((o) => o.id),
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
    if (yandexMode) {
      recognition.stop()
      if (yandex.status !== 'idle' || yandexConnectRequested) {
        setYandexConnectRequested(false)
        yandex.disconnect()
      } else if (!speechSettings.enabled || !speechSettings.voiceControl) {
        setSpeechSettings({ ...speechSettings, enabled: true, voiceControl: true })
        setYandexConnectRequested(true)
      } else void yandex.connect()
      return
    }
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
  function reset(historical?: boolean) {
    setYandexConnectRequested(false)
    yandex.disconnect()
    recognition.stop()
    speech.stop()
    request.current?.abort()
    pendingTiming.current = null
    setBusy(false)
    setTimings([])
    dispatch(historical === undefined ? { type: 'reset' } : { type: 'source', historical })
  }
  const replay = state.scenario?.frames ?? marketReplay
  const historicalFrame = state.historyFrame === undefined ? undefined : replay[state.historyFrame]
  const previewOrder =
    state.orders.find((o) => estimate(o, state.settings).tier === 'great') ??
    state.orders[1] ??
    state.orders[0]
  const fallbackOrder = previewOrder ?? initialPhone().orders[0]
  const preview = describeSmartOrder(
    fallbackOrder,
    speechSettings,
    fallbackOrder.pickupKm <= state.settings.nearbyKm,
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
        semifinalAudit={semifinalAudit}
        semifinalTestOnly={semifinalCsv ? runSpeed > 1 : backupLogTestOnly}
        onDownload={() => downloadVoiceLogs(state, speechSettings, timings, speech.latency)}
        onDownloadSemifinal={
          (semifinalCsv ?? backupLog)
            ? (team) => {
                downloadSemifinalLog(
                  (semifinalCsv ?? backupLog)!,
                  team,
                  semifinalCsv ? runSpeed > 1 : backupLogTestOnly,
                )
              }
            : undefined
        }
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
        onPreview={() => void speech.speak(preview, speechSettings, undefined, { detailed: true })}
        error={speech.error}
        latency={speech.latency}
      />
    )
  return (
    <main className="voice-page voice-simulation-page">
      {smartWindow && speechSettings.bargeIn && current && (
        <DuplexVoice
          key={`${state.generation}:${current.id}:${current.bidAttempt ?? 0}:${speechSettings.sttModel}:${speechSettings.provider}:${speechSettings.model}`}
          orderId={current.id}
          generation={state.generation}
          revision={current.bidAttempt ?? 0}
          price={current.bidResult === 'rejected' ? (current.bid ?? current.price) : current.price}
          settings={speechSettings}
          speech={speech}
          narration={describeSmartOrder(
            current,
            { ...speechSettings, shortAnnouncement: true },
            state.modalReason === 'nearby',
          )}
          playback={offerPlayback(current)}
          silent={!canAnnounceOffer(speechSettings, state, current)}
          waitForDecision={state.modalReason === 'profitable'}
          isCurrent={() => isCurrentVoiceOrder(current.id, state.generation, current.bidAttempt ?? 0)}
          onDecision={applyVoiceDecision}
          onPhase={setDuplexPhase}
          onClose={() =>
            dispatch({ type: 'close', id: current.id, generation: state.generation, automatic: true })
          }
          onDiagnostic={(text, details) => dispatch({ type: 'diagnostic', text, details })}
        />
      )}
      <div className="voice-workspace">
        <aside className="voice-controls panel">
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
          <section className="voice-driver-rules" aria-labelledby="voice-driver-rules-title">
            <h2 id="voice-driver-rules-title">Правила водителя</h2>
            <dl>
              <div>
                <dt>Подача</dt>
                <dd>
                  {state.settings.maxPickup
                    ? `До ${state.settings.maxPickup.toLocaleString('ru-RU')} км`
                    : 'Без ограничения'}
                </dd>
              </div>
              <div>
                <dt>Минимальная цена</dt>
                <dd>
                  {state.settings.minPrice
                    ? `${state.settings.minPrice.toLocaleString('ru-RU')} ₽`
                    : 'Без ограничения'}
                </dd>
              </div>
            </dl>
            <p>Задайте голосом:</p>
            <ul>
              <li>«Дима, подача до двух километров»</li>
              <li>«Дима, минимальная цена 250 рублей»</li>
            </ul>
          </section>
          <div className="voice-panel-heading">
            <h2>Сценарий теста</h2>
            <span>DEMO</span>
          </div>
          <ScenarioUpload
            disabled={Boolean(state.activeId || pendingBid || (semifinal && state.running))}
            onLoad={(scenario) => {
              reset()
              setScenarioSpeed(1)
              setRunSpeed(1)
              dispatch({ type: 'load-scenario', scenario })
            }}
          />
          {state.scenario && (
            <p className="voice-hint">
              {state.scenario.name} · {state.scenario.orders.length} заказов. Оценка по модели эксперимента:
              подача, поездка, расходы, комиссия и ожидание следующего заказа (5 мин без данных спроса).
            </p>
          )}
          {historicalFrame && (
            <p className="voice-hint">
              Исторический снимок {historicalFrame.timestamp}, водитель в зоне {historicalFrame.driverZone}.
              Ставки и поездки отрабатываются в демо.
            </p>
          )}
          <button
            className="voice-start primary"
            disabled={semifinal && state.scenarioStartedAt !== undefined}
            onClick={() => {
              setRunSpeed(scenarioSpeed)
              dispatch({ type: 'toggle', startedAt: performance.timeOrigin + performance.now() })
            }}
          >
            {state.running ? <Pause size={16} /> : <Play size={16} />}{' '}
            {semifinal && state.scenarioStartedAt !== undefined
              ? state.running
                ? 'Смена идёт'
                : 'Смена завершена'
              : state.running
                ? 'Приостановить поток'
                : 'Запустить поток'}
          </button>
          {state.scenario && (
            <div className="scenario-speed-control" aria-label="Скорость сценария">
              <span>Скорость теста</span>
              <div role="group" aria-label="Ускорение сценария">
                {([1, 2, 5, 10] as const).map((speed) => (
                  <button
                    key={speed}
                    type="button"
                    className={scenarioSpeed === speed ? 'active' : ''}
                    aria-pressed={scenarioSpeed === speed}
                    disabled={state.running || state.scenarioStartedAt !== undefined}
                    onClick={() => setScenarioSpeed(speed)}
                  >
                    {speed}×
                  </button>
                ))}
              </div>
              {scenarioSpeed > 1 && (
                <small>Ускоренный тест · CSV получит суффикс TEST_ONLY и не подходит для оценки.</small>
              )}
            </div>
          )}
          <div className="voice-test-buttons">
            {semifinal ? null : historicalFrame ? (
              <button
                className="secondary"
                disabled={Boolean(state.activeId || pendingBid) || state.historyFrame === replay.length - 1}
                onClick={() => dispatch({ type: 'next-market-frame' })}
              >
                Следующий снимок ленты
              </button>
            ) : (
              <>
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
              </>
            )}
            <button
              className="voice-reset"
              disabled={semifinal && state.running && (state.time >= 120 || state.semifinalRestartUsed)}
              onClick={() => reset()}
            >
              <RotateCcw size={14} />
              {semifinal && state.running ? 'Перезапустить после сбоя' : 'Начать заново'}
            </button>
          </div>
          <div className="voice-test-clock">
            <Clock3 size={15} />
            {Math.floor(state.time / 60)} мин {state.time % 60} с{' '}
            <span>
              {state.running
                ? scenarioClockPaused
                  ? 'Ждём решения · время сценария на паузе'
                  : runSpeed > 1
                    ? `Тест идёт · ${runSpeed}×`
                    : 'Поток идёт'
                : 'На паузе'}
            </span>
          </div>
          <a href="#voice-settings" className="secondary">
            Настроить заказы и симуляцию
          </a>
        </aside>
        <section className="voice-phone-stage" aria-label="Эмулятор телефона">
          <Phone
            state={state}
            dispatch={dispatch}
            voice={{
              enabled: yandexMode
                ? yandex.status !== 'idle'
                : speechSettings.enabled && speechSettings.voiceControl && speechSettings.wakeWordEnabled,
              connectionStatus: yandexMode ? yandex.status : undefined,
              draft: wakeDraft,
              listening: yandexMode
                ? yandex.status === 'listening' &&
                  (yandex.inputSpeaking ||
                    (!yandex.processing &&
                      !speech.preparing &&
                      !speech.speaking &&
                      !(state.modalId && state.modalReason === 'profitable')))
                : wakeEnabled
                  ? wakePhase === 'command' && ['waiting', 'speaking', 'followup'].includes(wakeStage)
                  : recognition.status === 'listening',
              processing: yandexMode
                ? !yandex.inputSpeaking && (yandex.processing || speech.preparing > 0)
                : busy || (wakePhase === 'command' && wakeStage === 'processing'),
              speaking: speech.speaking,
              onSpeak: () => {
                if (wakeEnabled) beginVoiceCommand()
                else startListening()
              },
              onCancel: () => {
                if (yandexMode) yandex.disconnect()
                else if (wakeEnabled) cancelVoiceCommand()
                else recognition.stop()
              },
              onStopSpeaking: speech.stop,
              supported: feedRecognition.supported,
              error: yandexMode ? yandex.speech.error : wakePhase === 'error' ? recognition.error : '',
              label: yandexMode
                ? yandex.status === 'listening'
                  ? 'Яндекс подключён · отключить'
                  : yandex.status === 'connecting'
                    ? 'Подключаю Яндекс… · отменить'
                    : 'Подключить Диму · Яндекс'
                : !feedRecognition.supported
                  ? 'Голосовой ввод недоступен'
                  : !speechSettings.enabled || !speechSettings.voiceControl || !speechSettings.wakeWordEnabled
                    ? 'Включить «Дима»'
                    : wakePhase === 'error'
                      ? 'Дима · ошибка микрофона'
                      : recognition.status === 'requesting'
                        ? 'Дима · разрешите микрофон'
                        : pendingBid
                          ? 'Дима · ждём ответ пассажира'
                          : state.activeId
                            ? 'Дима · активная поездка'
                            : smartWindow
                              ? 'Дима · смарт-уведомление'
                              : wakePhase === 'command'
                                ? wakeLabel
                                : speech.speaking
                                  ? 'Дима · озвучиваю результат'
                                  : 'Скажите «Дима»',
              onToggle: () => {
                if (yandexMode) {
                  startListening()
                  return
                }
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
        </section>
        <aside className="voice-assistant panel">
          {yandexMode && <VoiceLatency logs={state.logs} />}
          <div className="voice-panel-heading">
            <h2>Тест управления</h2>
            <Mic size={18} />
          </div>
          <button
            className={`voice-microphone ${recognition.status !== 'idle' || (yandexMode && yandex.status !== 'idle') || (smartWindow && speechSettings.bargeIn) ? 'listening' : ''}`}
            disabled={
              (!yandexMode &&
                !recognition.supported &&
                !(speechSettings.listeningMode === 'smart' && speechSettings.bargeIn)) ||
              !speechSettings.enabled ||
              !speechSettings.voiceControl ||
              busy ||
              (!yandexMode && speechSettings.listeningMode === 'smart' && !smartWindow && !wakeEnabled)
            }
            onClick={startListening}
          >
            {recognition.status === 'idle' && (!yandexMode || yandex.status === 'idle') ? (
              <Mic size={24} />
            ) : (
              <MicOff size={24} />
            )}
            <strong>
              {yandexMode
                ? yandex.status === 'connecting'
                  ? 'Подключаю Яндекс… · отменить'
                  : yandex.status === 'listening'
                    ? 'Дима · Яндекс подключён · отключить'
                    : 'Подключить Диму · Яндекс'
                : smartWindow && speechSettings.bargeIn
                  ? duplexPhase === 'preparing'
                    ? 'Подготавливаю микрофон…'
                    : duplexPhase === 'transcribing'
                      ? 'Распознаю команду…'
                      : duplexPhase === 'simultaneous'
                        ? 'Говорю и слушаю · «Дима, бери»'
                        : 'Слушаю · нажмите, чтобы закрыть'
                  : wakeEnabled
                    ? recognition.status === 'requesting'
                      ? 'Разрешите микрофон для «дима»'
                      : wakePhase === 'command'
                        ? wakeLabel
                        : wakePhase === 'error'
                          ? 'Ошибка микрофона · выключить режим'
                          : 'Слушаю «дима» · выключить'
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
          {!semifinal && (
            <>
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
            </>
          )}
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
