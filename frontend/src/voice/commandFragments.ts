import { parseFastCommand } from './speech'
export const COMMAND_SETTLE_MS = 650
export function appendCommandFragment(buffer: string, fragment: string) {
  const next = fragment.trim().replace(/[.!?,]+$/, '')
  const previous = buffer.toLowerCase()
  const normalized = next.toLowerCase()
  if (!buffer || normalized.startsWith(previous)) return next.slice(0, 1000)
  if (previous.endsWith(normalized)) return buffer
  // A repeated action verb starts a correction, rather than appending to an abandoned phrase.
  if (
    /^(повысь|повыси|повышай|подними|увеличь|добавь|накинь|ставь|поставь|предложи|возьми|прими|принимай|бери|выбери|открой|пропусти|сбрось|сколько|озвучь)(?:\s|$)/i.test(
      next,
    )
  )
    return next.slice(0, 1000)
  const joined = `${buffer} ${next}`.slice(0, 1000)
  if (!completeSpokenCommand(joined) && completeSpokenCommand(next)) return next.slice(0, 1000)
  return joined
}
export function completeSpokenCommand(text: string) {
  const intent = parseFastCommand(text)
  return intent.kind ? intent : null
}
