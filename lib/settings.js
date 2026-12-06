// lib/settings.js
// Settings do pacote Tasks — especificação §7.
//
// Por enquanto só `emitEvents`: liga/desliga a emissão dos eventos de
// contrato (tasks:task.*). Ligado por padrão.
//
// Escopo deliberado: a setting desliga SÓ os eventos de contrato. Os eventos
// legados (tasks:created, tasks:updated, ...) e o stream ao vivo (SSE) não
// passam por aqui — eles são o contrato antigo do pacote e continuam sempre
// ativos, para não quebrar quem já consome.
//
// Fontes, em ordem de precedência: override em memória (setTasksSettings —
// é por onde uma futura tela de settings do runtime pode plugar), variável de
// ambiente TASKS_EMIT_EVENTS, padrão.

const DEFAULT_SETTINGS = Object.freeze({ emitEvents: true });

let overrides = {};

function envEmitEvents() {
  if (typeof process === 'undefined' || !process.env) return undefined;
  const raw = process.env.TASKS_EMIT_EVENTS;
  if (raw === undefined) return undefined;
  return !['0', 'false', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

export function getTasksSettings() {
  const env = envEmitEvents();
  return {
    emitEvents: overrides.emitEvents ?? env ?? DEFAULT_SETTINGS.emitEvents,
  };
}

export function setTasksSettings(patch = {}) {
  overrides = { ...overrides, ...patch };
  return getTasksSettings();
}

export function resetTasksSettings() {
  overrides = {};
  return getTasksSettings();
}
