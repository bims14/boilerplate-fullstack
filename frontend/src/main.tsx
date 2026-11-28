import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './sandbox/App'
import { ExperimentApp } from './experiment/App'
import './index.css'
function Root() {
  const [mode, setMode] = useState(location.hash)
  useEffect(() => {
    const update = () => setMode(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  return mode === '#sandbox' ? <App /> : <ExperimentApp />
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
