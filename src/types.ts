export interface EmailConfig {
  server: string;
  port: string;
  username: string;
  password: string;
}

export interface TelegramConfig {
  botToken: string;
  chatId: string;
}

export interface WhatsAppConfig {
  apiToken: string;
  phoneNumberId: string;
}

export interface PlatformUsage {
  useTelegram: boolean;
  useWhatsApp: boolean;
}

export interface ClickerConfig {
  enabled: boolean;
  domains: string;
  filter: string;
}

export interface LogEntry {
  id: string;
  timestamp: string; // ISO 8601
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
}
