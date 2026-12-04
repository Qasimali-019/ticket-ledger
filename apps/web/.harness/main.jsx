import React from 'react';
import ReactDOM from 'react-dom/client';
import App from '../src/App.jsx';
import '../src/index.css';
sessionStorage.setItem('tl_splash_seen', 'true');
window.fetch = async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
ReactDOM.createRoot(document.getElementById('root')).render(<App />);
