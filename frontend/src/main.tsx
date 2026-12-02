import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './sandbox/App'
import { ExperimentApp } from './experiment/App'
import { AppHeader, type Page } from './shared/AppHeader'
import { VoiceWorkspace } from './voice/App'
import './index.css'
function Root() {
  const [mode, setMode] = useState(location.hash)
  useEffect(() => {
    const update = () => setMode(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const page: Page = mode === '#sandbox' ? 'sandbox' : mode.startsWith('#voice') ? 'voice' : 'experiment'
  return (
    <>
      <AppHeader page={page} />
      {page === 'sandbox' ? (
        <App />
      ) : page === 'voice' ? (
        <VoiceWorkspace settingsPage={mode === '#voice-settings'} logsPage={mode === '#voice-logs'} />
      ) : (
        <ExperimentApp />
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
