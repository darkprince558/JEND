import { useState, useEffect } from 'react';
import { QuickStart } from './QuickStart';
import Device from './components/retro/Device';
import { CleanMobileApp } from './components/mobile/CleanMobileApp';
import { MobileHome } from './components/mobile/MobileHome';

export default function App() {
  const path = window.location.pathname;

  if (path === '/qr-help') return <QuickStart />;

  // QR/CLI-initiated routes always get the clean mobile UI
  if (path.startsWith('/u/') || path.startsWith('/d/') || path.startsWith('/c/')) {
    return <CleanMobileApp />;
  }

  // For the root path, detect mobile viewport
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 768);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  if (isMobile) {
    return <MobileHome />;
  }

  return <Device />;
}
