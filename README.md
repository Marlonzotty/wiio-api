# Wiio API (somente leitura)

API HTTP sobre o painel da Wiio (`app.wiio.io`), feita para o **Vital Hub / app de conferência de pedidos** puxar os dados sozinho, em vez de ser alimentada à mão.

A Wiio não tem API pública. Este serviço reproduz o que o navegador faz (login por formulário, exportação da lista de pedidos, páginas de tickets e de finanças) e devolve tudo em JSON.

**Só leitura.** O serviço usa apenas GET nas páginas e os dois POSTs que a própria tela usa para *pedir* dados (lista/exportação de pedidos). Ele não paga, não altera pedido, não muda endereço e não abre ticket.

## O que ele entrega

| Endpoint | O que traz |
| --- | --- |
| `GET /health` | Estado do serviço e modo (live/mock). |
| `GET /orders` | Todos os pedidos (222 na conta hoje), um objeto por pedido, com código de rastreio. |
| `GET /orders?days=30` | Filtro por período (data do pedido). |
| `GET /orders?store=fonovital` | Filtro por loja (`fonovital`, `fonovitalltda`). |
| `GET /orders?withTracking=false` | Pedidos pagos **sem** código de rastreio. |
| `GET /orders?q=myrna` | Busca por cliente, número ou código. |
| `GET /orders/1213` | Um pedido + detalhe da Wiio (`To be distributed`, situação do rastreio, destinatário). |
| `GET /tickets` | Tickets de suporte abertos, com protocolo (PD...). |
| `GET /balance` | Saldo na Wiio. |
| `GET /sync` | Pacote completo: saldo + resumo + pedidos + tickets (o que o painel consome). |

### Formato de um pedido

```json
{
  "orderNumber": "1213",
  "store": "fonovital",
  "orderTime":       { "raw": "2026/12/22 22:25:26", "iso": "2026-12-22T22:25:26" },
  "paymentTime":     { "raw": "2026/12/22 22:25:26", "iso": "2026-12-22T22:25:26" },
  "wiioPaymentTime": { "raw": "2026/12/23 6:32:46",  "iso": "2026-12-23T06:32:46" },
  "country": "Brazil",
  "customerName": "Miguel Carlos Pinho Telles",
  "amount": 11,
  "tax": 0,
  "finalPrice": 11,
  "shippingMethod": "PRC Shipping-sensitive",
  "trackingNumber": "RGTS612230701110001",
  "products": [{ "name": "earphone", "amount": 11 }]
}
```

As datas vêm como a Wiio mostra (fuso da plataforma, UTC+8). O campo `iso` é o mesmo valor em formato ordenável, **sem** conversão de fuso. O `raw` é a verdade; converter para Brasília é decisão de quem consome.

### Detalhe do pedido (`/orders/:numero`)

```json
"detail": {
  "dispatchStatus": "To be distributed",
  "logisticsStatus": "not found",
  "trackingNumber": "RGTS612170932370040",
  "recipient": "Joana Darc Teixeira",
  "phone": "5566996366769",
  "document": "359.249.691-34",
  "zipCode": "78850-000",
  "city": "Primavera do Leste",
  "product": "earphone",
  "sku": "DZMP242.01",
  "quantity": 1
}
```

## Como rodar

```bash
npm install
cp .env.example .env      # preencha WIIO_PASSWORD
npm start                 # http://localhost:8787
```

Sem tocar na Wiio (usando as amostras reais em `fixtures/`):

```bash
npm run start:mock
curl localhost:8787/sync | jq .summary
```

Testes dos parsers contra as amostras reais:

```bash
npm test
```

## Variáveis de ambiente

| Nome | Para quê |
| --- | --- |
| `WIIO_EMAIL` | Conta da Wiio (`marcofertas0@gmail.com`). |
| `WIIO_PASSWORD` | Senha da conta. **Nunca** no código, só no ambiente do host. |
| `WIIO_COOKIE` | Alternativa opcional: cookie de sessão copiado do navegador (`a=1; b=2`), para quando o login estiver bloqueado por verificação humana. |
| `API_KEY` | Se preenchida, o painel precisa mandar `X-Api-Key`. Vazio = aberto (só para uso local). |
| `ALLOWED_ORIGINS` | Origens liberadas no CORS, separadas por vírgula, ou `*`. |
| `CACHE_TTL_SECONDS` | Quanto tempo cada resposta fica em memória (padrão 300). |
| `WIIO_MOCK=1` | Roda com as amostras locais, sem falar com a Wiio. |

## Publicar

**Vercel** (mesmo lugar do painel): importe este repositório, adicione `WIIO_EMAIL`, `WIIO_PASSWORD` e `API_KEY` em *Settings → Environment Variables*, e faça o deploy. O `vercel.json` já manda todas as rotas para `api/index.js`.

**Qualquer servidor Node 20+**: `npm ci && npm start` com as variáveis no ambiente (systemd, PM2, Docker, Render, Railway).

## Como funciona por dentro

1. `POST /RetailerLogin/User` (email, password, loginname, type) — é exatamente o que o `doLogin()` da página de login manda. A resposta é JSON `{HasError, Message, ResultObject}`.
2. `POST /CustomOrder/ExportWiioOrderData` — o botão "Export" da tela de pedidos. Devolve a URL de um `.xls` com a lista completa.
3. O `.xls` é baixado e lido (`xlsx`); cada linha de produto é agrupada por pedido.
4. `GET /CustomAfterSale/Index` — tickets (o protocolo é a coluna "Latest Tracking Number").
5. `GET /CustomSetting/Account` — saldo.
6. `GET /CustomAfterSale/OrderDetail?id=<OrderId>` — detalhe do pedido. Precisa do **OrderId interno da Wiio**, que só a lista de tickets expõe; por isso o detalhe sai para pedidos que têm ticket (justamente os parados).

## Limites conhecidos

- **Sem rastreio ao vivo.** A Wiio não guarda o histórico do rastreio: a página dela carrega um widget do 17TRACK (`17track_api_p.js`, hoje fora do ar, 404). O que a Wiio tem é o status dela (`not found`). Movimento de pacote continua vindo do 17TRACK, via Instinct.
- **`To be distributed` só nos pedidos com ticket**, pelo motivo acima (falta o OrderId dos demais).
- **Login frágil por natureza.** Se a Wiio colocar captcha/2FA no login, use `WIIO_COOKIE`.
- **Uma sessão por processo.** Cada instância loga uma vez e reaproveita o cookie; se a Wiio derrubar a sessão, o cliente loga de novo sozinho (uma tentativa).
- **Cuidado com o ritmo.** As respostas ficam em cache (`CACHE_TTL_SECONDS`). Não baixe o cache para zero: rajadas de login/exportação numa conta real chamam atenção.

## Aviso

Isto conversa com um sistema que não oferece API pública. Use com a conta do próprio dono, em ritmo de gente (cache ligado), e revise os termos da Wiio antes de rodar em produção de terceiros.
