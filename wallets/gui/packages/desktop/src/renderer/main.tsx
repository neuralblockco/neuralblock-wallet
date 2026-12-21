// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
// Inter (SIL OFL 1.1), bundled by Vite as local woff2 files: the CSP allows no remote fonts.
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/800.css';
import './styles/app.css';

const el = document.getElementById('root');
// The whole window too sits in an error boundary: a crash shows a card, never a blank page.
if (el) createRoot(el).render(React.createElement(React.StrictMode, null, React.createElement(ErrorBoundary, null, React.createElement(App))));
