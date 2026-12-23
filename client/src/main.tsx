import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import './styles.css';
import Landing from './pages/Landing';
import Try from './pages/Try';
import Chat from './pages/Chat';
import Ops from './pages/Ops';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/try" element={<Try />} />
        <Route path="/chat/:id" element={<Chat />} />
        <Route path="/ops" element={<Ops />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
