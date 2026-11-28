import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './sandbox/App'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
