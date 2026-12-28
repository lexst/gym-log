import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { ensureSeed, ensureCatalog } from './store.js';
import { startAutoSync } from './sync.js';
import './styles.css';

ensureSeed();
ensureCatalog();
createRoot(document.getElementById('root')).render(<App />);
startAutoSync();

// While the iPhone keyboard is open, iOS moves fixed bars (timer, tabs) up
// with it and scrolls the page to keep the field clear of them, so the
// focused field jumps. Hide the bars while a text field has focus.
const isField = (el) =>
  el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'file', 'date'].includes(el.type)));
document.addEventListener('focusin', (e) => {
  if (isField(e.target)) document.body.classList.add('typing');
});
document.addEventListener('focusout', () => {
  // Focus moving to the next field fires focusout first; check after it settles.
  setTimeout(() => {
    if (!isField(document.activeElement)) document.body.classList.remove('typing');
  }, 50);
});

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
