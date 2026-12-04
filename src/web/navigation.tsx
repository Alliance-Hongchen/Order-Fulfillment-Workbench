import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AnchorHTMLAttributes } from 'react';

export type Navigate = (path: string, replace?: boolean) => void;
export const NavigationContext = createContext<Navigate>(() => undefined);

export function readPath() {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

export function useLocation() {
  const [path, setPath] = useState(readPath);
  useEffect(() => {
    const update = () => setPath(readPath());
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  const navigate = useCallback<Navigate>((next, replace) => {
    if (next === window.location.pathname) return;
    if (replace) window.history.replaceState(null, '', next);
    else window.history.pushState(null, '', next);
    setPath(readPath());
    window.scrollTo(0, 0);
  }, []);
  return { path, navigate };
}

export function Link({ href = '/', onClick, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const navigate = useContext(NavigationContext);
  return <a {...props} href={href} onClick={(event) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  }} />;
}
