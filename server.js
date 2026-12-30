import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { extractLinks, parseDomains, clickLink } from './links.js';

const app = express();

// ─── Configuração ────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT || '3001', 10);

// Token de autenticação: em produção o Electron injeta via env;
// em dev usa o valor do .env (DEV_API_TOKEN).
const API_TOKEN = process.env.API_TOKEN || process.env.DEV_API_TOKEN || '';

// ─── Middlewares ─────────────────────────────────────────────────────────────

// CORS restrito a localhost
app.use(cors({
  origin: ['http://localhost:5173', 'http://localhost:3000', 'null'],
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '1mb' }));

// Middleware de autenticação para rotas sensíveis
function requireAuth(req, res, next) {
  if (!API_TOKEN) {
    // Sem token configurado (dev sem .env): permite sem auth
    return next();
  }
  const auth = req.headers['authorization'] || '';
  if (auth !== `Bearer ${API_TOKEN}`) {
    return res.status(401).json({ error: 'Não autorizado.' });
  }
  next();
}

// ─── Utilitários ─────────────────────────────────────────────────────────────

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const LOG_LIMIT = 200;

// ─── Estado global ────────────────────────────────────────────────────────────

let activeClient = null;
let starting = false;
let sseClients = [];

// ─── SSE / Logs ──────────────────────────────────────────────────────────────

function sendLog(message, type = 'info') {
  console.log(`[${type.toUpperCase()}] ${message}`);
  const logData = JSON.stringify({ message, type, timestamp: new Date().toISOString() });
  sseClients.forEach(client => {
    try { client.write(`data: ${logData}\n\n`); } catch (_) {}
  });
}

// EventSource não envia cabeçalhos, por isso o token vem na URL
app.get('/logs', (req, res) => {
  if (API_TOKEN && req.query.token !== API_TOKEN) {
    return res.status(401).json({ error: 'Não autorizado.' });
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  const heartbeat = setInterval(() => {
    try { res.write(':\n\n'); } catch (_) {}
  }, 15000);

  sseClients.push(res);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients = sseClients.filter(c => c !== res);
  });
});

// ─── Health check ─────────────────────────────────────────────────────────────

app.get('/health', (req, res) => {
  res.json({ ok: true, monitoring: activeClient !== null });
});

// ─── Telegram ────────────────────────────────────────────────────────────────

async function sendTelegramMessage(token, chatId, message) {
  if (!token || !chatId) return { success: false, error: 'Token ou Chat ID não informados.' };

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML' })
    });

    if (!res.ok) {
      const body = await res.text();
      let msg = body;
      try { msg = JSON.parse(body).description || body; } catch (_) {}
      return { success: false, error: msg };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message || 'Erro de rede' };
  }
}

// ─── WhatsApp ─────────────────────────────────────────────────────────────────

// Códigos de erro da Meta que significam "fora da janela de 24h"
const WA_WINDOW_ERRORS = new Set([131047, 131026, 132000]);

async function sendWhatsAppMessage(token, phoneNumberId, to, message) {
  if (!token || !phoneNumberId || !to) {
    return { success: false, error: 'Configurações de WhatsApp incompletas.' };
  }

  const cleanTo = String(to).replace(/\D/g, '');
  if (!cleanTo) return { success: false, error: 'Número inválido.' };

  const url = `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`;
  const headers = {
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json'
  };

  // 1️⃣ Tenta mensagem de texto livre (funciona se o número mandou msg nas últimas 24h)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: cleanTo,
        type: 'text',
        text: { preview_url: false, body: message }
      })
    });

    const data = await res.json().catch(() => ({}));

    if (res.ok) return { success: true };

    const errorCode = data?.error?.code;

    // 2️⃣ Fora da janela de 24h → tenta template hello_world como fallback
    if (WA_WINDOW_ERRORS.has(errorCode)) {
      console.warn(`[WhatsApp] Fora da janela 24h (${cleanTo}), tentando template hello_world...`);
      return sendWhatsAppTemplate(url, headers, cleanTo);
    }

    // Outros erros → traduz o mais comum
    const friendlyError = translateWaError(errorCode, data?.error?.message);
    return { success: false, error: friendlyError };
  } catch (err) {
    return { success: false, error: err.message || 'Erro de rede ao contatar API WhatsApp.' };
  }
}

// Fallback: envia template padrão hello_world (disponível em toda conta Meta)
async function sendWhatsAppTemplate(url, headers, cleanTo) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: cleanTo,
        type: 'template',
        template: {
          name: 'hello_world',
          language: { code: 'en_US' }
        }
      })
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok) return { success: true, viaTemplate: true };

    const friendlyError = translateWaError(data?.error?.code, data?.error?.message);
    return { success: false, error: `Template também falhou: ${friendlyError}` };
  } catch (err) {
    return { success: false, error: `Erro ao enviar template: ${err.message}` };
  }
}

function translateWaError(code, originalMsg) {
  const map = {
    100:    'Parâmetro inválido. Verifique o Phone Number ID.',
    190:    'Token de acesso inválido ou expirado. Gere um novo no Meta Business.',
    131000: 'Erro interno da Meta. Tente novamente.',
    131005: 'Permissão negada. Verifique as permissões do token.',
    131008: 'Parâmetro obrigatório ausente.',
    131009: 'Valor de parâmetro inválido.',
    131016: 'Número de destino inválido ou não registrado no WhatsApp.',
    131021: 'O remetente e o destinatário são o mesmo número.',
    131026: 'Mensagem não entregue (fora da janela de 24h). Template hello_world também falhou.',
    131047: 'Fora da janela de atendimento de 24h. Template hello_world também falhou.',
    131051: 'Tipo de mensagem não suportado.',
    132000: 'Número não está no WhatsApp.',
    132001: 'Template não encontrado. Verifique se hello_world existe na sua conta Meta.',
    132005: 'Template com idioma não suportado.',
  };
  return map[code] || originalMsg || `Erro desconhecido (código ${code})`;
}

// ─── Rota: Testar WhatsApp ────────────────────────────────────────────────────

app.post('/test-whatsapp', requireAuth, async (req, res) => {
  const { whatsappConfig, whatsappNumbers = [] } = req.body;

  if (!whatsappConfig?.apiToken || !whatsappConfig?.phoneNumberId) {
    return res.status(400).json({ error: 'Bearer Token ou Phone Number ID não configurado.' });
  }

  if (whatsappNumbers.length === 0) {
    return res.status(400).json({ error: 'Nenhum número de destinatário configurado.' });
  }

  const results = [];

  for (const num of whatsappNumbers) {
    const testMsg = '🧪 *Teste — Email Reader 77 Pro*\n\nSua integração com WhatsApp está funcionando! ✅\n\nVocê receberá alertas aqui quando um email corresponder às suas palavras-chave.';
    const result = await sendWhatsAppMessage(
      whatsappConfig.apiToken,
      whatsappConfig.phoneNumberId,
      num,
      testMsg
    );
    results.push({ number: num, ...result });
    console.log(`[WhatsApp Test] ${num} →`, result);
  }

  const allOk = results.every(r => r.success);
  res.status(allOk ? 200 : 207).json({ results });
});

// ─── Auto-clicker ─────────────────────────────────────────────────────────────

const LINK_PREVIEW_LIMIT = 60;

// ─── Validação de entrada ─────────────────────────────────────────────────────

function validateStartPayload(body) {
  const { emailConfig, clickerConfig } = body;
  if (!emailConfig?.server || !emailConfig?.port || !emailConfig?.username || !emailConfig?.password) {
    return 'Configuração de email incompleta (servidor, porta, usuário e senha são obrigatórios).';
  }
  const port = parseInt(emailConfig.port, 10);
  if (isNaN(port) || port < 1 || port > 65535) {
    return 'Porta de email inválida.';
  }
  if (clickerConfig?.enabled && parseDomains(clickerConfig.domains).length === 0) {
    return 'Auto-clique ligado sem nenhum site liberado. Informe os sites permitidos.';
  }
  return null;
}

// ─── Rotas principais ─────────────────────────────────────────────────────────

app.post('/start', requireAuth, async (req, res) => {
  const {
    emailConfig,
    telegramConfig,
    keywords = [],
    whatsappConfig,
    whatsappNumbers = [],
    platformUsage = {},
    clickerConfig = {}
  } = req.body;

  const validationError = validateStartPayload(req.body);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  if (activeClient || starting) {
    return res.status(400).json({ error: 'Monitoramento já está em andamento.' });
  }

  starting = true;
  const allowedDomains = parseDomains(clickerConfig.domains);

  sendLog('Serviço de monitoramento iniciado.', 'info');
  sendLog('Conectando ao servidor IMAP...', 'info');

  const port = parseInt(emailConfig.port, 10);
  const secure = port === 993 || port === 465;

  const client = new ImapFlow({
    host: emailConfig.server,
    port,
    secure,
    auth: {
      user: emailConfig.username,
      pass: emailConfig.password
    },
    logger: false
  });

  // Registrado antes de conectar: sem ouvinte, um erro de rede derrubaria o servidor.
  client.on('error', (err) => {
    sendLog(`Erro IMAP: ${err.message}`, 'error');
    if (activeClient === client) activeClient = null;
  });

  client.on('close', () => {
    // Ao clicar em Parar, activeClient já é null e o aviso não aparece.
    if (activeClient !== client) return;
    sendLog('Conexão IMAP encerrada inesperadamente.', 'error');
    activeClient = null;
  });

  try {
    await client.connect();
    sendLog(`Conectado como ${emailConfig.username}`, 'success');
  } catch (err) {
    sendLog(`Erro ao conectar: ${err.message}`, 'error');
    return res.status(500).json({ error: `Erro de conexão IMAP: ${err.message}`, details: err.message });
  } finally {
    starting = false;
  }

  activeClient = client;



  try {
    const mailbox = await client.mailboxOpen('INBOX');
    if (!mailbox) {
      sendLog('Caixa de entrada não encontrada.', 'error');
    } else {
      sendLog('Aguardando novos emails...', 'info');

      client.on('exists', async (data) => {
        const { prevCount, count } = data;

        for (let seq = prevCount + 1; seq <= count; seq++) {
          try {
            const message = await client.fetchOne(seq, { source: true });
            if (!message?.source) continue;

            const parsed = await simpleParser(message.source);

            const sender = parsed.from?.text || 'Remetente Desconhecido';
            const subject = parsed.subject || 'Sem Assunto';
            const textContent = parsed.text || '';
            const htmlContent = parsed.html || '';

            const lowerSubject = subject.toLowerCase();
            const lowerText = textContent.toLowerCase();
            const lowerHtml = htmlContent.toLowerCase();

            sendLog(`Novo email de: ${sender} — "${subject}"`, 'info');

            // ── Verificar palavras-chave ──────────────────────────────────
            let matchedKeyword = null;

            if (keywords.length === 0) {
              // Sem filtro: notifica tudo
              matchedKeyword = '*';
            } else {
              for (const kw of keywords) {
                if (!kw.trim()) continue;
                const lowerKw = kw.toLowerCase();
                if (lowerSubject.includes(lowerKw) || lowerText.includes(lowerKw) || lowerHtml.includes(lowerKw)) {
                  matchedKeyword = kw;
                  break;
                }
              }
            }

            if (matchedKeyword) {
              const label = matchedKeyword === '*' ? '(sem filtro)' : `"${matchedKeyword}"`;
              sendLog(`Palavra-chave ${label} encontrada! Enviando notificação...`, 'warning');

              const safeSender  = escapeHtml(sender);
              const safeSubject = escapeHtml(subject);
              const safeKeyword = matchedKeyword === '*' ? '(todos os emails)' : escapeHtml(matchedKeyword);

              // ── Telegram ─────────────────────────────────────────────────
              if (platformUsage.useTelegram) {
                const msg = `🚨 <b>Alerta de Email</b>\n\n<b>De:</b> ${safeSender}\n<b>Assunto:</b> ${safeSubject}\n<b>Palavra-chave:</b> ${safeKeyword}`;
                const result = await sendTelegramMessage(telegramConfig?.botToken, telegramConfig?.chatId, msg);
                if (result.success) {
                  sendLog('Notificação enviada para o Telegram.', 'success');
                } else {
                  sendLog(`Telegram falhou: ${result.error}`, 'error');
                }
              }

              // ── WhatsApp ─────────────────────────────────────────────────
              if (platformUsage.useWhatsApp) {
                if (whatsappNumbers.length > 0) {
                  const waMsg = `🚨 *Alerta de Email*\n\n*De:* ${sender}\n*Assunto:* ${subject}\n*Palavra-chave:* ${matchedKeyword === '*' ? '(todos)' : matchedKeyword}`;
                  for (const num of whatsappNumbers) {
                    const result = await sendWhatsAppMessage(
                      whatsappConfig?.apiToken,
                      whatsappConfig?.phoneNumberId,
                      num,
                      waMsg
                    );
                    if (result.success) {
                      sendLog(`WhatsApp enviado para ${num}`, 'success');
                    } else {
                      sendLog(`WhatsApp falhou para ${num}: ${result.error}`, 'error');
                    }
                  }
                } else {
                  sendLog('WhatsApp ativado mas nenhum número configurado.', 'warning');
                }
              }

              // ── Auto-clicker (apenas em emails que bateram a palavra-chave) ─
              if (clickerConfig.enabled) {
                const allContent = `${subject} ${textContent} ${htmlContent}`;
                const links = extractLinks(allContent);

                if (links.length > 0) {
                  sendLog(`${links.length} link(s) encontrado(s). Abrindo só os de sites liberados...`, 'info');
                  for (const link of links) {
                    const preview = link.substring(0, LINK_PREVIEW_LIMIT);
                    const result = await clickLink(link, { domains: allowedDomains, filter: clickerConfig.filter });
                    if (result.skipped) continue;
                    if (result.success) {
                      sendLog(`Link clicado (${result.status}): ${preview}...`, 'success');
                    } else {
                      sendLog(`Falha no link: ${preview}... (${result.status || result.error})`, 'error');
                    }
                  }
                } else {
                  sendLog('Nenhum link encontrado no email.', 'info');
                }
              }
            }
          } catch (err) {
            sendLog(`Erro ao processar mensagem seq ${seq}: ${err.message}`, 'error');
          }
        }
      });
    }

    res.json({ success: true, message: 'Monitoramento iniciado.' });
  } catch (err) {
    sendLog(`Erro ao abrir caixa de entrada: ${err.message}`, 'error');
    activeClient = null;
    res.status(500).json({ error: 'Erro ao abrir caixa de entrada', details: err.message });
  }
});

app.post('/stop', requireAuth, async (req, res) => {
  if (!activeClient) {
    return res.json({ success: true, message: 'Nenhum monitoramento ativo.' });
  }

  const clientToStop = activeClient;
  activeClient = null;

  try {
    await clientToStop.logout();
    sendLog('Monitoramento parado.', 'warning');
    res.json({ success: true, message: 'Monitoramento parado.' });
  } catch (err) {
    // Mesmo com erro no logout, consideramos parado
    try { clientToStop.close(); } catch (_) {}
    sendLog('Monitoramento encerrado (com erro no logout).', 'warning');
    res.json({ success: true, message: 'Monitoramento encerrado.' });
  }
});

// ─── Graceful shutdown ────────────────────────────────────────────────────────

async function gracefulShutdown(signal) {
  console.log(`\n[${signal}] Encerrando servidor...`);
  if (activeClient) {
    try { await activeClient.logout(); } catch (_) {}
    activeClient = null;
  }
  sseClients.forEach(c => { try { c.end(); } catch (_) {} });
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT',  () => gracefulShutdown('SIGINT'));

// ─── Iniciar ──────────────────────────────────────────────────────────────────

app.listen(PORT, '127.0.0.1', (err) => {
  if (err) {
    console.error(`[ERRO] ${err.code}: ${err.message}`);
    process.exit(1);
  }
  console.log(`[READY] Backend escutando em http://127.0.0.1:${PORT}`);
  process.parentPort?.postMessage({ type: 'ready' });
});
