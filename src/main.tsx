import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { VisitAnalytics } from './VisitAnalytics'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
      <VisitAnalytics />
    </BrowserRouter>
  </StrictMode>,
)
