import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

import './styles/variables.css';
import './styles/roleThemes.css';
import './styles/reset.css';
import './styles/layout.css';
import './styles/components.css';
import './styles/assistant.css';

// Render can replace hashed chunks while an already-open tab still points at
// the previous deployment. Recover automatically instead of leaving users on
// a broken screen; the session guard prevents an infinite reload loop.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const recoveryKey = 'bfa_chunk_recovery_attempted';
  if (!sessionStorage.getItem(recoveryKey)) {
    sessionStorage.setItem(recoveryKey, '1');
    window.location.reload();
  }
});
window.addEventListener('load', () => sessionStorage.removeItem('bfa_chunk_recovery_attempted'));

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
