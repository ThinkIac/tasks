import test from 'node:test';
import assert from 'node:assert/strict';

// Fase 3: o contrato vive no kernel (Lógos, pacote `logos`); o Tasks só o
// consome via lib/task-events.js. Estes testes rodam contra o contrato do
// kernel — catálogo do perfil montado no boot, envelope canônico e validação
// estrita — e não contra uma cópia local do envelope.
import {
  CONTRACT_VERSION,
  CONTRACT_EVENTS,
  CONTRACT_CATALOG,
  buildContractEvent,
  buildTaskCreatedEvent,
  buildTaskUpdatedEvent,
  buildTaskCompletedEvent,
  buildTaskDeletedEvent,
  diffContractFields,
  taskContractData,
  taskContractStatus,
  taskContractPriority,
  idempotencyKeyFor,
  normalizeActor,
  validateCanonicalEvent,
} from '../lib/task-events.js';
import { getTasksSettings, setTasksSettings, resetTasksSettings } from '../lib/settings.js';

const task = {
  id: 'task_123',
  title: 'Revisar plano de deploy',
  description: 'Revisar o plano antes da release',
  boardId: 'board-1',
  columnId: 'col-todo',
  priority: 'medium',
  dueDate: '2026-12-05T14:30:00-03:00',
  assigneeId: 'person_1',
  projectId: 'proj_1',
  calendarEventId: null,
  originFlowId: null,
};
const colTodo = { id: 'col-todo', name: 'Backlog', kind: 'open' };
const colDoing = { id: 'col-doing', name: 'Fazendo', kind: 'open' };
const colDone = { id: 'col-done', name: 'Feito', kind: 'done' };
const colCancelled = { id: 'col-cancelled', name: 'Cancelado', kind: 'cancelled' };

test('o catálogo canônico do kernel tem os 8 eventos da especificação §3', () => {
  assert.equal(CONTRACT_CATALOG.length, 8);
  // O catálogo dinâmico ordena pela ordem de registro no boot (ThinkIac/ThinkIac#83):
  // a ordem NÃO é parte do contrato — compara por nome, sem depender da posição.
  const byName = (entries) => [...entries].sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(
    byName(CONTRACT_CATALOG).map(entry => entry.name),
    [
      'calendar:event.created', 'calendar:event.deleted', 'calendar:event.updated',
      'flows:execution.failed',
      'tasks:task.completed', 'tasks:task.created', 'tasks:task.deleted', 'tasks:task.updated',
    ],
  );
  assert.deepEqual(
    [...Object.values(CONTRACT_EVENTS)].sort(),
    byName(CONTRACT_CATALOG).filter(entry => entry.package === 'tasks').map(entry => entry.name),
  );
  // Entradas do kernel: pacote, entidade, ação e nome legado.
  assert.deepEqual(
    byName(CONTRACT_CATALOG).map(entry => [entry.package, entry.entity, entry.action]),
    [
      ['calendar', 'event', 'created'], ['calendar', 'event', 'deleted'], ['calendar', 'event', 'updated'],
      ['flows', 'execution', 'failed'],
      ['tasks', 'task', 'completed'], ['tasks', 'task', 'created'],
      ['tasks', 'task', 'deleted'], ['tasks', 'task', 'updated'],
    ],
  );
  const created = CONTRACT_CATALOG.find(entry => entry.name === 'tasks:task.created');
  assert.equal(created.legacy, 'tasks:created');
  const failed = CONTRACT_CATALOG.find(entry => entry.name === 'flows:execution.failed');
  assert.equal(failed.legacy, null);
});

test('o envelope tem todos os campos do contrato, versão 1 e chave de idempotência', () => {
  const event = buildContractEvent({
    name: 'tasks:task.created',
    entityId: 'task_123',
    data: {
      taskId: 'task_123',
      title: 'Revisar plano de deploy',
      status: 'todo',
      dueAt: '2026-12-05T14:30:00-03:00',
      assigneeId: 'person_1',
      projectId: 'proj_1',
    },
  });
  assert.match(event.id, /^evt_/);
  assert.equal(event.name, 'tasks:task.created');
  assert.equal(event.version, CONTRACT_VERSION);
  assert.equal(event.version, 1);
  assert.match(event.occurredAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.deepEqual(event.source, { package: 'tasks', entityId: 'task_123' });
  assert.deepEqual(event.actor, { type: 'user', id: 'user' });
  assert.match(event.correlationId, /^corr_/);
  assert.equal(event.idempotencyKey, 'tasks:task_123:created:1');
  assert.equal(idempotencyKeyFor({ entityId: 'task_123', action: 'completed' }), 'tasks:task_123:completed:1');
  // O envelope montado pelo kernel passa na validação do próprio kernel.
  assert.deepEqual(validateCanonicalEvent(event), { ok: true, errors: [] });
});

test('correlationId e actor fornecidos são preservados no envelope', () => {
  const event = buildContractEvent({
    name: 'tasks:task.created',
    entityId: 'task_123',
    data: {
      taskId: 'task_123', title: 'Revisar plano de deploy', status: 'todo',
      dueAt: '2026-12-05T14:30:00-03:00', assigneeId: 'person_1', projectId: 'proj_1',
    },
    correlationId: 'corr_abc',
    actor: { type: 'flow', id: 'flow_9' },
  });
  assert.equal(event.correlationId, 'corr_abc');
  assert.deepEqual(event.actor, { type: 'flow', id: 'flow_9' });
});

test('originFlowId vira actor flow quando nenhum actor é informado', () => {
  assert.deepEqual(normalizeActor(undefined, 'flow_9'), { type: 'flow', id: 'flow_9' });
  assert.deepEqual(normalizeActor(undefined, undefined), { type: 'user', id: 'user' });
  assert.deepEqual(normalizeActor('person_1'), { type: 'user', id: 'person_1' });
});

test('o kernel normaliza tipo de actor desconhecido para user', () => {
  assert.deepEqual(normalizeActor({ type: 'robot', id: 'r1' }), { type: 'user', id: 'r1' });
  assert.deepEqual(normalizeActor({ type: 'agent', id: 'a1' }), { type: 'agent', id: 'a1' });
});

test('o kernel rejeita nome fora do catálogo selado e data incompleta', () => {
  assert.throws(
    () => buildContractEvent({ name: 'tasks:task.arquivada', entityId: 'task_123', data: {} }),
    /evento canônico desconhecido/,
  );
  assert.throws(
    () => buildContractEvent({ name: 'tasks:task.created', entityId: 'task_123', data: { taskId: 'task_123' } }),
    /data\.title é obrigatório/,
  );
});

test('tasks:task.created leva o payload mínimo do catálogo', () => {
  const event = buildTaskCreatedEvent(task, colTodo);
  assert.equal(event.name, 'tasks:task.created');
  for (const field of ['taskId', 'title', 'status', 'dueAt', 'assigneeId', 'projectId']) {
    assert.ok(field in event.data, `falta ${field}`);
  }
  assert.equal(event.data.taskId, 'task_123');
  assert.equal(event.data.title, 'Revisar plano de deploy');
  assert.equal(event.data.status, 'todo');
  assert.equal(event.data.dueAt, '2026-12-05T14:30:00-03:00');
  assert.equal(event.data.assigneeId, 'person_1');
  assert.equal(event.data.projectId, 'proj_1');
  assert.equal(event.data.priority, 'normal');
  assert.deepEqual(validateCanonicalEvent(event), { ok: true, errors: [] });
});

test('status do contrato deriva do tipo e do nome da coluna', () => {
  assert.equal(taskContractStatus(task, colTodo), 'todo');
  assert.equal(taskContractStatus(task, colDoing), 'doing');
  assert.equal(taskContractStatus(task, colDone), 'done');
  // O contrato não tem 'cancelled': terminal que não é conclusão vira arquivo.
  assert.equal(taskContractStatus(task, colCancelled), 'archived');
  assert.equal(taskContractStatus(task, null), 'todo');
});

test('prioridade do contrato só tem low|normal|high', () => {
  assert.equal(taskContractPriority('low'), 'low');
  assert.equal(taskContractPriority('medium'), 'normal');
  assert.equal(taskContractPriority('high'), 'high');
  assert.equal(taskContractPriority('urgent'), 'high');
  assert.equal(taskContractPriority(undefined), 'normal');
});

test('tasks:task.updated exige changedFields e leva previous/current só do que mudou', () => {
  const before = taskContractData(task, colTodo);
  const after = taskContractData({ ...task, title: 'Novo título', dueDate: '2026-12-06T10:00:00-03:00' }, colTodo);
  const changedFields = diffContractFields(before, after);
  assert.deepEqual(changedFields, ['dueAt', 'title']);

  const event = buildTaskUpdatedEvent({ ...task, title: 'Novo título' }, colTodo, { before, after, changedFields });
  assert.equal(event.name, 'tasks:task.updated');
  assert.deepEqual(event.data.taskId, 'task_123');
  assert.deepEqual(event.data.changedFields, ['dueAt', 'title']);
  assert.deepEqual(event.data.previous, { dueAt: '2026-12-05T14:30:00-03:00', title: 'Revisar plano de deploy' });
  assert.deepEqual(event.data.current, { dueAt: '2026-12-06T10:00:00-03:00', title: 'Novo título' });
  // O kernel espelha changedFields no topo do envelope (especificação §3).
  assert.deepEqual(event.changedFields, ['dueAt', 'title']);
  assert.deepEqual(validateCanonicalEvent(event), { ok: true, errors: [] });
});

test('updated deriva changedFields de before/after quando não informado', () => {
  const before = taskContractData(task, colTodo);
  const after = taskContractData({ ...task, title: 'Novo título' }, colTodo);
  const event = buildTaskUpdatedEvent({ ...task, title: 'Novo título' }, colTodo, { before, after });
  assert.deepEqual(event.data.changedFields, ['title']);
  assert.deepEqual(event.data.previous, { title: 'Revisar plano de deploy' });
  assert.deepEqual(event.data.current, { title: 'Novo título' });
  assert.deepEqual(event.changedFields, ['title']);
  assert.deepEqual(validateCanonicalEvent(event), { ok: true, errors: [] });
});

test('mudança fora do modelo compartilhado não gera campo de contrato', () => {
  const before = taskContractData(task, colTodo);
  const after = taskContractData(task, colTodo);
  assert.deepEqual(diffContractFields(before, after), []);
});

test('updated sem mudança no modelo compartilhado não é emitido (o kernel lança)', () => {
  const before = taskContractData(task, colTodo);
  const after = taskContractData(task, colTodo);
  assert.throws(
    () => buildTaskUpdatedEvent(task, colTodo, { before, after }),
    /sem mudança no modelo compartilhado/,
  );
});

test('mover para coluna done muda o status do contrato para done', () => {
  const before = taskContractData(task, colTodo);
  const after = taskContractData(task, colDone);
  assert.deepEqual(diffContractFields(before, after), ['status']);
});

test('tasks:task.completed leva taskId, title, completedAt e completedBy', () => {
  const event = buildTaskCompletedEvent(task, colDone, { actor: { type: 'user', id: 'person_1' } });
  assert.equal(event.name, 'tasks:task.completed');
  assert.equal(event.data.taskId, 'task_123');
  assert.equal(event.data.title, 'Revisar plano de deploy');
  assert.match(event.data.completedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.equal(event.data.completedBy, 'person_1');
  assert.equal(event.idempotencyKey, 'tasks:task_123:completed:1');
  assert.deepEqual(validateCanonicalEvent(event), { ok: true, errors: [] });
});

test('tasks:task.deleted leva taskId e title', () => {
  const event = buildTaskDeletedEvent(task);
  assert.equal(event.name, 'tasks:task.deleted');
  assert.deepEqual(event.data, { taskId: 'task_123', title: 'Revisar plano de deploy' });
  assert.equal(event.idempotencyKey, 'tasks:task_123:deleted:1');
  assert.deepEqual(validateCanonicalEvent(event), { ok: true, errors: [] });
});

test('emitEvents é ligado por padrão e pode ser desligado por env ou override', () => {
  delete process.env.TASKS_EMIT_EVENTS;
  resetTasksSettings();
  assert.equal(getTasksSettings().emitEvents, true);

  process.env.TASKS_EMIT_EVENTS = 'false';
  resetTasksSettings();
  assert.equal(getTasksSettings().emitEvents, false);

  delete process.env.TASKS_EMIT_EVENTS;
  setTasksSettings({ emitEvents: false });
  assert.equal(getTasksSettings().emitEvents, false);

  resetTasksSettings();
  assert.equal(getTasksSettings().emitEvents, true);
});
