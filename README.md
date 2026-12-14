# 🎱 Bingo Multiplayer (75 bolas) — PWA em tempo real

O anfitrião abre o painel no celular e espelha na TV. Os jogadores leem o QR Code e recebem uma cartela única no próprio celular, sem cadastro.

| TV / anfitrião | Celular do jogador | Bingo validado |
|---|---|---|
| ![Anfitrião](docs/screenshots/05-host-playing.png) | ![Jogador](docs/screenshots/04-player-marked.png) | ![Vencedor](docs/screenshots/07-host-winner.png) |

## 📱 Versão HTML única (sem servidor, roda direto do celular)

O arquivo **[`bingo.html`](bingo.html)** tem o jogo inteiro e não precisa de computador nem de Node:

- O **celular do anfitrião é o servidor.** Ele cria a sala, sorteia e valida os BINGOs (o mesmo código antifraude) e salva a partida no próprio aparelho. Se a página recarregar, a partida continua.
- **As mensagens passam por servidores MQTT públicos e gratuitos** via WebSocket seguro (WSS): EMQX, HiveMQ e Mosquitto, **os três ao mesmo tempo**. Se um cair, o jogo segue pelos outros. É uma conexão HTTPS comum, então funciona em qualquer rede que abra sites: 4G/5G, Wi‑Fi com isolamento entre aparelhos etc.
- **Tudo é criptografado** (AES‑GCM) com uma chave derivada do código da sala, e o nome do canal é um hash. Quem não sabe o código não consegue ler nem injetar mensagens.
- Todos os aparelhos precisam de internet, mas não precisam estar na mesma rede.

> A primeira versão usava conexão direta entre os celulares (WebRTC/PeerJS). Em muitas redes ela falhava e os jogadores ficavam presos em “carregando”. O relé por MQTT resolve isso.

**Como colocar no ar (grátis, com HTTPS):** os jogadores precisam abrir o mesmo arquivo por um link, então ele tem de estar hospedado. Pelo celular, o caminho mais simples é o **GitHub Pages**:

1. Crie uma conta em github.com e um repositório público, por exemplo `bingo`.
2. Toque em **Add file → Upload files**, envie o `bingo.html` e confirme em **Commit changes**.
3. Vá em **Settings → Pages**, escolha **Branch: main / (root)** e salve.
4. Depois de cerca de 1 minuto, abra `https://SEU-USUARIO.github.io/bingo/bingo.html` e crie a sala. O QR Code já aponta para esse endereço.

Qualquer hospedagem estática funciona: Netlify, Vercel, Cloudflare Pages, tiiny.host…

> ⚠️ Abrir o arquivo direto do gerenciador de arquivos do celular (`file://…`) não serve: o QR Code apontaria para um arquivo que só existe no seu aparelho.

**Dicas:**
- Deixe o celular do anfitrião **com a tela ligada e o Bingo aberto**. Se ele sair do navegador, os jogadores ficam “reconectando” até ele voltar. A tela sempre ligada já funciona automaticamente no GitHub Pages (HTTPS).
- Para usar seus próprios servidores MQTT, rode no console do navegador: `localStorage.setItem('bingo.brokers', '["wss://seu-broker/mqtt"]')`.
- Para gerar o arquivo de novo depois de mudar o código, rode `npm run build:html`. O resultado sai em `dist-single/bingo.html`.

## Como rodar no Wi‑Fi de casa (versão com servidor Node)

Pré-requisito: **Node.js 20+**.

```bash
npm install
npm run build      # gera o front-end
npm start          # sobe tudo na porta 3000
```

O terminal mostra algo como:

```
🎱 Servidor de Bingo rodando (produção) na porta 3000
   Local:      http://localhost:3000
   Rede Wi-Fi: http://192.168.0.15:3000
```

1. No **seu celular** (conectado ao mesmo Wi‑Fi), abra o endereço `Rede Wi-Fi` e toque em **Criar Nova Sala (Anfitrião)**.
2. Espelhe a tela na TV (Chromecast, AirPlay ou HDMI). O botão **⛶** deixa em tela cheia.
3. Os jogadores leem o **QR Code** (ou abrem o endereço e digitam o **código da sala**), escolhem um apelido e jogam.

> Se o anfitrião abrir em `localhost` (ex.: no notebook), o QR Code troca `localhost` pelo IP da rede automaticamente.
> Se os celulares não conseguirem abrir, libere a porta 3000 no firewall do computador.

### Modo desenvolvimento (recarrega ao salvar)

```bash
npm run dev        # Vite em :5173 (--host) + servidor Socket.io em :3001
```

Abra `http://SEU-IP:5173` nos aparelhos.

### HTTPS: tela sempre ligada e instalar como app

Navegadores só liberam a **Screen Wake Lock API** e o **Service Worker** (instalação do PWA) em **HTTPS** ou `localhost`. Em `http://192.168…` a tela pode apagar: o app avisa com o selo “☀︎ Tela pode apagar”. Duas opções:

```bash
npm run start:https   # produção com certificado autoassinado (porta 3000)
npm run dev:https     # desenvolvimento com HTTPS
```

O certificado é autoassinado, então cada aparelho mostra um aviso na primeira vez. Toque em **Avançado → Continuar**. Para jogar com gente remota, publique em um host com HTTPS de verdade (Render, Fly.io, Railway, uma VPS…): é só `npm run build && npm start`, e a porta vem de `PORT`.

## Regras implementadas

- **Cartela 5x5 de 75 bolas:** B 1–15, I 16–30, N 31–45 (4 números + **LIVRE** no centro), G 46–60, O 61–75. Não há números repetidos, e cada jogador da sala recebe uma cartela diferente.
- **Modos de vitória** (o anfitrião troca quando quiser):
  - **Apenas Coluna:** qualquer coluna vertical completa (B, I, N, G ou O). A coluna N fecha com 4 números, porque o LIVRE já conta.
  - **Apenas Linha:** qualquer linha horizontal completa (linhas 1 a 5). A linha do meio fecha com 4 números, por causa do LIVRE.
  - **Linha ou Coluna:** vale qualquer linha horizontal **ou** coluna vertical completa. Se uma bola fechar as duas ao mesmo tempo, o prêmio mostra as duas.
  - **Cartela Cheia:** os 24 números.
- **Antifraude no servidor:** o servidor valida o “BINGO!” usando **somente** a cartela que ele mesmo emitiu e as bolas que ele mesmo sorteou. Só contam números que estão marcados, foram sorteados e fazem parte da cartela.
  - Se houver número marcado que ainda não saiu, o pedido é recusado e o app lista esses números.
  - Se o padrão estiver incompleto, a resposta diz quantos números faltam.
  - O mesmo padrão não paga duas vezes. Depois de “Continuar rodada”, a mesma pessoa pode ganhar com outra coluna.
  - Há um intervalo mínimo entre gritos, contra spam. Um bingo falso aparece como aviso na TV 🙈.
- **Sorteio:** usa RNG criptográfico (`crypto.randomInt`). Tem modo manual e modo automático (3, 5, 8, 10 ou 15 s), com pausa. O automático para sozinho quando alguém bate.

## Funcionalidades

**Anfitrião (TV)**
- QR Code e código da sala. O QR fica grande no lobby e diminui quando o jogo começa.
- Lista de jogadores com status online. Toque num nome para remover a pessoa.
- Bola atual gigante com animação, as últimas 5 bolas e o painel 1–75.
- Leitura em voz alta em pt‑BR (Web Speech API), que pode ser ligada e desligada.
- Ao ser validado um bingo, abre um modal com confete, o nome do vencedor e a cartela conferida (padrão vencedor destacado). Ele tem duas opções: **Continuar rodada (próximo prêmio)** ou **Reiniciar partida (novas cartelas)**.
- Atalho: **Espaço / Enter** sorteia (útil com teclado ou controle remoto).

**Jogador (celular)**
- Cabeçalho com apelido, modo, sala, bolas sorteadas e a última bola em tempo real.
- Cartela grande e tátil com vibração ao marcar. As marcações ficam salvas no aparelho.
- No ⚙️: **Marcação automática** e **Destacar números já sorteados**, ambos desligados por padrão. Ali também aparece o painel das bolas sorteadas.
- O botão **GRITAR BINGO!** está sempre ativo e **brilha** quando a cartela marcada já forma um padrão.

**Robustez**
- **Reconexão automática:** um `playerId` fica salvo no `localStorage`. Quem bloqueia a tela, perde o Wi‑Fi ou recarrega a página volta com a **mesma cartela**. O anfitrião também retoma a sala (token salvo no aparelho).
- Ao desbloquear a tela, o app reconecta na hora.
- Screen Wake Lock no anfitrião e nos jogadores, pedido de novo sempre que a aba volta a ficar visível.
- As salas ficam em memória e são removidas depois de 6 h sem ninguém conectado. **Reiniciar o servidor apaga as salas.**

## Estrutura

```
shared/bingo.ts      lógica pura: cartelas, padrões, validação (usada no servidor, no cliente e nos testes)
shared/protocol.ts   contrato tipado dos eventos
shared/rooms.ts      RoomManager: salas em memória, sorteio, antifraude, reinício (Node e navegador)
shared/service.ts    regras dos eventos, independentes do transporte (Socket.io ou relé MQTT)
server/app.ts        Express + Socket.io: conexões, arquivos estáticos
client/src/p2p.ts    transporte da versão HTML única (anfitrião = servidor, relé MQTT criptografado)
client/src/mqtt.ts   cliente MQTT 3.1.1 mínimo sobre WebSocket
bingo.html           versão HTML única já gerada
server/index.ts      inicialização (HTTP/HTTPS, IPs da rede)
client/              React + Vite + Tailwind (PWA: manifest + service worker)
tests/               Vitest: lógica, RoomManager e teste ponta a ponta com sockets reais
```

## Testes

```bash
npm test           # 48 testes
npm run typecheck
```

Os testes cobrem:
- 10.000 cartelas aleatórias: faixas, ausência de repetição e o LIVRE.
- Cada coluna e a cartela cheia, com casos negativos: linha ou diagonal não vale no modo coluna, coluna ou diagonal não vale no modo linha, 23 de 24 não é cartela cheia, número marcado mas não sorteado é recusado.
- Uma simulação de 300 partidas × 76 estados × 4 modos, comparada com um oráculo independente, para garantir que não há falso positivo nem falso negativo.
- RoomManager: unicidade das cartelas, sorteio sem repetição, timer automático, anti-spam, reinício e limpeza de salas.
- Fluxo completo com servidor e clientes Socket.io reais: criar sala, entrar, bingo falso, sorteio, bingo válido, reinício e reconexão.
