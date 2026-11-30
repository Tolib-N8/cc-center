import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { init } from './lib/store';
import { startDataPump } from './lib/terminals';

startDataPump();
init().then(() => createRoot(document.getElementById('root')!).render(<App />));
