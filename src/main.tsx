import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installProductionLockdown } from './utils/productionGuard';
import './App.css';

// Initialize early capture reload and refresh lockdown guard across all application windows
installProductionLockdown();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
