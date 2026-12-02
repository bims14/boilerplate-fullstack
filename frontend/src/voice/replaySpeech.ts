import type { ReplayUtterance, ReplayView } from './shiftReplayApi'

export function isAvailable(view: ReplayView, utterance: ReplayUtterance) {
  if (utterance.action !== 'recommend') return true
  const id = utterance.order_id
  return id !== undefined && !view.decisions[id] &&
    [...view.feed, ...view.notifications].some((order) => order.order_id === id && order.matches_filters)
}

export function speakReplay(
  text: string,
  signal: AbortSignal,
  onStart: (startedAt: string) => Promise<unknown>,
) {
  return new Promise<void>((resolve, reject) => {
    const synth = window.speechSynthesis
    if (signal.aborted) return reject(signal.reason)
    if (!synth || typeof SpeechSynthesisUtterance !== 'function') {
      return reject(new Error('В этом браузере нет озвучивания. Текст ответа доступен на экране.'))
    }

    const speech = new SpeechSynthesisUtterance(text)
    speech.lang = 'ru-RU'
    let acknowledgement: Promise<unknown> | undefined
    const timeout = window.setTimeout(
      () => stop(new Error('Озвучивание не завершилось. Проверьте настройки звука браузера.')),
      12000,
    )
    function clear() {
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      speech.onstart = speech.onend = speech.onerror = null
    }
    function stop(error: unknown) {
      clear()
      synth.cancel()
      // Let a playback acknowledgement already sent to the server settle before
      // accepting the next command or allowing the shift to finish.
      Promise.resolve(acknowledgement).then(() => reject(error), reject)
    }
    function abort() {
      stop(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    speech.onstart = () => {
      if (acknowledgement) return
      acknowledgement = onStart(new Date().toISOString())
      void acknowledgement.catch(() => {})
    }
    speech.onend = () => {
      clear()
      if (!acknowledgement) return reject(new Error('Браузер не подтвердил начало озвучивания.'))
      acknowledgement.then(() => resolve(), reject)
    }
    speech.onerror = () => stop(new Error('Браузер не смог озвучить ответ. Разрешите воспроизведение звука.'))
    try {
      synth.speak(speech)
    } catch (error) {
      stop(error)
    }
  })
}
