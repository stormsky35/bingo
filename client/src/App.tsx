import { useEffect, useState } from 'react';
import { parseRoute, type Route } from './lib';
import { Home } from './pages/Home';
import { Host } from './pages/Host';
import { Player } from './pages/Player';

export function App() {
  const [route, setRoute] = useState<Route>(parseRoute);
  useEffect(() => {
    const onPop = () => setRoute(parseRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  if (route.page === 'host') return <Host key={route.code} code={route.code} />;
  if (route.page === 'player') return <Player key={route.code} code={route.code} />;
  return <Home />;
}
