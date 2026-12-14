import { useEffect, useState } from 'react';
import { IS_P2P, parseRoute, type Route } from './lib';
import { p2p } from './p2p';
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

  // Modo P2P: decide se este aparelho é o servidor (anfitrião) ou conecta em um.
  if (IS_P2P) p2p.setRoute(route);

  if (route.page === 'host') return <Host key={route.code} code={route.code} />;
  if (route.page === 'player') return <Player key={route.code} code={route.code} />;
  return <Home />;
}
