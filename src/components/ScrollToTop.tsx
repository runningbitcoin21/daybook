import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

export function ScrollToTop() {
  const { pathname } = useLocation();

  useEffect(() => {
    window.scrollTo(0, 0);
    // On mobile the shell scrolls inside <main>, not the document.
    document.querySelector('main')?.scrollTo?.({ top: 0 });
  }, [pathname]);

  return null;
}