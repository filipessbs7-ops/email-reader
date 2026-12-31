import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Mail, Send, KeyRound, Play, Square, Activity, Settings, Trash2, Plus, MousePointer2, ExternalLink, CheckCircle, XCircle, Loader } from 'lucide-react';
import { Card, CardHeader, CardContent, cn } from './components/ui';
import { EmailConfig, TelegramConfig, WhatsAppConfig, PlatformUsage, ClickerConfig, LogEntry } from './types';

// ─── Constantes ───────────────────────────────────────────────────────────────

const API_URL = 'http://127.0.0.1:3001';
const LOG_MAX = 150;
const HEALTH_INTERVAL_MS = 10_000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

declare global {
  interface Window {
    electronAPI?: {
      getApiToken: () => Promise<string>;
    };
  }
}

async function getApiToken(): Promise<string> {
  if (window.electronAPI?.getApiToken) {
    try {
      return await window.electronAPI.getApiToken();
    } catch (_) {}
  }
  // Fallback para desenvolvimento sem Electron (usa token do .env)
  return 'dev-local-token-emailreader';
}

function makeAuthHeaders(token: string) {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`
  };
}

// ─── Defaults ─────────────────────────────────────────────────────────────────

const defaultEmailConfig: EmailConfig = { server: 'imap.gmail.com', port: '993', username: '', password: '' };
const defaultTelegramConfig: TelegramConfig = { botToken: '', chatId: '' };
const defaultWhatsappConfig: WhatsAppConfig = { apiToken: '', phoneNumberId: '' };
const defaultPlatformUsage: PlatformUsage = { useTelegram: true, useWhatsApp: false };
const defaultClickerConfig: ClickerConfig = { enabled: false, domains: '', filter: '' };
const defaultKeywords: string[] = ['reclame aqui', 'urgente', 'erro'];

function loadFromStorage<T>(key: string, fallback: T): T {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch {
    return fallback;
  }
}

// ─── Componente principal ─────────────────────────────────────────────────────

export default function App() {
  const [emailConfig,    setEmailConfig]    = useState<EmailConfig>   (() => loadFromStorage('emailConfig',    defaultEmailConfig));
  const [telegramConfig, setTelegramConfig] = useState<TelegramConfig>(() => loadFromStorage('telegramConfig', defaultTelegramConfig));
  const [whatsappConfig, setWhatsappConfig] = useState<WhatsAppConfig>(() => loadFromStorage('whatsappConfig', defaultWhatsappConfig));
  const [whatsappNumbers,setWhatsappNumbers]= useState<string[]>      (() => loadFromStorage('whatsappNumbers', []));
  const [platformUsage,  setPlatformUsage]  = useState<PlatformUsage> (() => loadFromStorage('platformUsage',  defaultPlatformUsage));
  const [clickerConfig,  setClickerConfig]  = useState<ClickerConfig> (() => ({ ...defaultClickerConfig, ...loadFromStorage('clickerConfig', defaultClickerConfig) }));
  const [keywords,       setKeywords]       = useState<string[]>      (() => loadFromStorage('keywords',       defaultKeywords));

  const [newKeyword,    setNewKeyword]    = useState('');
  const [newNumber,     setNewNumber]     = useState('');
  const [isMonitoring,  setIsMonitoring]  = useState(false);
  const [logs,          setLogs]          = useState<LogEntry[]>([]);

  type WaTestStatus = 'idle' | 'loading' | 'done';
  type WaTestResult = { number: string; success: boolean; error?: string; viaTemplate?: boolean };
  const [waTestStatus,  setWaTestStatus]  = useState<WaTestStatus>('idle');
  const [waTestResults, setWaTestResults] = useState<WaTestResult[]>([]);

  const logsBoxRef  = useRef<HTMLDivElement>(null);
  const apiTokenRef = useRef<string>('');

  // ── Carregar token na montagem ──────────────────────────────────────────────
  useEffect(() => {
    getApiToken().then(t => { apiTokenRef.current = t; });
  }, []);

  // ── Persistência no localStorage (batched em um único effect) ───────────────
  useEffect(() => {
    const timer = setTimeout(() => {
      localStorage.setItem('emailConfig',    JSON.stringify(emailConfig));
      localStorage.setItem('telegramConfig', JSON.stringify(telegramConfig));
      localStorage.setItem('whatsappConfig', JSON.stringify(whatsappConfig));
      localStorage.setItem('whatsappNumbers',JSON.stringify(whatsappNumbers));
      localStorage.setItem('platformUsage',  JSON.stringify(platformUsage));
      localStorage.setItem('clickerConfig',  JSON.stringify(clickerConfig));
      localStorage.setItem('keywords',       JSON.stringify(keywords));
    }, 400); // debounce: salva 400ms após a última mudança
    return () => clearTimeout(timer);
  }, [emailConfig, telegramConfig, whatsappConfig, whatsappNumbers, platformUsage, clickerConfig, keywords]);

  // ── Auto-scroll do terminal ──────────────────────────────────────────────────
  useEffect(() => {
    // Rola só a caixa de logs; scrollIntoView puxava a página inteira.
    const box = logsBoxRef.current;
    box?.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }, [logs]);

  const addLog = useCallback((message: string, type: LogEntry['type'] = 'info') => {
    setLogs(prev => [...prev.slice(-(LOG_MAX - 1)), {
      id: Math.random().toString(36).substring(2),
      timestamp: new Date().toISOString(),
      message,
      type
    }]);
  }, []);

  // ── EventSource para logs em tempo real ──────────────────────────────────────
  useEffect(() => {
    if (!isMonitoring) return;

    const es = new EventSource(`${API_URL}/logs?token=${encodeURIComponent(apiTokenRef.current)}`);

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        addLog(data.message, data.type);
      } catch (_) {}
    };

    es.onerror = () => {
      addLog('Conexão com o servidor perdida.', 'error');
      es.close();
      // Sincroniza estado: se SSE caiu, backend provavelmente caiu também
      setIsMonitoring(false);
    };

    return () => es.close();
  }, [isMonitoring, addLog]);

  // ── Heartbeat: verifica se o backend continua em modo de monitoramento ───────
  useEffect(() => {
    if (!isMonitoring) return;

    const interval = setInterval(async () => {
      try {
        const res = await fetch(`${API_URL}/health`);
        if (res.ok) {
          const data = await res.json();
          if (!data.monitoring) {
            addLog('Backend não está mais monitorando. Sincronizando estado...', 'warning');
            setIsMonitoring(false);
          }
        }
      } catch {
        addLog('Backend inacessível. Parando monitoramento local.', 'error');
        setIsMonitoring(false);
      }
    }, HEALTH_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [isMonitoring, addLog]);

  // ── Validação antes de iniciar ────────────────────────────────────────────────
  function validateBeforeStart(): string | null {
    if (!emailConfig.server.trim())   return 'Informe o servidor IMAP.';
    if (!emailConfig.port.trim())     return 'Informe a porta IMAP.';
    if (!emailConfig.username.trim()) return 'Informe o email/usuário.';
    if (!emailConfig.password.trim()) return 'Informe a senha de app.';
    if (platformUsage.useTelegram) {
      if (!telegramConfig.botToken.trim()) return 'Informe o Bot Token do Telegram.';
      if (!telegramConfig.chatId.trim())   return 'Informe o Chat ID do Telegram.';
    }
    if (platformUsage.useWhatsApp) {
      if (!whatsappConfig.apiToken.trim())     return 'Informe o Bearer Token do WhatsApp.';
      if (!whatsappConfig.phoneNumberId.trim()) return 'Informe o Phone Number ID do WhatsApp.';
    }
    if (clickerConfig.enabled && !clickerConfig.domains.includes('.')) {
      return 'Auto-clique ligado: informe pelo menos um site permitido.';
    }
    return null;
  }

  // ── Iniciar / Parar monitoramento ─────────────────────────────────────────────
  const handleToggleMonitoring = async () => {
    if (!isMonitoring) {
      const validationError = validateBeforeStart();
      if (validationError) {
        addLog(`Configuração inválida: ${validationError}`, 'error');
        return;
      }

      try {
        const res = await fetch(`${API_URL}/start`, {
          method: 'POST',
          headers: makeAuthHeaders(apiTokenRef.current),
          body: JSON.stringify({
            emailConfig,
            telegramConfig,
            keywords,
            whatsappConfig,
            whatsappNumbers,
            platformUsage,
            clickerConfig
          })
        });
        const data = await res.json();
        if (!res.ok || data.error) {
          addLog(data.error || 'Erro desconhecido ao iniciar.', 'error');
          return;
        }
        setIsMonitoring(true);
      } catch {
        addLog(`Não foi possível conectar ao backend (${API_URL}). O servidor está rodando?`, 'error');
      }
    } else {
      try {
        await fetch(`${API_URL}/stop`, {
          method: 'POST',
          headers: makeAuthHeaders(apiTokenRef.current)
        });
      } catch {
        addLog('Erro ao parar o backend.', 'error');
      }
      setIsMonitoring(false);
    }
  };

  // ── Palavras-chave ────────────────────────────────────────────────────────────
  const handleAddKeyword = (e: React.FormEvent) => {
    e.preventDefault();
    const kw = newKeyword.trim();
    if (kw && !keywords.includes(kw)) {
      setKeywords([...keywords, kw]);
      setNewKeyword('');
    }
  };

  const removeKeyword = (kw: string) => setKeywords(keywords.filter(k => k !== kw));

  // ── Números WhatsApp ──────────────────────────────────────────────────────────
  const handleAddNumber = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newNumber.replace(/\D/g, '');
    if (clean && !whatsappNumbers.includes(clean)) {
      setWhatsappNumbers([...whatsappNumbers, clean]);
      setNewNumber('');
    }
  };

  const removeNumber = (n: string) => setWhatsappNumbers(whatsappNumbers.filter(x => x !== n));

  // ── Testar WhatsApp ───────────────────────────────────────────────────────────
  const handleTestWhatsApp = async () => {
    if (!whatsappConfig.apiToken || !whatsappConfig.phoneNumberId) {
      addLog('Preencha o Bearer Token e o Phone Number ID antes de testar.', 'error');
      return;
    }
    if (whatsappNumbers.length === 0) {
      addLog('Adicione pelo menos um número destinatário antes de testar.', 'error');
      return;
    }

    setWaTestStatus('loading');
    setWaTestResults([]);

    try {
      const res = await fetch(`${API_URL}/test-whatsapp`, {
        method: 'POST',
        headers: makeAuthHeaders(apiTokenRef.current),
        body: JSON.stringify({ whatsappConfig, whatsappNumbers })
      });

      const data = await res.json();
      const results: WaTestResult[] = data.results ?? [];
      setWaTestResults(results);

      results.forEach(r => {
        if (r.success) {
          const via = r.viaTemplate ? ' (via template hello_world — fora da janela 24h)' : '';
          addLog(`WhatsApp entregue para ${r.number}${via}`, 'success');
        } else {
          addLog(`WhatsApp FALHOU para ${r.number}: ${r.error}`, 'error');
        }
      });
    } catch {
      addLog('Erro ao conectar ao backend para teste de WhatsApp.', 'error');
    } finally {
      setWaTestStatus('done');
    }
  };

  // ── Limpar dados ──────────────────────────────────────────────────────────────
  const handleClearData = () => {
    if (!window.confirm('Isso apagará todas as configurações salvas. Tem certeza?')) return;
    ['emailConfig','telegramConfig','whatsappConfig','whatsappNumbers','platformUsage','clickerConfig','keywords']
      .forEach(k => localStorage.removeItem(k));
    setEmailConfig(defaultEmailConfig);
    setTelegramConfig(defaultTelegramConfig);
    setWhatsappConfig(defaultWhatsappConfig);
    setWhatsappNumbers([]);
    setPlatformUsage(defaultPlatformUsage);
    setClickerConfig(defaultClickerConfig);
    setKeywords(defaultKeywords);
    addLog('Todos os dados salvos foram apagados.', 'warning');
  };

  // ─── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-[#0f172a] text-slate-200 font-sans p-4 md:p-8 selection:bg-blue-500/30">
      {/* Decoração de fundo */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-blue-600/10 blur-[120px] rounded-full" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-purple-600/10 blur-[120px] rounded-full" />
      </div>

      <div className="max-w-6xl mx-auto space-y-6 relative z-10">

        {/* Header */}
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-900/50 backdrop-blur-xl p-6 rounded-3xl shadow-2xl border border-slate-800/50">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-blue-600/20 rounded-2xl border border-blue-500/30">
              <Mail className="text-blue-400" size={28} />
            </div>
            <div>
              <h1 className="text-2xl font-bold bg-gradient-to-r from-white to-slate-400 bg-clip-text text-transparent">
                Email Reader 77 <span className="text-blue-500 ml-1 text-sm font-normal px-2 py-0.5 bg-blue-500/10 rounded-full border border-blue-500/20">PRO</span>
              </h1>
              <p className="text-slate-500 text-sm mt-0.5">
                Monitoramento inteligente de emails com alertas automáticos.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={handleClearData}
              disabled={isMonitoring}
              className="flex items-center gap-2 px-4 py-3 rounded-xl font-medium transition-all text-slate-300 bg-slate-800/50 hover:bg-slate-700/50 border border-slate-700/50 disabled:opacity-50"
              title="Apagar dados salvos"
            >
              <Trash2 size={18} />
              <span className="hidden sm:inline">Limpar</span>
            </button>
            <button
              onClick={handleToggleMonitoring}
              className={cn(
                'flex items-center gap-3 px-6 py-3 rounded-xl font-bold transition-all text-white shadow-lg hover:scale-[1.02] active:scale-[0.98] focus:ring-4 focus:outline-none',
                isMonitoring
                  ? 'bg-gradient-to-r from-red-600 to-rose-500 focus:ring-red-500/20'
                  : 'bg-gradient-to-r from-blue-600 to-indigo-500 focus:ring-blue-500/20'
              )}
            >
              {isMonitoring
                ? <><Square size={20} className="fill-current" /> Parar</>
                : <><Play  size={20} className="fill-current" /> Iniciar Monitoramento</>
              }
            </button>
          </div>
        </header>

        {/* Barra de status */}
        <div className="flex flex-wrap gap-3">
          <div className={cn(
            'flex-1 min-w-[300px] border p-4 rounded-2xl flex items-center gap-3 text-sm backdrop-blur-sm transition-colors',
            isMonitoring
              ? 'bg-emerald-500/5 border-emerald-500/20 text-emerald-400'
              : 'bg-slate-800/30 border-slate-700/30 text-slate-500'
          )}>
            <Activity className="shrink-0" size={18} />
            <p>
              <strong>Status:</strong>{' '}
              {isMonitoring ? 'Monitorando via IMAP (porta 3001)' : 'Parado — clique em "Iniciar Monitoramento"'}
            </p>
          </div>
          <div className="bg-blue-500/5 border border-blue-500/20 text-blue-400 p-4 rounded-2xl flex items-center gap-3 text-sm backdrop-blur-sm">
            <ExternalLink className="shrink-0" size={18} />
            <p>Auto-Clique: <strong>{clickerConfig.enabled ? 'Ativado' : 'Desativado'}</strong></p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          {/* Coluna esquerda: configurações */}
          <div className="lg:col-span-2 space-y-6">

            {/* Telegram */}
            <Card className="bg-slate-900/40 border-slate-800/50 backdrop-blur-md">
              <CardHeader
                icon={<Send size={20} className="text-blue-400" />}
                title="Configuração do Telegram"
                description="Configure o bot que enviará as notificações."
              />
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Bot Token</label>
                    <input
                      type="password"
                      className="w-full px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm"
                      placeholder="123456789:ABC..."
                      value={telegramConfig.botToken}
                      onChange={e => setTelegramConfig({...telegramConfig, botToken: e.target.value})}
                      disabled={isMonitoring}
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Chat ID</label>
                    <input
                      type="text"
                      className="w-full px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm"
                      placeholder="123456789"
                      value={telegramConfig.chatId}
                      onChange={e => setTelegramConfig({...telegramConfig, chatId: e.target.value})}
                      disabled={isMonitoring}
                    />
                  </div>
                </div>
                <div className="text-[11px] text-slate-500 bg-slate-950/30 p-4 rounded-xl border border-slate-800/50">
                  <strong>Dica:</strong> Fale com o{' '}
                  <a href="https://t.me/BotFather" target="_blank" rel="noreferrer" className="text-blue-400 hover:underline">@BotFather</a>{' '}
                  para criar um bot. Use o{' '}
                  <a href="https://t.me/userinfobot" target="_blank" rel="noreferrer" className="text-blue-400 hover:underline">@userinfobot</a>{' '}
                  para descobrir seu Chat ID.
                </div>
              </CardContent>
            </Card>

            {/* Email / IMAP */}
            <Card className="bg-slate-900/40 border-slate-800/50 backdrop-blur-md">
              <CardHeader
                icon={<Settings size={20} className="text-blue-400" />}
                title="Conexão IMAP (Email)"
                description="Credenciais para monitorar sua caixa de entrada."
              />
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Servidor IMAP</label>
                    <input
                      type="text"
                      className="w-full px-4 py-3 bg-slate-950/30 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm"
                      value={emailConfig.server}
                      onChange={e => setEmailConfig({...emailConfig, server: e.target.value})}
                      disabled={isMonitoring}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Porta</label>
                    <input
                      type="number"
                      min="1"
                      max="65535"
                      className="w-full px-4 py-3 bg-slate-950/30 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm"
                      value={emailConfig.port}
                      onChange={e => setEmailConfig({...emailConfig, port: e.target.value})}
                      disabled={isMonitoring}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Email</label>
                    <input
                      type="email"
                      className="w-full px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm"
                      placeholder="seu@email.com"
                      value={emailConfig.username}
                      onChange={e => setEmailConfig({...emailConfig, username: e.target.value})}
                      disabled={isMonitoring}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Senha de App</label>
                    <input
                      type="password"
                      className="w-full px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm"
                      placeholder="••••••••••••"
                      value={emailConfig.password}
                      onChange={e => setEmailConfig({...emailConfig, password: e.target.value})}
                      disabled={isMonitoring}
                      autoComplete="current-password"
                    />
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Plataformas */}
            <Card className="bg-slate-900/40 border-slate-800/50 backdrop-blur-md">
              <CardHeader
                icon={<Activity size={20} className="text-blue-400" />}
                title="Plataformas de Notificação"
                description="Escolha onde receber os alertas."
              />
              <CardContent>
                <div className="flex flex-col sm:flex-row gap-8 py-2">
                  {[
                    { key: 'useTelegram', label: 'Telegram', color: 'peer-checked:bg-blue-600' },
                    { key: 'useWhatsApp', label: 'WhatsApp Meta', color: 'peer-checked:bg-emerald-600' }
                  ].map(({ key, label, color }) => (
                    <label key={key} className="flex items-center gap-3 cursor-pointer group">
                      <div className="relative flex items-center">
                        <input
                          type="checkbox"
                          className="peer sr-only"
                          checked={platformUsage[key as keyof PlatformUsage]}
                          onChange={e => setPlatformUsage({...platformUsage, [key]: e.target.checked})}
                          disabled={isMonitoring}
                        />
                        <div className={`w-11 h-6 bg-slate-700 rounded-full ${color} transition-colors`} />
                        <div className="absolute left-1 top-1 w-4 h-4 bg-white rounded-full transition-transform peer-checked:translate-x-5" />
                      </div>
                      <span className="font-medium text-slate-300 group-hover:text-white transition-colors">{label}</span>
                    </label>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* WhatsApp */}
            {platformUsage.useWhatsApp && (
              <Card className="bg-slate-900/40 border-slate-800/50 backdrop-blur-md">
                <CardHeader
                  icon={<Activity size={20} className="text-emerald-400" />}
                  title="WhatsApp Business (Cloud API)"
                  description="Preencha os dados da API oficial da Meta para enviar alertas via WhatsApp."
                />
                <CardContent className="space-y-4">

                  {/* Credenciais */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Bearer Token</label>
                      <input
                        type="password"
                        className="w-full px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all text-sm"
                        placeholder="EAAI..."
                        value={whatsappConfig.apiToken}
                        onChange={e => setWhatsappConfig({...whatsappConfig, apiToken: e.target.value})}
                        disabled={isMonitoring}
                        autoComplete="off"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Phone Number ID</label>
                      <input
                        type="text"
                        className="w-full px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all text-sm"
                        placeholder="10293..."
                        value={whatsappConfig.phoneNumberId}
                        onChange={e => setWhatsappConfig({...whatsappConfig, phoneNumberId: e.target.value})}
                        disabled={isMonitoring}
                      />
                    </div>
                  </div>

                  {/* Dica de configuração */}
                  <div className="text-[11px] text-slate-500 bg-slate-950/30 p-3 rounded-xl border border-slate-800/50 space-y-1">
                    <p><strong>Como obter:</strong> acesse <span className="text-emerald-400">developers.facebook.com</span> → seu app → WhatsApp → API Setup.</p>
                    <p><strong>Bearer Token:</strong> copie o "Temporary access token" ou gere um permanente no System Users.</p>
                    <p><strong>Phone Number ID:</strong> é o ID numérico do número remetente, na mesma tela.</p>
                    <p className="text-amber-400/80"><strong>Atenção:</strong> mensagens de texto livre só chegam se o destinatário tiver interagido com seu número nas últimas 24h. Fora disso, o sistema usa o template padrão <code>hello_world</code> automaticamente.</p>
                  </div>

                  {/* Números destinatários */}
                  <div className="pt-2 border-t border-slate-800/50">
                    <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Números Destinatários</label>
                    <form onSubmit={handleAddNumber} className="flex gap-2 mb-3">
                      <input
                        type="text"
                        className="flex-1 px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all text-sm"
                        placeholder="5511999999999 (com DDI, sem espaços)"
                        value={newNumber}
                        onChange={e => setNewNumber(e.target.value)}
                        disabled={isMonitoring}
                      />
                      <button
                        type="submit"
                        disabled={!newNumber.trim() || isMonitoring}
                        className="px-4 py-3 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-2 transition-colors font-medium text-sm"
                      >
                        <Plus size={18} /> <span className="hidden sm:inline">Adicionar</span>
                      </button>
                    </form>

                    {/* Tags dos números + resultado do teste */}
                    <div className="flex flex-wrap gap-2 mb-4">
                      {whatsappNumbers.length === 0
                        ? <p className="text-slate-500 text-sm italic">Nenhum contato configurado.</p>
                        : whatsappNumbers.map(num => {
                            const res = waTestResults.find(r => r.number === num);
                            return (
                              <span
                                key={num}
                                className={cn(
                                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium border',
                                  res?.success
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : res && !res.success
                                    ? 'bg-red-500/10 text-red-300 border-red-500/20'
                                    : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
                                )}
                                title={res?.error || (res?.viaTemplate ? 'Enviado via template hello_world' : '')}
                              >
                                {res?.success
                                  ? <CheckCircle size={13} className="text-emerald-400" />
                                  : res && !res.success
                                  ? <XCircle size={13} className="text-red-400" />
                                  : null
                                }
                                {num}
                                <button
                                  onClick={() => removeNumber(num)}
                                  disabled={isMonitoring}
                                  className="hover:text-red-400 disabled:opacity-50 transition-colors ml-1"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </span>
                            );
                          })
                      }
                    </div>

                    {/* Botão Testar */}
                    <button
                      onClick={handleTestWhatsApp}
                      disabled={isMonitoring || waTestStatus === 'loading' || whatsappNumbers.length === 0 || !whatsappConfig.apiToken || !whatsappConfig.phoneNumberId}
                      className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600/80 hover:bg-emerald-600 disabled:opacity-40 text-white rounded-xl transition-colors font-semibold text-sm"
                    >
                      {waTestStatus === 'loading'
                        ? <><Loader size={16} className="animate-spin" /> Enviando teste...</>
                        : <><CheckCircle size={16} /> Testar envio agora</>
                      }
                    </button>

                    {/* Resultado do teste */}
                    {waTestStatus === 'done' && waTestResults.length > 0 && (
                      <div className="mt-3 space-y-2">
                        {waTestResults.map(r => (
                          <div
                            key={r.number}
                            className={cn(
                              'flex items-start gap-2 text-xs p-3 rounded-xl border',
                              r.success
                                ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
                                : 'bg-red-500/10 border-red-500/20 text-red-300'
                            )}
                          >
                            {r.success
                              ? <CheckCircle size={14} className="shrink-0 mt-0.5 text-emerald-400" />
                              : <XCircle    size={14} className="shrink-0 mt-0.5 text-red-400" />
                            }
                            <div>
                              <span className="font-semibold">{r.number}</span>
                              {r.success
                                ? <span className="ml-1">{r.viaTemplate ? '— Entregue via template hello_world (fora da janela 24h)' : '— Mensagem entregue!'}</span>
                                : <span className="ml-1">— {r.error}</span>
                              }
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Palavras-chave */}
            <Card className="bg-slate-900/40 border-slate-800/50 backdrop-blur-md">
              <CardHeader
                icon={<KeyRound size={20} className="text-blue-400" />}
                title="Palavras-chave Monitoradas"
                description="Notifica quando um email contiver alguma destas palavras no assunto ou corpo. Sem filtros = notifica todos."
              />
              <CardContent>
                <form onSubmit={handleAddKeyword} className="flex gap-2 mb-4">
                  <input
                    type="text"
                    className="flex-1 px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm"
                    placeholder="Adicionar nova palavra-chave..."
                    value={newKeyword}
                    onChange={e => setNewKeyword(e.target.value)}
                    disabled={isMonitoring}
                  />
                  <button
                    type="submit"
                    disabled={!newKeyword.trim() || isMonitoring}
                    className="px-4 py-3 bg-blue-600 text-white rounded-xl hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2 transition-colors font-medium text-sm"
                  >
                    <Plus size={18} /> <span className="hidden sm:inline">Adicionar</span>
                  </button>
                </form>
                <div className="flex flex-wrap gap-2">
                  {keywords.length === 0
                    ? <p className="text-slate-500 text-sm italic">Nenhuma palavra-chave — todos os emails geram notificação.</p>
                    : keywords.map(kw => (
                      <span key={kw} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-blue-500/10 text-blue-300 text-sm font-medium border border-blue-500/20">
                        {kw}
                        <button onClick={() => removeKeyword(kw)} disabled={isMonitoring} className="hover:text-red-400 disabled:opacity-50 transition-colors">
                          <Trash2 size={14} />
                        </button>
                      </span>
                    ))
                  }
                </div>
              </CardContent>
            </Card>

            {/* Auto-clicker */}
            <Card className="bg-slate-900/40 border-slate-800/50 backdrop-blur-md border-l-4 border-l-amber-500">
              <CardHeader
                icon={<MousePointer2 size={20} className="text-amber-400" />}
                title="Auto-Clicker de Links"
                description="Acessa automaticamente links encontrados em emails que bateram uma palavra-chave."
              />
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between p-4 bg-amber-500/5 rounded-2xl border border-amber-500/20">
                  <div className="space-y-0.5">
                    <label className="text-sm font-semibold text-slate-200">Ativar Auto-Clique</label>
                    <p className="text-xs text-slate-500">Apenas para emails que correspondem às palavras-chave acima.</p>
                  </div>
                  <button
                    onClick={() => setClickerConfig({...clickerConfig, enabled: !clickerConfig.enabled})}
                    disabled={isMonitoring}
                    className={cn(
                      'w-12 h-6 rounded-full p-1 transition-colors duration-200 focus:outline-none disabled:opacity-50',
                      clickerConfig.enabled ? 'bg-amber-500' : 'bg-slate-700'
                    )}
                  >
                    <div className={cn(
                      'w-4 h-4 bg-white rounded-full transition-transform duration-200',
                      clickerConfig.enabled ? 'translate-x-6' : 'translate-x-0'
                    )} />
                  </button>
                </div>

                {clickerConfig.enabled && (
                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-slate-400">Sites permitidos (obrigatório)</label>
                    <input
                      type="text"
                      className="w-full px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-amber-500 outline-none transition-all text-sm"
                      placeholder="Ex: minhaempresa.com.br, reclameaqui.com.br"
                      value={clickerConfig.domains}
                      onChange={e => setClickerConfig({...clickerConfig, domains: e.target.value})}
                      disabled={isMonitoring}
                    />
                    <label className="block text-sm font-medium text-slate-400 pt-2">Filtrar por texto no link (Opcional)</label>
                    <input
                      type="text"
                      className="w-full px-4 py-3 bg-slate-950/50 border border-slate-700/50 rounded-xl focus:ring-2 focus:ring-amber-500 outline-none transition-all text-sm"
                      placeholder="Ex: verify, confirm, activate"
                      value={clickerConfig.filter}
                      onChange={e => setClickerConfig({...clickerConfig, filter: e.target.value})}
                      disabled={isMonitoring}
                    />
                    <p className="text-[10px] text-slate-500 italic">
                      Só abre links dos sites permitidos. Links de qualquer outro site são ignorados.
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>

          </div>

          {/* Coluna direita: terminal de logs */}
          <div className="lg:col-span-1">
            <Card className="h-full flex flex-col max-h-[900px] bg-slate-900 border-slate-800/50 shadow-2xl overflow-hidden">
              <div className="p-4 border-b border-slate-800/50 bg-slate-900/50 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Activity size={18} className="text-blue-400" />
                  <h2 className="font-bold text-sm tracking-tight">TERMINAL DE LOGS</h2>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setLogs([])}
                    className="text-xs text-slate-600 hover:text-slate-400 transition-colors"
                    title="Limpar logs"
                  >
                    limpar
                  </button>
                  <div className="flex gap-1.5">
                    <div className="w-2.5 h-2.5 rounded-full bg-red-500/50" />
                    <div className="w-2.5 h-2.5 rounded-full bg-amber-500/50" />
                    <div className="w-2.5 h-2.5 rounded-full bg-emerald-500/50" />
                  </div>
                </div>
              </div>
              <CardContent className="flex-1 p-0 overflow-hidden flex flex-col bg-slate-950 text-slate-300 font-mono text-[12px] leading-relaxed">
                <div ref={logsBoxRef} className="flex-1 overflow-y-auto p-4 space-y-2.5">
                  {logs.length === 0 ? (
                    <div className="text-slate-700 italic h-full flex items-center justify-center text-center">
                      Aguardando fluxo de dados...
                    </div>
                  ) : (
                    logs.map(log => (
                      <div key={log.id} className="break-words border-l-2 pl-3 border-slate-800 hover:border-blue-500/50 transition-colors">
                        <span className="text-slate-600 mr-2 opacity-50">
                          {new Date(log.timestamp).toLocaleTimeString()}
                        </span>
                        <span className={cn(
                          log.type === 'error'   && 'text-rose-400',
                          log.type === 'success' && 'text-emerald-400',
                          log.type === 'warning' && 'text-amber-400',
                          log.type === 'info'    && 'text-blue-400'
                        )}>
                          {log.message}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

        </div>
      </div>
    </div>
  );
}
