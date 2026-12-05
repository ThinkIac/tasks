// lib/contract.js
// Contrato comum de eventos ThinkIac — Tasks + Calendar + Flows.
// Especificação v1.0 (§3 e §4), fase 1: envelope único, catálogo de eventos e
// tipos compartilhados. Este módulo é puro (sem dependências do runtime) para
// poder ser testado com `node --test` — e para que a cópia canônica seja
// idêntica nos três pacotes: calendar e flows carregam o mesmo arquivo, com
// `package` trocado e o catálogo próprio de cada um.
//
// Por que o contrato vive aqui, e não num 4º pacote: o contrato é um único
// módulo puro e sem dependências, e os três pacotes ainda não têm um
// mecanismo estabelecido de dependência entre si (cada repo só depende de
// `logos`). Extrair agora criaria acoplamento de distribuição para economizar
// ~200 linhas duplicadas. Se um segundo consumidor além destes três pacotes
// aparecer (ex.: o futuro pacote memory, ou o sync externo), a extração para
// um pacote generalizado de contratos (`@thinkiac/contracts`: envelope,
// catálogo e tipos Task/CalendarEvent/Person) passa a valer a pena — e este
// arquivo é o ponto de partida, já com o formato final.

export const CONTRACT_VERSION = 1;
export const CONTRACT_PACKAGE = 'tasks';

// Catálogo comum (§3): os 8 eventos dos três pacotes. Tasks emite os 4
// `tasks:task.*`; os demais estão aqui para documentar o contrato inteiro.
export const CONTRACT_CATALOG = [
  { name: 'tasks:task.created', data: ['taskId', 'title', 'status', 'dueAt', 'assigneeId', 'projectId'] },
  { name: 'tasks:task.updated', data: ['taskId', 'changedFields', 'previous', 'current'] },
  { name: 'tasks:task.completed', data: ['taskId', 'title', 'completedAt', 'completedBy'] },
  { name: 'tasks:task.deleted', data: ['taskId', 'title'] },
  { name: 'calendar:event.created', data: ['eventId', 'title', 'startsAt', 'endsAt', 'attendeeIds', 'sourceTaskId?'] },
  { name: 'calendar:event.updated', data: ['eventId', 'changedFields', 'previous', 'current'] },
  { name: 'calendar:event.deleted', data: ['eventId', 'title'] },
  { name: 'flows:execution.failed', data: ['flowId', 'executionId', 'error', 'correlationId'] },
];

export const CONTRACT_EVENTS = {
  TASK_CREATED: 'tasks:task.created',
  TASK_UPDATED: 'tasks:task.updated',
  TASK_COMPLETED: 'tasks:task.completed',
  TASK_DELETED: 'tasks:task.deleted',
};

function randomSuffix() {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;
}

export function newEventId() {
  return `evt_${randomSuffix()}`;
}

export function newCorrelationId() {
  return `corr_${randomSuffix()}`;
}

// 'tasks:task.completed' -> 'completed' (último segmento do nome).
export function eventAction(name) {
  return String(name ?? '').split('.').pop();
}

// Formato da especificação §7: `tasks:<entityId>:<ação>:<versão>`.
export function idempotencyKeyFor({ entityId, action, version = CONTRACT_VERSION } = {}) {
  return `tasks:${entityId}:${action}:${version}`;
}

export function normalizeActor(actor, originFlowId) {
  if (actor && typeof actor === 'object') {
    return { type: actor.type ?? 'user', id: actor.id ?? null };
  }
  if (typeof actor === 'string' && actor) return { type: 'user', id: actor };
  if (originFlowId) return { type: 'flow', id: originFlowId };
  return { type: 'user', id: 'user' };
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

// Campos do modelo compartilhado que mudaram (ordem estável, para o teste).
export function diffContractFields(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter(key => (before ?? {})[key] !== (after ?? {})[key]).sort();
}

function pickFields(snapshot, fields) {
  const out = {};
  for (const field of fields) out[field] = snapshot?.[field] ?? null;
  return out;
}

/* ───────── Envelope (§3) ─────────
 * Todo evento dos três pacotes usa este envelope. `version` só sobe em
 * mudança incompatível; consumidores ignoram campos desconhecidos; horários
 * sempre em ISO 8601 com fuso.
 */
export function buildContractEvent({
  name, entityId, data, actor, correlationId, idempotencyKey, occurredAt, originFlowId,
} = {}) {
  if (!name) throw new Error('name do evento é obrigatório');
  if (!entityId) throw new Error('entityId é obrigatório');
  const action = eventAction(name);
  return {
    id: newEventId(),
    name,
    version: CONTRACT_VERSION,
    occurredAt: occurredAt ?? new Date().toISOString(),
    source: { package: CONTRACT_PACKAGE, entityId },
    actor: normalizeActor(actor, originFlowId),
    correlationId: correlationId ?? newCorrelationId(),
    idempotencyKey: idempotencyKey ?? idempotencyKeyFor({ entityId, action }),
    data,
  };
}

export function buildTaskCreatedEvent(task, column, context = {}) {
  return buildContractEvent({
    ...context,
    name: CONTRACT_EVENTS.TASK_CREATED,
    entityId: task.id,
    data: taskContractData(task, column),
    originFlowId: task.originFlowId ?? context.originFlowId ?? null,
  });
}

export function buildTaskUpdatedEvent(task, column, { before = {}, after = {}, changedFields = [], ...context } = {}) {
  const fields = changedFields.length ? changedFields : diffContractFields(before, after);
  return buildContractEvent({
    ...context,
    name: CONTRACT_EVENTS.TASK_UPDATED,
    entityId: task.id,
    data: {
      taskId: task.id,
      changedFields: fields,
      previous: pickFields(before, fields),
      current: pickFields(after, fields),
    },
    originFlowId: task.originFlowId ?? context.originFlowId ?? null,
  });
}

export function buildTaskCompletedEvent(task, column, { completedBy, completedAt, ...context } = {}) {
  const actor = normalizeActor(context.actor, task.originFlowId ?? context.originFlowId);
  return buildContractEvent({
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
  return buildContractEvent({
    ...context,
    name: CONTRACT_EVENTS.TASK_DELETED,
    entityId: task.id,
    data: { taskId: task.id, title: task.title },
    originFlowId: task.originFlowId ?? context.originFlowId ?? null,
  });
}
