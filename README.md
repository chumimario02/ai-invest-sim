# AI Invest Sim

Simulador de inversiones **de mentira** con precios **reales** y un agente IA que decide por dónde invertir.

## Qué hace
- Precios y velas reales de **Finnhub** (REST para histórico + websocket para tiempo real). Sin Yahoo.
- Parte de **$10.000 ficticios**.
- Una IA (Claude Haiku 5.5 en modo `low`) decide cada turno: COMPRAR, VENDER o MANTENER, con fracción y motivo.
- Muestra cartera, gráfico de evolución, velas迷你 de cada acción y registro de decisiones.
- Modo **Auto**: cada IA decide cuando quiera, con un ritmo propio aleatorio de 3–9 s (sin intervalo fijo).

## Arrancar
```sh
cd ai-invest-sim
node server.js
```
Abrir: http://127.0.0.1:8790

## Notas
- No invierte dinero real: es una simulación con datos reales de mercado.
- La IA usa la API local de OpenCode (la misma que el juego `ia mcpark`).
- Los logos son placeholders con iniciales; se pueden cambiar por SVGs reales en `public/`.
