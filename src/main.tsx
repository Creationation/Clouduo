import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { installGlobalCapture } from './lib/log'
import { seedDemoTasks } from './lib/demo'

// Avant tout le reste : une erreur au démarrage doit déjà finir au journal.
installGlobalCapture()
void seedDemoTasks()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

