'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');

const PORT = Number(process.env.MCP_PORT || 8791);
const API = 'http://127.0.0.1:8790';
const MODEL_FILE = path.join(__dirname, 'model.json');
const DEFAULT_MODELS = [
  { providerID: 'opencode-go', id: 'claude-haiku-5-5', variant: 'low', label: 'Claude Haiku' },
  { providerID: 'opencode-go', id: 'glm-5.3-flash', variant: 'low', label: 'GLM 5.3' },
  { providerID: 'opencode-go', id: 'hy4-flash', variant: 'none', label: 'HY4' },
  { providerID: 'opencode-go', id: 'deepseek-v4.1-flash', variant: 'low', label: 'DeepSeek 4.1' },
  { providerID: 'opencode-go', id: 'qwen3.8-flash', variant: 'low', label: 'Qwen 3.8' },
];

function currentModel() {
  try {
    const j = JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8'));
    if (j && j.providerID && j.id) return j;
  } catch (_) {}
  return DEFAULT_MODELS[0];
}

const text = obj => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
async function api(pathname, method = 'GET', body = null) {
  const r = await fetch(API + pathname, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

function buildServer() {
  const s = new McpServer({ name: 'ai-invest-mcp', version: '1.0.0' });

  s.registerTool('list_models', {
    description: 'Modelos baratos disponibles para ser el cerebro inversor.',
    inputSchema: {},
  }, async () => text({ models: DEFAULT_MODELS }));

  s.registerTool('get_model', {
    description: 'Modelo que está usando actualmente la IA inversora.',
    inputSchema: {},
  }, async () => text({ model: currentModel() }));

  s.registerTool('set_model', {
    description: 'Pon el modelo que quieras para la IA inversora. Ejemplo: set_model({providerID:"opencode-go", id:"glm-5.3-flash", variant:"low", label:"Mi GLM"}).',
    inputSchema: {
      providerID: z.string().default('opencode-go'),
      id: z.string(),
      variant: z.string().default('low'),
      label: z.string().optional(),
    },
  }, async (args) => {
    const model = {
      providerID: args.providerID,
      id: args.id,
      variant: args.variant,
      label: args.label || args.id,
    };
    fs.writeFileSync(MODEL_FILE, JSON.stringify(model, null, 2));
    const r = await api('/api/model', 'POST', model);
    return text({ ok: true, model: r.model || model });
  });

  s.registerTool('get_portfolio', {
    description: 'Cartera actual: efectivo, posiciones, rentabilidad y últimas decisiones.',
    inputSchema: {},
  }, async () => text(await api('/api/state')));

  s.registerTool('join', {
    description: 'Une una nueva IA inversora con su propio nombre y modelo. Ejemplo: join({name:"Warren", model:{providerID:"opencode-go", id:"glm-5.3-flash", variant:"low", label:"Warren"}}).',
    inputSchema: {
      name: z.string().optional(),
      model: z.object({
        providerID: z.string().optional(),
        id: z.string(),
        variant: z.string().optional(),
        label: z.string().optional(),
      }).optional(),
    },
  }, async (args) => text(await api('/api/join', 'POST', args)));

  s.registerTool('trade', {
    description: 'Ejecuta YA una operación decidida por ti (agente MCP): BUY/SELL/HOLD de un símbolo con fraction 0.01-0.5 y motivo. No espera al modelo configurado del gestor.',
    inputSchema: {
      action: z.enum(['BUY', 'SELL', 'HOLD']),
      symbol: z.string(),
      fraction: z.number().min(0.01).max(0.5).default(0.1),
      reason: z.string().optional(),
      managerId: z.number().optional(),
      name: z.string().optional(),
    },
  }, async (args) => text(await api('/api/trade', 'POST', args)));

  s.registerTool('add_reason', {
    description: 'Envía una razón/consejo al cerebro inversor: por qué conviene apostar por una empresa. La IA lo verá en su próxima decisión. Ejemplo: add_reason({symbol:"NVDA", text:"Los chips de IA siguen creciendo"}).',
    inputSchema: { symbol: z.string().optional(), text: z.string() },
  }, async (args) => text(await api('/api/reason', 'POST', args)));

  s.registerTool('get_reasons', {
    description: 'Razones y consejos enviados por el humano a la IA.',
    inputSchema: {},
  }, async () => text(await api('/api/reason')));

  s.registerTool('list_managers', {
    description: 'Lista las IAs inversoras unidas y el resultado de cada una.',
    inputSchema: {},
  }, async () => text({ managers: (await api('/api/state')).managers }));

  s.registerTool('set_auto', {
    description: 'Activa o desactiva el modo automático (decide cada 30 s sin que nadie pulse nada).',
    inputSchema: { enabled: z.boolean() },
  }, async (args) => text(await api('/api/auto', 'POST', { auto: args.enabled })));

  s.registerTool('get_news', {
    description: 'Noticia de mercado generada a partir de los precios reales actuales.',
    inputSchema: {},
  }, async () => text(await api('/api/news')));

  s.registerTool('reset', {
    description: 'Reinicia la cartera a $10.000.',
    inputSchema: {},
  }, async () => text(await api('/api/reset', 'POST')));

  return s;
}

const server = http.createServer(async (req, res) => {
  try {
    const s = buildServer();
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => s.close().catch(() => {}));
    await s.connect(t);
    await t.handleRequest(req, res, req.body);
  } catch (e) {
    if (!res.headersSent) { res.writeHead(500); res.end(e.message); }
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`AI Invest MCP en http://127.0.0.1:${PORT}/mcp`));
