import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { isAvailable, speakReplay } from './replaySpeech'
import {
  createReplayApi,
  ReplayApiError,
  type ReplaySettings,
  type ReplayUtterance,
  type ReplayView,
} from './shiftReplayApi'
import { useRecognition } from './useRecognition'
import { Mic, Send } from 'lucide-react'
import { Phone } from './Phone'
import type { PhoneAction, PhoneState } from './model'
import { makeReplayPhone } from './shiftReplayPhone'
import './shift-replay.css'

const fileNames = ['orders.csv', 'feed_snapshots.csv', 'smart_notifications.csv']

type ReplayApi = ReturnType<typeof createReplayApi>

export function VoiceShiftReplay({ visible = true, onDemo }: { visible?: boolean; onDemo?: () => void }) {
  const connection = useRef<{ api: ReplayApi; signal: AbortSignal } | null>(null)
  const pending = useRef(false)
  const revision = useRef(0)
  const playback = useRef(false)
  const audio = useRef<AbortController | null>(null)
  const listening = useRef(false)
  const attempted = useRef('')
  const [path, setPath] = useState('')
  const [view, setView] = useState<ReplayView>()
  const [reply, setReply] = useState<ReplayUtterance>()
  const [failedAudio, setFailedAudio] = useState(false)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [busy, setBusy] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [text, setText] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [tab, setTab] = useState<PhoneState['tab']>('feed')
  const [decisionNote, setDecisionNote] = useState('')
  const recognition = useRecognition()
  const running = Boolean(view?.started && !view.finished)
  const voice = Boolean(view?.settings.voice_enabled)

  useEffect(() => {
    const controller = new AbortController()
    connection.current = { api: createReplayApi(controller.signal), signal: controller.signal }
    return () => {
      controller.abort()
      connection.current = null
    }
  }, [])

  const present = useCallback(async (utterance: ReplayUtterance, shift: string, latest: ReplayView) => {
    const current = connection.current
    if (!current || playback.current || listening.current || latest.finished || !latest.settings.voice_enabled ||
        !isAvailable(latest, utterance)) return
    const { api, signal } = current
    const playbackController = new AbortController()
    audio.current = playbackController
    const playbackSignal = AbortSignal.any([signal, playbackController.signal])
    attempted.current = utterance.id
    playback.current = true
    setReply(utterance)
    setFailedAudio(false)
    setSpeaking(true)
    try {
      await speakReplay(utterance.text, playbackSignal, async (startedAt) => {
        const url = shift + '/utterances/' + encodeURIComponent(utterance.id) + '/played'
        try {
          await api.json(url, 'POST', { started_at: startedAt })
        } catch (error) {
          if (signal.aborted || (error instanceof ReplayApiError && error.status < 500)) throw error
          await api.json(url, 'POST', { started_at: startedAt })
        }
      })
    } catch (error) {
      if (!playbackSignal.aborted) {
        setError(message(error))
        setFailedAudio(true)
      }
    } finally {
      audio.current = null
      playback.current = false
      if (!signal.aborted) setSpeaking(false)
    }
  }, [])

  useEffect(() => {
    if (visible) return
    audio.current?.abort()
    if (listening.current) {
      listening.current = false
      recognition.stop()
    }
  }, [visible, recognition.stop])

  useEffect(() => {
    const current = connection.current
    if (!current || !running) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const observedRevision = revision.current
      try {
        if (pending.current) return
        const { api } = current
        const suggestion =
          visible && voice && !playback.current && !listening.current
            ? await api.json<ReplayUtterance | null>(path + '/next', 'POST')
            : null
        const latest = await api.json<ReplayView>(path + '/')
        if (cancelled || observedRevision !== revision.current) return
        setView(latest)
        setPollError('')
        if (suggestion && suggestion.id !== attempted.current) void present(suggestion, path, latest)
      } catch (error) {
        if (!cancelled && observedRevision === revision.current) {
          if (error instanceof ReplayApiError && error.status === 404) {
            setView(undefined)
            setError('Сессия смены недоступна. Загрузите файлы ещё раз.')
          } else {
            setPollError(message(error))
          }
        }
      } finally {
        if (!cancelled) timer = setTimeout(() => void poll(), 1000)
      }
    }
    void poll()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [path, present, running, visible, voice])

  const run = useCallback(async (operation: (api: ReplayApi) => Promise<void>) => {
    const current = connection.current
    if (!current || pending.current || playback.current) return
    revision.current++
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await operation(current.api)
    } catch (error) {
      if (!current.signal.aborted) setError(message(error))
    } finally {
      pending.current = false
      if (!current.signal.aborted) setBusy(false)
    }
  }, [])

  function submit(event: FormEvent<HTMLFormElement>, operation: (api: ReplayApi, form: FormData) => Promise<void>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void run((api) => operation(api, form))
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    submit(event, async (api, form) => {
      const selected = form.getAll('files').filter((file): file is File => file instanceof File && !!file.name)
      const payload = new FormData()
      for (const filename of fileNames) {
        const matches = selected.filter((file) => file.name.toLowerCase() === filename)
        if (matches.length !== 1) throw new Error('Выберите один файл ' + filename + '.')
        payload.append(filename.slice(0, -4), matches[0])
      }
      if (selected.length !== fileNames.length) throw new Error('Выберите только три CSV из задания.')
      const created = await api.json<{ id: string }>('/', 'POST', payload)
      const shift = '/' + encodeURIComponent(created.id)
      const loaded = await api.json<ReplayView>(shift + '/')
      attempted.current = ''
      setReply(undefined)
      setFailedAudio(false)
      setText('')
      setSelectedId(undefined)
      setTab('feed')
      setDecisionNote('')
      setPollError('')
      setPath(shift)
      setView(loaded)
    })
  }

  async function sendCommand(command: string, endedAt = new Date().toISOString()) {
    if (!command.trim()) return
    recognition.stop()
    listening.current = false
    await run(async (api) => {
      const answer = await api.json<ReplayUtterance>(path + '/commands', 'POST', {
        command_id: crypto.randomUUID(),
        text: command.trim(),
        ended_at: endedAt,
      })
      setText('')
      const latest = await api.json<ReplayView>(path + '/')
      setView(latest)
      await present(answer, path, latest)
    })
  }

  function toggleMicrophone() {
    if (listening.current) {
      recognition.stop()
      listening.current = false
      return
    }
    if (pending.current || playback.current) return
    listening.current = true
    let endedAt: string | undefined
    recognition.start((transcript) => void sendCommand(transcript, endedAt), {
      onBrowserSpeechEnd: () => {
        endedAt = new Date().toISOString()
      },
      onEnd: () => {
        listening.current = false
      },
    })
  }

  function updateSettings(event: FormEvent<HTMLFormElement>, start: boolean) {
    submit(event, async (api, form) => {
      const settings: Pick<ReplaySettings, 'smart_feed_enabled' | 'voice_enabled'> = {
        smart_feed_enabled: form.has('smart_feed_enabled'),
        voice_enabled: form.has('voice_enabled'),
      }
      await api.json(path + '/settings', 'PATCH', settings)
      setView(await api.json<ReplayView>(path + (start ? '/start' : '/'), start ? 'POST' : 'GET'))
    })
  }

  const locked = busy || speaking || recognition.status !== 'idle'
  const dispatch = useCallback((action: PhoneAction) => {
    switch (action.type) {
      case 'tab':
        setTab(action.tab)
        break
      case 'select':
        setSelectedId(action.id)
        break
      case 'close':
        setSelectedId(undefined)
        break
      case 'accept':
      case 'skip':
      case 'bid':
        void run(async (api) => {
          await api.json(path + '/decisions', 'POST', {
            order_id: Number(action.id),
            action: action.type,
            ...(action.type === 'bid' && { bid: action.price }),
          })
          setSelectedId(undefined)
          setDecisionNote(action.type === 'skip' ? 'Заказ пропущен' : 'Ставка отправлена')
          setView(await api.json<ReplayView>(path + '/'))
        })
        break
    }
  }, [path, run])
  const phone = makeReplayPhone(view, selectedId, tab, reply)

  return (
    <main className="voice-page voice-simulation-page voice-replay" hidden={!visible}>
      <div className="voice-workspace">
        <aside className="voice-controls panel">
          {onDemo && (
            <nav className="voice-section-nav" aria-label="Режим смены">
              <button className="secondary" onClick={onDemo} disabled={running || busy}>Учебный режим</button>
            </nav>
          )}
          {(!view || view.finished) && (
            <form className="replay-form" onSubmit={upload}>
              <h2>Загрузить CSV смены</h2>
              <p className="voice-hint">{fileNames.join(', ')}</p>
              <label>
                Файлы смены
                <input name="files" type="file" accept=".csv,text/csv" multiple required />
              </label>
              <button type="submit" className="primary" disabled={busy}>Загрузить</button>
            </form>
          )}
          {(error || pollError) && <p className="voice-error" role="alert">{error || pollError}</p>}
          {view && (
            <section className="replay-form">
              <h2>Смена {view.shift_id}</h2>
              <p className="voice-hint">{view.ts} · {view.finished ? 'Завершена' : view.started ? 'Идёт' : 'Готова к запуску'}</p>
              {!view.finished && (
                <form
                  className="replay-form"
                  key={JSON.stringify(view.settings)}
                  onSubmit={(event) => {
                    if (!view.started) window.speechSynthesis?.resume()
                    updateSettings(event, !view.started)
                  }}
                >
                  <label>
                    <input type="checkbox" name="smart_feed_enabled" defaultChecked={!view.started || view.settings.smart_feed_enabled} />
                    Умная лента
                  </label>
                  <label>
                    <input type="checkbox" name="voice_enabled" defaultChecked={!view.started || view.settings.voice_enabled} />
                    Голосовой помощник
                  </label>
                  <button type="submit" className={view.started ? 'secondary' : 'primary'} disabled={locked}>
                    {view.started ? 'Применить настройки' : 'Запустить смену'}
                  </button>
                </form>
              )}
              {running && (
                <button className="secondary" disabled={locked} onClick={() => void run(async (api) => {
                  setView(await api.json<ReplayView>(path + '/finish', 'POST'))
                  setPollError('')
                })}>Завершить смену</button>
              )}
              {view.finished && (
                <button className="primary" disabled={busy} onClick={() => void run(async (api) => {
                  const url = URL.createObjectURL(await api.csv(path + '/log.csv'))
                  const link = document.createElement('a')
                  link.href = url
                  link.download = 'log.csv'
                  link.click()
                  setTimeout(() => URL.revokeObjectURL(url), 1000)
                })}>Скачать log.csv</button>
              )}
            </section>
          )}
        </aside>
        <section className="voice-phone-stage" aria-label="Эмулятор телефона">
          <Phone
            state={phone}
            dispatch={dispatch}
            actionsDisabled={locked}
            voice={{
              label: 'Дима · загруженная смена',
              enabled: running && voice,
              supported: running && voice && recognition.supported,
              listening: recognition.status === 'listening',
              processing: busy && !speaking && running,
              speaking,
              draft: recognition.interim,
              error: recognition.error,
              onSpeak: toggleMicrophone,
              onCancel: toggleMicrophone,
              onToggle: toggleMicrophone,
              onStopSpeaking: () => audio.current?.abort(),
            }}
          />
        </section>
        <aside className="voice-assistant panel">
          <div className="voice-panel-heading"><h2>Голосовой помощник</h2><Mic size={18} /></div>
          {running && voice ? (
            <>
              <button className="voice-microphone" disabled={!recognition.supported || busy || speaking} onClick={toggleMicrophone}>
                <Mic size={24} />
                <strong>{recognition.status === 'idle' ? 'Говорить' : 'Остановить микрофон'}</strong>
              </button>
              <form className="voice-command-form" onSubmit={(event) => { event.preventDefault(); void sendCommand(text) }}>
                <input aria-label="Текст команды" placeholder="Или напишите: «бери»" value={text} onChange={(event) => setText(event.target.value)} />
                <button aria-label="Отправить команду" disabled={locked || !text.trim()}><Send size={18} /></button>
              </form>
              {reply && <p className="voice-transcript" role="status">{reply.text}</p>}
              {reply && failedAudio && (
                <button className="secondary" disabled={locked} onClick={() => void run(async (api) => {
                  const latest = await api.json<ReplayView>(path + '/')
                  setView(latest)
                  if (!isAvailable(latest, reply)) throw new Error('Этот заказ уже недоступен.')
                  await present(reply, path, latest)
                })}>Повторить озвучивание</button>
              )}
            </>
          ) : <p className="voice-hint">{running ? 'Голосовой помощник выключен.' : 'Помощник доступен во время смены.'}</p>}
          {decisionNote && <p className="voice-transcript" role="status">{decisionNote}</p>}
        </aside>
      </div>
    </main>
  )
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось выполнить запрос.'
}
