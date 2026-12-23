import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './ui/style.css';
import { App } from './ui/App';
import { BRAND } from './config/brand';
import { startEffects } from './store/effects';

document.title = BRAND.name;
void startEffects().finally(() => createRoot(document.getElementById('root') as HTMLElement).render(<App />));
