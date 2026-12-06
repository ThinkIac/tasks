// lib/task-events.js
// Eventos de contrato do Tasks — fase 3: o envelope canônico vive no kernel
// (Lógos, pacote `logos`); este módulo só faz o mapeamento Task ↔ contrato
// e re-exporta os builders e validadores do kernel. Substitui lib/contract.js
// (fase 1), que duplicava o envelope aqui no pacote — o módulo duplicado foi
// apagado e o Tasks passou a consumir o contrato do kernel.
//
// Superfície preservada: os mesmos nomes exportados pela fase 1, para
// index.js e os testes não mudarem — só a origem mudou (kernel, não cópia).
// A validação do kernel é mais estrita: nome fora do catálogo selado, data
// incompleta e updated sem mudança no modelo compartilhado lançam TypeError;
// updated sem mudança não é emitido (especificação §3). Em `*.updated` o
// kernel espelha `changedFields` no topo do envelope, além de `data`.

import {
  buildCanonicalEvent,
  catalogEntryFor,
  EVENT_ENVELOPE_VERSION,
  diffChangedFields,
  eventAction,
  getEventCatalog,
  idempotencyKeyFor as kernelIdempotencyKeyFor,
  newCorrelationId,
  newEventId,
  normalizeActor,
  validateCanonicalEvent,
} from 'logos';

// Sem o envelope do kernel (pacote `logos` anterior ao PR #83), este módulo
// falha no carregamento com uma mensagem explícita — melhor que falhar com
// `undefined` no primeiro evento (mesmo guard do adaptador do Flows).
const MISSING = [
  ['getEventCatalog', getEventCatalog],
  ['buildCanonicalEvent', buildCanonicalEvent],
  ['validateCanonicalEvent', validateCanonicalEvent],
].filter(([, value]) => value === undefined).map(([name]) => name);
if (MISSING.length) {
  throw new Error(
    `[tasks] pacote logos sem o envelope canônico do kernel (falta: ${MISSING.join(', ')}). `
    + 'O Tasks (Fase 3) exige o Lógos com ThinkIac/ThinkIac#83 aplicado.',
  );
}

export const CONTRACT_VERSION = EVENT_ENVELOPE_VERSION;
export const CONTRACT_PACKAGE = 'tasks';

// Catálogo canônico do kernel (§3): os eventos dos pacotes instalados no
// perfil, com `{ name, package, entity, action, legacy, data, optionalData?,
// description }`. Tasks emite os 4 `tasks:task.*`; os demais estão aqui
// porque o contrato é um só — com os três pacotes instalados, são os 8
// eventos da especificação.
//
// O kernel monta o catálogo no boot a partir dos manifestos dos pacotes
// instalados (ThinkIac/ThinkIac#83, correção do catálogo dinâmico) e pode
// trocá-lo por ativação tardia (`setEventCatalog`) — por isso isto é uma
// VISÃO VIVA, não um instantâneo do import: cada leitura deriva de novo de
// `getEventCatalog().entries()`, na ordem de registro no boot (mesmo padrão
// do adaptador do Flows, `lib/kernel-events.js`). Um perfil sem Calendar
// não tem `calendar:event.*` aqui (nem no kernel).
function liveCatalogEntries() {
  return getEventCatalog().entries();
}

// Visão viva do catálogo (Proxy sobre um array vazio): cada leitura —
// `CONTRACT_CATALOG[i]`, `.length`, `.map(...)`, `for...of` — deriva de
// novo do kernel, então ativações tardias e trocas de perfil aparecem sem
// recarregar o módulo.
export const CONTRACT_CATALOG = new Proxy([], {
  get(_target, prop) {
    const entries = liveCatalogEntries();
    const value = entries[prop];
    return typeof value === 'function' ? value.bind(entries) : value;
  },
  has(_target, prop) { return prop in liveCatalogEntries(); },
  ownKeys() { return Reflect.ownKeys(liveCatalogEntries()); },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(liveCatalogEntries(), prop);
  },
});

export const CONTRACT_EVENTS = {
  TASK_CREATED: 'tasks:task.created',
  TASK_UPDATED: 'tasks:task.updated',
  TASK_COMPLETED: 'tasks:task.completed',
  TASK_DELETED: 'tasks:task.deleted',
};

export {
  buildCanonicalEvent,
  catalogEntryFor,
  eventAction,
  getEventCatalog,
  newCorrelationId,
  newEventId,
  normalizeActor,
  validateCanonicalEvent,
};

// `diffChangedFields` do kernel, com o nome que a fase 1 usava aqui.
export { diffChangedFields as diffContractFields };

// Formato da especificação §7: `tasks:<entityId>:<ação>:<versão>`.
// O kernel exige `package`; aqui ele é sempre 'tasks'.
export function idempotencyKeyFor({ entityId, action, version = CONTRACT_VERSION, fingerprint } = {}) {
  return kernelIdempotencyKeyFor({ package: CONTRACT_PACKAGE, entityId, action, version, fingerprint });
}

/* ───────── Modelo compartilhado Task (§4) ─────────
 * O modelo interno do pacote é Kanban (boardId/columnId); o modelo do
 * contrato deriva dele:
 * - status: coluna done -> 'done'; coluna cancelled -> 'archived' (o contrato
 *   não tem 'cancelled': terminal que não é conclusão vira arquivo);
 *   coluna aberta chamada Fazendo/doing -> 'doing'; demais abertas -> 'todo'.
 * - dueAt: o dueDate da tarefa, sempre ISO 8601 com fuso.
 * - priority: 'medium' -> 'normal', 'urgent' -> 'high' (o contrato só tem
 *   low|normal|high).
 */
const DOING_COLUMN_NAMES = new Set([
  'fazendo', 'doing', 'in progress', 'in-progress', 'em andamento', 'wip',
]);

export function taskContractStatus(task, column) {
  const kind = column?.kind;
  if (kind === 'done') return 'done';
  if (kind === 'cancelled') return 'archived';
  const name = (column?.name ?? '').trim().toLowerCase();
  if (DOING_COLUMN_NAMES.has(name)) return 'doing';
  return 'todo';
}

export function taskContractPriority(priority) {
  switch (String(priority ?? '').trim().toLowerCase()) {
    case 'low': return 'low';
    case 'high': return 'high';
    case 'urgent': return 'high';
    case 'medium':
    case 'normal':
    default: return 'normal';
  }
}

export function taskContractData(task, column) {
  if (!task) throw new Error('task é obrigatória');
  return {
    taskId: task.id,
    title: task.title,
    status: taskContractStatus(task, column),
    dueAt: task.dueDate ?? null,
    assigneeId: task.assigneeId ?? null,
    projectId: task.projectId ?? null,
    priority: taskContractPriority(task.priority),
    calendarEventId: task.calendarEventId ?? null,
    originFlowId: task.originFlowId ?? null,
  };
}

function pickFields(snapshot, fields) {
  const out = {};
  for (const field of fields) out[field] = snapshot?.[field] ?? null;
  return out;
}

/* ───────── Envelope (§3) ─────────
 * O envelope é montado pelo kernel (`buildCanonicalEvent`); aqui só entram
 * os campos do Tasks. `buildContractEvent` é o alias fino que a fase 1
 * expunha — delega tudo ao kernel, validação estrita incluída.
 */
export function buildContractEvent(input = {}) {
  return buildCanonicalEvent(input);
}

export function buildTaskCreatedEvent(task, column, context = {}) {
  return buildCanonicalEvent({
    ...context,
    name: CONTRACT_EVENTS.TASK_CREATED,
    entityId: task.id,
    data: taskContractData(task, column),
    originFlowId: task.originFlowId ?? context.originFlowId ?? null,
  });
}

export function buildTaskUpdatedEvent(task, column, { before = {}, after = {}, changedFields = [], ...context } = {}) {
  const originFlowId = task.originFlowId ?? context.originFlowId ?? null;
  if (changedFields.length > 0) {
    // Campos explícitos (o chamador já calculou o diff): preserva a
    // semântica da fase 1 — previous/current restritos aos campos listados.
    return buildCanonicalEvent({
      ...context,
      name: CONTRACT_EVENTS.TASK_UPDATED,
      entityId: task.id,
      data: {
        taskId: task.id,
        changedFields,
        previous: pickFields(before, changedFields),
        current: pickFields(after, changedFields),
      },
      originFlowId,
    });
  }
  // Sem campos explícitos, o kernel deriva changedFields de before/after —
  // e lança quando não há mudança no modelo compartilhado (§3: updated sem
  // mudança não é emitido).
  return buildCanonicalEvent({
    ...context,
    name: CONTRACT_EVENTS.TASK_UPDATED,
    entityId: task.id,
    data: { taskId: task.id },
    before,
    after,
    originFlowId,
  });
}

export function buildTaskCompletedEvent(task, column, { completedBy, completedAt, ...context } = {}) {
  const actor = normalizeActor(context.actor, task.originFlowId ?? context.originFlowId);
  return buildCanonicalEvent({
    ...context,
    actor,
    name: CONTRACT_EVENTS.TASK_COMPLETED,
    entityId: task.id,
    data: {
      taskId: task.id,
      title: task.title,
      completedAt: completedAt ?? new Date().toISOString(),
      completedBy: completedBy ?? actor.id ?? null,
    },
    originFlowId: task.originFlowId ?? context.originFlowId ?? null,
  });
}

export function buildTaskDeletedEvent(task, context = {}) {
  return buildCanonicalEvent({
    ...context,
    name: CONTRACT_EVENTS.TASK_DELETED,
    entityId: task.id,
    data: { taskId: task.id, title: task.title },
    originFlowId: task.originFlowId ?? context.originFlowId ?? null,
  });
}
