import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from 'selfsigned';
import { createBingoServer, lanAddresses } from './app';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isProd = process.env.NODE_ENV === 'production';
const useHttps = process.env.HTTPS === '1';
// Em dev o Vite (5173) serve o front e faz proxy para cá; em produção tudo sai daqui.
const port = Number(process.env.PORT ?? (isProd ? 3000 : 3001));

async function main() {
  let tls: { key: string; cert: string } | undefined;
  if (useHttps) {
    const ips = lanAddresses();
    const pems = await generate([{ name: 'commonName', value: 'bingo.local' }], {
      notAfterDate: new Date(Date.now() + 30 * 86_400_000),
      extensions: [
        {
          name: 'subjectAltName',
          altNames: [{ type: 2, value: 'localhost' }, ...['127.0.0.1', ...ips].map((ip) => ({ type: 7 as const, ip }))],
        },
      ],
    });
    tls = { key: pems.private, cert: pems.cert };
  }

  const bingo = createBingoServer({ staticDir: isProd ? path.join(root, 'client', 'dist') : undefined, tls });
  const actualPort = await bingo.listen(port);
  const proto = useHttps ? 'https' : 'http';

  console.log(`\n🎱 Servidor de Bingo rodando (${isProd ? 'produção' : 'dev / API'}) na porta ${actualPort}`);
  if (isProd) {
    console.log(`   Local:      ${proto}://localhost:${actualPort}`);
    for (const ip of lanAddresses()) console.log(`   Rede Wi-Fi: ${proto}://${ip}:${actualPort}`);
    console.log('');
  } else {
    console.log('   (abra a URL que o Vite mostrar, porta 5173)\n');
  }

  const shutdown = () => {
    bingo.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
